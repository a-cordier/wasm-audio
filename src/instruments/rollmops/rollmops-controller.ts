/*
 * Copyright (C) 2020 Antoine CORDIER
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *         http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Channel, INTERNAL_SOURCE, isLiveEvent, MidiEvent, Status } from "../../midi/types";
import { isNoteOff, isNoteOn } from "../../midi/codec/decode";
import { MidiBus } from "../../midi/bus/bus";
import { MIDI_EVENT_SIZE } from "../../midi/transport/ring-buffer";
import { PositionReport, RollmopsNode } from "./rollmops-node";
import { RollmopsPresets } from "./presets";
import { applyState, clearStoredState, loadStoredState, saveState, serializeState } from "./storage";
import {
  BANK_COUNT,
  BANK_NAMES,
  BANK_SIZE,
  DEFAULT_CONFIG,
  DEFAULT_GRID,
  DEFAULT_PATTERN_BARS,
  DEFAULT_VELOCITY,
  EmitOrder,
  GRID_TICKS,
  MAX_STRUM_MS,
  NOTE_MAX,
  NOTE_MIN,
  NoteInput,
  NotePatch,
  PATTERN_COUNT,
  RecordMode,
  RollmopsApi,
  RollmopsConfig,
  RollmopsState,
  RollNote,
  STATE_VERSION,
  SwitchMode,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
  TransportState,
  Voicing,
} from "./types";
import { RecordClock, RecordSink, REPORT_TICKS, RollRecorder, snapPitch } from "./recorder";
import {
  HasPresets,
  Learnable,
  LearnableParam,
  MidiConsumer,
  MidiSourcePlugin,
  PatternAddressable,
  PluginDescriptor,
  PresetEntry,
  SlotAware,
  TransportAnchor,
  TransportChild,
  TransportJoin,
} from "../../core/types";
import { TransportController } from "../../midi/transport/transport-controller";
import { ControlID } from "../../control/types";

const DRAIN_INTERVAL_MS = 10;
const HEADER_BYTES = 2 * Int32Array.BYTES_PER_ELEMENT;
const AUTOSAVE_DEBOUNCE_MS = 500;
const AUDITION_MS = 180;

/** Swing works on pairs of 16ths; its throw is half a 16th (the processor's
 * _swingOffset, whose inverse is unswing() below). */
const SWING_PAIR_TICKS = 12;
const SWING_HALF_TICKS = 6;

/**
 * The written tick sounding at clock position `tick`: swing plays the grid
 * warped, so the playhead and the recorder read it through the inverse —
 * the head meets each note as it is heard, and a part played along with the
 * groove lands on the cells it was aimed at.
 */
function unswing(tick: number, swing: number): number {
  const late = (swing / 100) * 0.5 * SWING_HALF_TICKS;
  const phase = tick % SWING_PAIR_TICKS;
  const base = tick - phase;
  const offbeat = SWING_HALF_TICKS + late;
  return phase < offbeat
    ? base + (phase * SWING_HALF_TICKS) / offbeat
    : base + SWING_HALF_TICKS + ((phase - offbeat) * SWING_HALF_TICKS) / (SWING_HALF_TICKS - late);
}

/**
 * Main-thread piano-roll API.
 * Owns the worklet node, drains MIDI output from the worklet ring buffer,
 * and dispatches events into the MidiBus. Same contract surface as dischord
 * (midi-source, TransportChild, PatternAddressable, Learnable — the latter
 * is also what registers it in the ParamDirectory, which is how SONG sees
 * it), with note lists instead of steps.
 */
export class RollmopsController
  extends EventTarget
  implements
    RollmopsApi,
    MidiSourcePlugin,
    MidiConsumer,
    Learnable,
    HasPresets,
    TransportChild,
    PatternAddressable,
    SlotAware
{
  readonly descriptor: PluginDescriptor = {
    id: "rollmops",
    name: "ROLLMOPS",
    kind: "sequencer",
    accent: "var(--rollmops-accent)",
    type: "midi-source",
  };

  private audioContext: AudioContext;
  private output: GainNode;
  private node: RollmopsNode | null = null;
  private bus: MidiBus | null = null;
  private drainTimer: ReturnType<typeof setInterval> | null = null;
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private transport: TransportState = TransportState.STOPPED;

  /** Last position report (null = none since start) and the ticks played up
   * to it, which is what tells "before the downbeat" from "end of loop". */
  private report: PositionReport | null = null;
  private ticksPlayed = 0;
  /** Playhead frozen by pause, until the first report after resume. */
  private frozenTick: number | null = null;

  private _recordMode: RecordMode = "overdub";
  private readonly recorder = new RollRecorder();
  private _recording = false;
  private _bank = 0;
  private _emitting = false;

  private slotId: string | null = null;
  // The master transport, wired by the shell while this slot's SYNC is on.
  private masterTransport: TransportController | null = null;
  // PatternAddressable (song mode): mute state echoed back by the worklet,
  // and whether a frame-targeted switch is still in flight.
  private _muted = false;
  private _targetInFlight = false;
  // Notes forwarded as ON and not yet released, packed (channel << 8) | note —
  // what allNotesOff() must release on stop.
  private soundingNotes = new Set<number>();
  /** Auditions still sounding, same packing, each with its release timer. */
  private auditions = new Map<number, ReturnType<typeof setTimeout>>();

  private readonly recordSink: RecordSink = {
    add: (start, length, pitch, velocity) =>
      this.node?.pattern.addNote(this.selectedPattern, { start, length, pitch, velocity }) ?? -1,
    setLength: (written, length) => {
      const pattern = this.node?.pattern;
      const note = pattern?.getNote(this.selectedPattern, written.id);
      if (!pattern || !note || note.start !== written.start || note.pitch !== written.pitch) return 0;
      pattern.updateNote(this.selectedPattern, written.id, { length });
      return pattern.getNote(this.selectedPattern, written.id)?.length ?? 0;
    },
  };

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.output = new GainNode(audioContext);
  }

  /** Must be called before init(): state loads under the slot-scoped key. */
  setSlotId(slotId: string): void {
    this.slotId = slotId;
  }

  forgetPersisted(): void {
    // Only ever the slot-scoped key — never the unscoped one.
    if (this.slotId) clearStoredState(this.slotId);
  }

  init(): void {
    this.node = new RollmopsNode(this.audioContext);
    // Through the mixer, not straight to destination: the metronome click must
    // obey the CLICK bus fader/mute like any other sequencer output.
    this.node.connect(this.output);

    this.node.onPosition((report) => this.onPosition(report));

    // A frame-targeted switch landed: NOW sync the config buffer (the worklet
    // suppressed its per-block check until this write catches up) and run the
    // ordinary selection bookkeeping.
    this.node.onPatternApplied((index) => {
      this._targetInFlight = false;
      this.selectPattern(index);
    });

    this.node.onMuteApplied((muted) => {
      if (muted === this._muted) return;
      this._muted = muted;
      this.dispatchEvent(new CustomEvent("mute-change", { detail: { muted } }));
    });

    const stored = loadStoredState(this.slotId ?? undefined);
    if (stored) {
      const { bank } = applyState(stored, this.node.config, this.node.pattern);
      this._bank = bank;
      if (stored.recordMode === "replace") this._recordMode = "replace";
    }
  }

  connectMidiOutput(bus: MidiBus): void {
    this.bus = bus;
  }

  connectAudio(destination: AudioNode): void {
    this.output.connect(destination);
  }

  disconnectAudio(): void {
    this.output.disconnect();
  }

  getOutputNode(): AudioNode {
    return this.output;
  }

  setOutputChannel(ch: Channel): void {
    this.node?.config.setOutputChannel(ch);
    this.scheduleAutosave();
  }

  getState(): RollmopsState {
    if (!this.node) {
      return {
        version: STATE_VERSION,
        config: { ...DEFAULT_CONFIG },
        patterns: [],
        activePattern: 0,
        bank: this._bank,
        recordMode: this._recordMode,
      };
    }
    return {
      ...serializeState(this.node.config, this.node.pattern, this.selectedPattern, this._bank),
      recordMode: this._recordMode,
    };
  }

  loadState(state: unknown): void {
    if (!this.node) return;
    // Keys held through a load must not write into what it brings.
    this.recorder.close(performance.now(), this.recordClock(), { add: () => -1, setLength: () => 0 });
    const { bank } = applyState(state, this.node.config, this.node.pattern);
    this._bank = bank;
    // Through the setter: a preset switch must move the DUB button too.
    this.setRecordMode((state as Partial<RollmopsState> | null)?.recordMode === "replace" ? "replace" : "overdub");
    this.placeCursor(0);
    this.scheduleAutosave();
    this.dispatchEvent(new CustomEvent("config-change"));
    this.emitPatternChange(this.selectedPattern);
  }

  getFactoryPresets(): PresetEntry[] {
    return RollmopsPresets;
  }

  dispose(): void {
    this.stop();
    this.stopDrain();
    this.flushAutosave();
    this.node?.dispose();
    this.node = null;
    this.output.disconnect();
    this.bus = null;
  }

  // --- Transport ---

  get isPlaying(): boolean {
    return this.transport === TransportState.PLAYING;
  }

  get transportState(): TransportState {
    return this.transport;
  }

  get playheadTick(): number {
    if (this.transport === TransportState.STOPPED) return -1;
    return this.tickAt(performance.now());
  }

  /** Wired by the shell alongside addChild/removeChild (SYNC toggle). */
  setTransport(transport: TransportController | null): void {
    this.masterTransport = transport;
  }

  start(): void {
    // Local start while a running master is attached: join on the master's
    // next beat (quantized launch). Otherwise start free.
    this.startAt(this.masterTransport?.isPlaying ? this.masterTransport.nextBeatFrame() : 0);
  }

  private startAt(frame: number, join?: TransportJoin): void {
    if (!this.node) return;
    this.closeTake();
    this.report = null;
    this.frozenTick = null;
    this.transport = TransportState.PLAYING;
    this.node.start(frame, join);
    this.startDrain();
    this.emitTransport();
  }

  // --- TransportChild (master transport commands) ---

  onMasterStart(anchor: TransportAnchor, join?: TransportJoin): void {
    // Tick 0 on the shared downbeat, or in line with a master that already runs.
    this.startAt(join?.frame ?? anchor.startFrame, join);
  }

  onMasterStop(): void {
    this.stop();
  }

  onMasterTempo(bpm: number): void {
    this.node?.config.setBpm(bpm);
    this.scheduleAutosave();
    // The (ghosted) BPM display follows the master.
    this.dispatchEvent(new CustomEvent("config-change"));
  }

  stop(): void {
    if (!this.node) return;
    this.closeTake();
    this.transport = TransportState.STOPPED;
    this._targetInFlight = false; // the worklet drops targets on __stop
    this.node.stop();
    // The drain timer runs on until the worklet acknowledges (tick -1): it
    // may still be writing, and what it leaves in the ring would otherwise
    // sound at the next start. Stopped, the drain only discards — everything
    // that was forwarded is released right here.
    this.allNotesOff();
    this.releaseAuditions();
    this.report = null;
    this.frozenTick = null;
    this.emitTransport();
  }

  pause(): void {
    if (!this.node || this.transport !== TransportState.PLAYING) return;
    this.closeTake();
    this.frozenTick = this.tickAt(performance.now());
    this.transport = TransportState.PAUSED;
    this.node.pause();
    // The drain timer keeps running: the worklet releases what sounds on the
    // audio thread, after this call has already returned.
    this.emitTransport();
  }

  resume(): void {
    if (!this.node || this.transport !== TransportState.PAUSED) return;
    this.closeTake();
    this.transport = TransportState.PLAYING;
    this.node.resume();
    this.startDrain();
    this.emitTransport();
  }

  togglePlayPause(): void {
    switch (this.transport) {
      case TransportState.PLAYING:
        this.pause();
        break;
      case TransportState.PAUSED:
        this.resume();
        break;
      default:
        this.start();
    }
  }

  private emitTransport(): void {
    this.dispatchEvent(new CustomEvent("transport", { detail: { state: this.transport } }));
  }

  // --- Position ---

  private onPosition(report: PositionReport): void {
    // Piggyback a drain: port messages are NOT throttled in hidden tabs,
    // while the 10 ms interval clamps to ~1 s there.
    this.drain();

    if (report.tick < 0) {
      this.report = null;
      if (this.transport === TransportState.STOPPED) this.stopDrain();
    } else {
      // Reports already in flight when the transport was stopped or paused.
      if (!this.isPlaying) return;
      this.ticksPlayed = this.report ? this.ticksPlayed + REPORT_TICKS : 0;
      this.report = report;
      this.frozenTick = null;
      this.replaceSweep(report);
    }
    this.dispatchEvent(new CustomEvent("position", { detail: { tick: report.tick } }));
  }

  /**
   * The written position heard at a performance.now() instant, inside the
   * selected pattern. Reports carry the FRAME their tick is heard on, and
   * getOutputTimestamp maps the audio timeline onto performance.now(), so
   * message arrival never enters into it.
   */
  private tickAt(ms: number): number {
    if (this.frozenTick !== null) return this.frozenTick;
    if (!this.report) return 0; // parked: about to start
    const { tick, frame, bpm, patternTicks } = this.report;
    const seconds = this.contextTimeAt(ms) - frame / this.audioContext.sampleRate;
    const elapsed = ((seconds * bpm) / 60) * TICKS_PER_BEAT;
    // The report runs ahead of the speakers: before the downbeat is heard
    // there is no loop to wrap back into.
    if (this.ticksPlayed + elapsed < 0) return 0;
    const wrapped = (((tick + elapsed) % patternTicks) + patternTicks) % patternTicks;
    // A queued switch leaves the OLD pattern playing under the new selection.
    return unswing(wrapped, this.getConfig().swing) % this.getPatternTicks();
  }

  private contextTimeAt(ms: number): number {
    const ts = this.audioContext.getOutputTimestamp?.();
    if (!ts?.performanceTime || ts.contextTime === undefined) {
      return this.audioContext.currentTime + (ms - performance.now()) / 1000;
    }
    return ts.contextTime + (ms - ts.performanceTime) / 1000;
  }

  // --- Config ---

  getConfig(): RollmopsConfig {
    return this.node?.config.getConfig() ?? { ...DEFAULT_CONFIG };
  }

  setBpm(bpm: number): void {
    this.node?.config.setBpm(bpm);
    this.scheduleAutosave();
  }

  setSwing(swing: number): void {
    this.node?.config.setSwing(swing);
    this.scheduleAutosave();
  }

  setHuman(human: number): void {
    this.node?.config.setHuman(human);
    this.scheduleAutosave();
  }

  setStrum(ms: number): void {
    this.node?.config.setStrum(ms);
    this.scheduleAutosave();
  }

  setOrder(order: EmitOrder): void {
    this.node?.config.setOrder(order);
    this.scheduleAutosave();
  }

  setSwitchMode(mode: SwitchMode): void {
    this.node?.config.setSwitchMode(mode);
    this.scheduleAutosave();
  }

  setMetronome(on: boolean): void {
    this.node?.config.setMetronome(on);
    this.scheduleAutosave();
  }

  setKey(key: number): void {
    this.node?.config.setKey(key);
    this.scheduleAutosave();
  }

  setScale(scale: number): void {
    this.node?.config.setScale(scale);
    this.scheduleAutosave();
  }

  setSnap(on: boolean): void {
    this.node?.config.setSnap(on);
    this.scheduleAutosave();
  }

  setGrid(index: number): void {
    this.node?.config.setGrid(index);
    // The cursor always stands on the grid.
    this.placeCursor(this.recorder.cursor);
    this.scheduleAutosave();
  }

  setVoices(voices: number): void {
    this.node?.config.setVoices(voices);
    this.scheduleAutosave();
  }

  setVoicing(voicing: Voicing): void {
    this.node?.config.setVoicing(voicing);
    this.scheduleAutosave();
  }

  setView(index: number): void {
    this.node?.config.setView(index);
    this.scheduleAutosave();
  }

  // --- Patterns ---

  get patternCount(): number {
    return PATTERN_COUNT;
  }

  get selectedPattern(): number {
    return this.node?.config.getActivePattern() ?? 0;
  }

  get bank(): number {
    return this._bank;
  }

  setBank(bank: number): void {
    this._bank = Math.max(0, Math.min(BANK_COUNT - 1, Math.round(bank)));
    this.scheduleAutosave();
  }

  /**
   * Selects the pattern to play and edit. The worklet applies the change at
   * the next bar line (or cycle end in CYCLE mode) without restarting the
   * clock.
   */
  selectPattern(index: number): void {
    if (!this.node) return;
    const clamped = Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(index)));
    if (clamped === this.selectedPattern) return;
    // The take in flight belongs to the pattern being left — SONG's
    // frame-targeted switches land here too (onPatternApplied).
    this.closeTake();
    this.node.config.setActivePattern(clamped);
    this.placeCursor(0);
    this.scheduleAutosave();
    this.emitPatternChange(clamped);
  }

  // --- PatternAddressable (song mode) ---

  /**
   * Frame-targeted pattern switch: the worklet lands the new pattern's tick 0
   * exactly on `frame` — the song's bar line — and only THEN reports back for
   * the config/UI sync (writing ACTIVE_PATTERN up front would race the
   * per-block config check). Re-asserting the playing pattern leaves its
   * phase alone (polymeter-safe) and cancels any switch still in flight;
   * frame 0 or a stopped clock falls back to the ordinary path.
   */
  selectPatternAt(index: number, frame = 0): void {
    if (!this.node) return;
    const clamped = Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(index)));
    if (frame <= 0 || !this.isPlaying) {
      this.selectPattern(clamped);
      return;
    }
    if (clamped === this.selectedPattern) {
      if (this._targetInFlight) {
        this.node.cancelPatternTarget();
        this._targetInFlight = false;
      }
      return;
    }
    this._targetInFlight = true;
    this.node.patternAt(clamped, frame);
  }

  /**
   * Scheduler-level mute: nothing new starts and what sounds is released on
   * the frame; the metronome click is untouched. frame 0 — or a stopped
   * clock — applies immediately. Mute is deliberately volatile: never
   * persisted, owned by the song module.
   */
  setMuteAt(muted: boolean, frame = 0): void {
    this.node?.setMute(muted, this.isPlaying ? frame : 0);
  }

  isMuted(): boolean {
    return this._muted;
  }

  /** Bank letter + pad digit, the selector's own vocabulary. */
  patternLabel(index: number): string {
    const clamped = Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(index)));
    return `${BANK_NAMES[Math.floor(clamped / BANK_SIZE)]}${clamped % BANK_SIZE}`;
  }

  patternHasContent(index: number): boolean {
    return this.node?.pattern.hasContent(index) ?? false;
  }

  getPatternBars(index = this.selectedPattern): number {
    return this.node?.pattern.getBars(index) ?? DEFAULT_PATTERN_BARS;
  }

  private getPatternTicks(): number {
    return this.getPatternBars() * TICKS_PER_BAR;
  }

  setPatternBars(bars: number, index = this.selectedPattern): void {
    this.node?.pattern.setBars(index, bars);
    // A shorter pattern may have left the cursor past its end.
    if (index === this.selectedPattern) this.placeCursor(this.recorder.cursor);
    this.patternEdited(index);
  }

  copyPattern(from: number, to: number): void {
    this.node?.pattern.copy(from, to);
    if (to === this.selectedPattern) this.placeCursor(this.recorder.cursor);
    this.patternEdited(to);
  }

  clearPattern(index = this.selectedPattern): void {
    this.node?.pattern.clear(index);
    this.patternEdited(index);
  }

  rotatePattern(ticks: number, index = this.selectedPattern): void {
    this.node?.pattern.rotate(index, ticks);
    this.patternEdited(index);
  }

  /** An edit the panel did not make by hand: save it AND have it re-read. */
  private patternEdited(index = this.selectedPattern): void {
    this.scheduleAutosave();
    this.emitPatternChange(index);
  }

  private emitPatternChange(index: number): void {
    this.dispatchEvent(new CustomEvent("pattern-change", { detail: { index } }));
  }

  // --- Notes (the panel's own gestures: no pattern-change echo) ---

  readNotes(index = this.selectedPattern): RollNote[] {
    return this.node?.pattern.readNotes(index) ?? [];
  }

  addNote(note: NoteInput, index = this.selectedPattern, resolve = true): number {
    const id = this.node?.pattern.addNote(index, note, resolve) ?? -1;
    this.scheduleAutosave();
    return id;
  }

  updateNote(id: number, patch: NotePatch, index = this.selectedPattern, resolve = true): void {
    this.node?.pattern.updateNote(index, id, patch, resolve);
    this.scheduleAutosave();
  }

  removeNote(id: number, index = this.selectedPattern): void {
    this.node?.pattern.removeNote(index, id);
    this.scheduleAutosave();
  }

  removeNotes(ids: readonly number[], index = this.selectedPattern): void {
    this.node?.pattern.removeNotes(index, ids);
    this.scheduleAutosave();
  }

  // --- Audition ---

  audition(pitches: readonly number[], velocity = DEFAULT_VELOCITY, ms = AUDITION_MS): void {
    if (!this.node || !this.bus) return;
    const channel = this.getConfig().outputChannel;
    const level = Math.max(1, Math.min(127, Math.round(velocity)));
    for (const pitch of new Set(pitches)) {
      if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) continue;
      const key = (channel << 8) | pitch;
      this.releaseAudition(key);
      this.emitLive(Status.NOTE_ON, key, level);
      this.auditions.set(key, setTimeout(() => this.releaseAudition(key), ms));
    }
  }

  private releaseAudition(key: number): void {
    const timer = this.auditions.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.auditions.delete(key);
    this.emitLive(Status.NOTE_OFF, key, 0);
  }

  private releaseAuditions(): void {
    for (const key of [...this.auditions.keys()]) this.releaseAudition(key);
  }

  /** One unstamped event ("now"), kept out of our own recorder. */
  private emitLive(status: Status, key: number, velocity: number): void {
    if (!this.bus) return;
    const echo = this._emitting;
    this._emitting = true;
    try {
      this.bus.send(status, ((key >> 8) & 0x0f) as Channel, key & 0x7f, velocity);
    } finally {
      this._emitting = echo;
    }
  }

  // --- MidiConsumer: recording ---

  get recording(): boolean {
    return this._recording;
  }

  setRecording(on: boolean): void {
    if (on === this._recording) return;
    this.closeTake();
    this._recording = on;
    if (on) this.placeCursor(0);
    this.dispatchEvent(new CustomEvent("record-state", { detail: { recording: on } }));
  }

  /** Live-record mode. REPLACE is destructive while recording and playing;
   * the mode itself is a setting and persists with the device state. */
  get recordMode(): RecordMode {
    return this._recordMode;
  }

  setRecordMode(mode: RecordMode): void {
    if (mode === this._recordMode) return;
    this._recordMode = mode;
    this.scheduleAutosave();
    this.dispatchEvent(new CustomEvent("record-mode", { detail: { mode } }));
  }

  get editCursor(): number {
    return this.recorder.cursor;
  }

  moveCursor(gridSteps: number): void {
    this.recorder.moveCursor(gridSteps, this.recordClock());
    this.emitCursor();
  }

  tieStep(): void {
    if (!this.recorder.tie(this.recordClock(), this.recordSink)) return;
    this.patternEdited();
    this.emitCursor();
  }

  /** The cell is left as it is: capture overdubs, a rest erases nothing. */
  restStep(): void {
    this.moveCursor(1);
  }

  private placeCursor(tick: number): void {
    const before = this.recorder.cursor;
    this.recorder.setCursor(tick, this.recordClock());
    if (this.recorder.cursor !== before) this.emitCursor();
  }

  private emitCursor(): void {
    this.dispatchEvent(new CustomEvent("cursor", { detail: { cursor: this.recorder.cursor } }));
  }

  /**
   * MIDI in. device-slot feeds this through the slot's IN channel and DEVICE
   * filters, so what gets recorded is whatever the header says it listens to.
   */
  receive(event: MidiEvent): void {
    // The bus dispatches synchronously, so _emitting is true for exactly the
    // events we are pushing out ourselves — playback and auditions alike.
    // isLiveEvent is the wider rule: capture records what is PLAYED, never
    // any sequencer's scheduled (frame-stamped) output.
    if (this._emitting || !this._recording || !isLiveEvent(event)) return;

    // KeyboardController and MidiInputPort both reuse one MidiEvent object;
    // copy the fields before anything can overwrite them.
    const note = event.data1;
    const velocity = event.data2;
    const ms = Number.isFinite(event.timestamp) && event.timestamp > 0 ? event.timestamp : performance.now();
    const cursor = this.recorder.cursor;

    if (isNoteOn(event) && velocity > 0) {
      if (note < NOTE_MIN || note > NOTE_MAX) return;
      const { snap, key, scale } = this.getConfig();
      const pitch = snap ? snapPitch(note, key, scale) : note;
      const lastReport = this.report ? this.report.tick % this.getPatternTicks() : -1;
      if (this.recorder.noteOn(note, pitch, velocity, ms, this.recordClock(), this.recordSink, lastReport)) {
        this.patternEdited();
      }
    } else if (isNoteOff(event) || isNoteOn(event)) {
      const live = this.isPlaying;
      if (this.recorder.noteOff(note, ms, this.recordClock(), this.recordSink) && live) this.patternEdited();
    }
    if (this.recorder.cursor !== cursor) this.emitCursor();
  }

  private recordClock(): RecordClock {
    const { bpm, grid } = this.getConfig();
    return {
      playing: this.isPlaying,
      patternTicks: this.getPatternTicks(),
      cell: GRID_TICKS[grid] ?? GRID_TICKS[DEFAULT_GRID],
      msPerTick: 60000 / (bpm * TICKS_PER_BEAT),
      tickAt: (ms) => this.tickAt(ms),
    };
  }

  /** Ends the take under any held key — call BEFORE the clock or the
   * selection moves. */
  private closeTake(): void {
    if (this.recorder.close(performance.now(), this.recordClock(), this.recordSink)) this.patternEdited();
  }

  /**
   * REPLACE pass: the playhead erases the notes starting in each 16th it
   * enters — whatever the GRID, the passes add up to its cells — except what
   * the take just put there. While a queued switch is pending the head is
   * still in the OLD pattern, and must not erase the selected one.
   */
  private replaceSweep(report: PositionReport): void {
    if (this._recordMode !== "replace" || !this._recording || !this.node) return;
    if (report.pattern !== this.selectedPattern) return;
    const doomed = this.readNotes()
      .filter((n) => n.start >= report.tick && n.start < report.tick + REPORT_TICKS)
      .filter((n) => !this.recorder.spares(n.id, n.start))
      .map((n) => n.id);
    if (doomed.length === 0) return;
    this.node.pattern.removeNotes(this.selectedPattern, doomed);
    this.patternEdited();
  }

  // --- Learnable ---

  getLearnableParams(): LearnableParam[] {
    return [
      { id: ControlID.ROLL_BPM, name: "BPM" },
      { id: ControlID.ROLL_SWING, name: "SWING" },
      { id: ControlID.ROLL_HUMAN, name: "HUMAN" },
      { id: ControlID.ROLL_STRUM, name: "STRUM" },
    ];
  }

  handleControlChange(paramId: number, value: number): void {
    switch (paramId) {
      case ControlID.ROLL_BPM:
        // Ghosted under SYNC exactly like the panel's BPM stepper: the master
        // owns the tempo, and this handler is where MIDI-learn CCs and
        // automation converge.
        if (this.masterTransport) return;
        this.setBpm(Math.round(40 + (value / 127) * 200));
        break;
      case ControlID.ROLL_SWING:
        this.setSwing((value / 127) * 100);
        break;
      case ControlID.ROLL_HUMAN:
        this.setHuman((value / 127) * 100);
        break;
      case ControlID.ROLL_STRUM:
        this.setStrum((value / 127) * MAX_STRUM_MS);
        break;
      default:
        return;
    }
    this.dispatchEvent(new CustomEvent("config-change"));
  }

  // --- Persistence ---

  private scheduleAutosave(): void {
    if (this.autosaveTimer !== null) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      saveState(this.getState(), this.slotId ?? undefined);
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  private flushAutosave(): void {
    if (this.autosaveTimer === null) return;
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = null;
    saveState(this.getState(), this.slotId ?? undefined);
  }

  // Releases exactly the notes this sequencer has forwarded and not yet
  // released (tracked in the drain loop) — never a 128-note broadcast,
  // which would overflow the receiving instrument's MIDI ring.
  private allNotesOff(): void {
    for (const key of this.soundingNotes) this.emitLive(Status.NOTE_OFF, key, 0);
    this.soundingNotes.clear();
  }

  // --- Drain loop ---

  private startDrain(): void {
    if (this.drainTimer !== null) return;
    this.drainTimer = setInterval(() => this.drain(), DRAIN_INTERVAL_MS);
  }

  private stopDrain(): void {
    if (this.drainTimer === null) return;
    clearInterval(this.drainTimer);
    this.drainTimer = null;
  }

  // Ring views, created once (a per-tick re-allocation would churn).
  private drainHeads: Int32Array | null = null;
  private drainData: Float32Array | null = null;
  private drainCapacity = 0;

  private drain(): void {
    if (!this.node || !this.bus) return;

    if (this.drainHeads === null) {
      const ring = this.node.outputRing;
      this.drainHeads = new Int32Array(ring.buffer, 0, 2);
      this.drainData = new Float32Array(ring.buffer, HEADER_BYTES);
      this.drainCapacity = (ring.buffer.byteLength - HEADER_BYTES) / (MIDI_EVENT_SIZE * Float32Array.BYTES_PER_ELEMENT);
    }
    const heads = this.drainHeads;
    const data = this.drainData!;

    let read = Atomics.load(heads, 0);
    const write = Atomics.load(heads, 1);

    if (this.transport === TransportState.STOPPED) {
      // See stop(): all that was forwarded is already released.
      Atomics.store(heads, 0, write);
      return;
    }

    // The bus dispatches synchronously, so this flag is set for exactly the
    // duration of our own emissions.
    this._emitting = true;
    try {
      while (read !== write) {
        const offset = read * MIDI_EVENT_SIZE;
        const packed = data[offset];
        const timestamp = data[offset + 1];
        const frame = data[offset + 3];

        const status = ((packed >> 20) & 0x0f) as Status;
        const channel = ((packed >> 16) & 0x0f) as Channel;
        const d1 = (packed >> 8) & 0x7f;
        const d2 = packed & 0x7f;

        // Track what is sounding so stop releases exactly these notes.
        if (status === Status.NOTE_ON) this.soundingNotes.add((channel << 8) | d1);
        else this.soundingNotes.delete((channel << 8) | d1);

        // The frame stamp travels intact to the receiving instrument — this
        // hop adds latency (covered by the worklet's lookahead), never jitter.
        this.bus.send(status, channel, d1, d2, timestamp, INTERNAL_SOURCE, frame);

        read = (read + 1) % this.drainCapacity;
        Atomics.store(heads, 0, read);
      }
    } finally {
      this._emitting = false;
    }
  }
}
