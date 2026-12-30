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
import { LitElement, PropertyValues, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";

import { TransportKeys } from "./transport-keys";
import {
  BANK_SIZE,
  DEFAULT_CONFIG,
  DEFAULT_PATTERN_BARS,
  DEFAULT_VELOCITY,
  EmitOrder,
  GRID_TICKS,
  MAX_BARS,
  NoteInput,
  PATTERN_COUNT,
  RollNote,
  RollmopsApi,
  SwitchMode,
  TICKS_PER_BAR,
  TransportState,
  VIEW_BARS,
  Voicing,
} from "../types";
import { QUALITY_NAMES, SCALE_NAMES } from "../../dischord/chords";
import { SynthChangeEvent } from "../../../types/events";
import type { Plugin } from "../../../core/types";
import { PatternClipboard } from "../../../components/common/grid/step-gestures";
import { ToolbarEvent } from "./panels/rollmops-toolbar";
import { Brush, HarmonyEvent } from "./panels/rollmops-harmony-panel";
import { PatternEvent } from "./panels/rollmops-pattern-panel";
import type { NoteEdit, RollmopsRoll } from "./panels/rollmops-roll";
import {
  ROLL_ROWS,
  centredLowPitch,
  clampLowPitch,
  pageCount,
  pageOfTick,
  pageStartBar,
} from "./roll-geometry";
import { placeClip, shiftNotes, stepInScale, toClip, transposeNotes } from "./roll-edit";

import "../../../components/common/row-element";
import "./panels/rollmops-toolbar";
import "./panels/rollmops-harmony-panel";
import "./panels/rollmops-pattern-panel";
import "./panels/rollmops-roll";

/** What Ctrl/Cmd+C puts on the device-kind clipboard: a selection's notes
 * (relative to the earliest), or a whole pattern, length included. Module-
 * scoped, so a copy pastes across pattern slots and across ROLLMOPS
 * instances; chance travels. */
type RollClip =
  | { kind: "notes"; notes: NoteInput[] }
  | { kind: "pattern"; notes: NoteInput[]; bars: number };

const rollClipboard = new PatternClipboard<RollClip>();

/** Bottom row of the window before any note says otherwise: C4 centred. */
const DEFAULT_LOW_PITCH = clampLowPitch(60 - ROLL_ROWS / 2);

@customElement("rollmops-element")
export class RollmopsElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  // Set by device-slot from the KB arming state: the computer keyboard only
  // addresses armed devices, transport/pattern shortcuts included.
  @property({ attribute: false })
  kbArmed = false;

  // Set by device-slot from the slot's SYNC flag: tempo follows the master.
  @property({ attribute: false })
  transportSynced = false;

  private get sequencer(): RollmopsApi {
    return this.plugin as unknown as RollmopsApi;
  }

  @state()
  private transport: number = TransportState.STOPPED;

  /** Mirror of the controller's config; setters write both. */
  @state()
  private config = { ...DEFAULT_CONFIG };

  @state()
  private notes: RollNote[] = [];

  @state()
  private bars = DEFAULT_PATTERN_BARS;

  @state()
  private selectedPattern = 0;

  @state()
  private bank = 0;

  @state()
  private filled: boolean[] = new Array(PATTERN_COUNT).fill(false);

  @state()
  private recording = false;

  /** Live-record mode mirror: true = overdub. */
  @state()
  private dub = true;

  /** Step-write cursor in ticks (-1 = hidden: not armed, or playing). */
  @state()
  private editCursor = -1;

  // --- Panel-only state: what the hand holds and where it looks ---

  @state()
  private brush: number = Brush.NOTE;

  /** CHORD brush quality, index into QUALITY_NAMES (0 = DIA). */
  @state()
  private quality = 0;

  @state()
  private brushVelocity = DEFAULT_VELOCITY;

  @state()
  private selection: ReadonlySet<number> = new Set();

  @state()
  private page = 0;

  @state()
  private lowPitch = DEFAULT_LOW_PITCH;

  @query("rollmops-roll")
  private roll!: RollmopsRoll | null;

  private readonly keys = new TransportKeys();

  private readonly playhead = () => this.sequencer?.playheadTick ?? -1;

  private get patternTicks(): number {
    return this.bars * TICKS_PER_BAR;
  }

  private get gridTicks(): number {
    return GRID_TICKS[this.config.grid] ?? GRID_TICKS[DEFAULT_CONFIG.grid];
  }

  /** VIEW, held to the pattern's length. */
  private get viewBars(): number {
    return Math.min(this.bars, VIEW_BARS[this.config.view] ?? VIEW_BARS[DEFAULT_CONFIG.view]);
  }

  private get originTick(): number {
    return pageStartBar(this.page, this.bars, this.viewBars) * TICKS_PER_BAR;
  }

  private get playing(): boolean {
    return this.transport === TransportState.PLAYING;
  }

  // --- Controller events ---

  private onPosition = (e: Event) => {
    const { tick } = (e as CustomEvent).detail;
    if (tick >= 0) this.showTick(tick);
  };

  private onTransport = (e: Event) => {
    this.transport = (e as CustomEvent).detail.state;
    // Also covers transport changes we did not initiate (a master stop).
    this.syncCursor();
  };

  private onConfigChange = () => this.syncConfig();

  private onPatternChange = () => {
    this.syncPattern();
    // A load or a take may land wholly outside the window: go and look.
    const shown = (n: RollNote) => n.pitch >= this.lowPitch && n.pitch < this.lowPitch + ROLL_ROWS;
    if (!this.roll?.busy && this.notes.length > 0 && !this.notes.some(shown)) this.centreWindow();
  };

  private onRecordState = (e: Event) => {
    this.recording = (e as CustomEvent).detail.recording;
    this.syncCursor();
  };

  private onRecordMode = (e: Event) => {
    this.dub = (e as CustomEvent).detail.mode === "overdub";
  };

  private onCursor = () => this.syncCursor();

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;

    this.sequencer.addEventListener("position", this.onPosition);
    this.sequencer.addEventListener("transport", this.onTransport);
    this.sequencer.addEventListener("config-change", this.onConfigChange);
    this.sequencer.addEventListener("pattern-change", this.onPatternChange);
    this.sequencer.addEventListener("record-state", this.onRecordState);
    this.sequencer.addEventListener("record-mode", this.onRecordMode);
    this.sequencer.addEventListener("cursor", this.onCursor);

    this.syncConfig();
    this.syncPattern();
    this.centreWindow();
    this.dub = this.sequencer.recordMode === "overdub";

    this.keys.attach({
      togglePlayPause: () => this.togglePlayPause(),
      stop: () => this.stop(),
      selectSlot: (slot) => this.selectPattern(this.bank * BANK_SIZE + slot),
      selectBank: (bank) => this.selectBank(bank),
      clearPattern: () => this.clearPattern(),
      deleteSelection: () => this.deleteSelection(),
      copyPattern: () => this.copyPattern(),
      pastePattern: () => this.pastePattern(),
      toggleRecord: () => this.sequencer.setRecording(!this.recording),
      moveInTime: (delta) => this.moveInTime(delta),
      moveInPitch: (delta, octave) => this.moveInPitch(delta, octave),
      rotatePattern: (delta) => this.rotatePattern(delta),
      clearSelection: () => this.clearSelection(),
      tieStep: () => this.stepWrite(() => this.sequencer.tieStep()),
      restStep: () => this.stepWrite(() => this.sequencer.restStep()),
    }, () => this.kbArmed);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.keys.detach();

    if (!this.plugin) return;
    this.sequencer.removeEventListener("position", this.onPosition);
    this.sequencer.removeEventListener("transport", this.onTransport);
    this.sequencer.removeEventListener("config-change", this.onConfigChange);
    this.sequencer.removeEventListener("pattern-change", this.onPatternChange);
    this.sequencer.removeEventListener("record-state", this.onRecordState);
    this.sequencer.removeEventListener("record-mode", this.onRecordMode);
    this.sequencer.removeEventListener("cursor", this.onCursor);
  }

  protected willUpdate(_changed: PropertyValues) {
    // BARS and VIEW both change how many pages there are.
    this.page = Math.max(0, Math.min(this.page, pageCount(this.bars, this.viewBars) - 1));
  }

  // --- Sync from controller ---

  private syncConfig() {
    this.config = { ...this.sequencer.getConfig() };
    this.transport = this.sequencer.transportState;
  }

  /** Rebuilds the note mirror from the controller. */
  private syncPattern() {
    const index = this.sequencer.selectedPattern;
    const switched = index !== this.selectedPattern;
    this.selectedPattern = index;
    this.bank = this.sequencer.bank;
    this.bars = this.sequencer.getPatternBars();
    this.notes = this.sequencer.readNotes();
    this.filled = Array.from({ length: PATTERN_COUNT }, (_, i) => this.sequencer.patternHasContent(i));
    this.recording = this.sequencer.recording;
    if (switched) {
      // Note ids meant the old pattern: drop everything that holds one.
      this.roll?.cancelGesture();
      this.clearSelection();
      this.page = 0;
      this.centreWindow();
    } else if (this.selection.size > 0) {
      const alive = new Set(this.notes.map((n) => n.id));
      const kept = [...this.selection].filter((id) => alive.has(id));
      if (kept.length !== this.selection.size) this.selection = new Set(kept);
    }
    this.syncCursor();
  }

  /** The page follows the cursor when it MOVES; re-reading one that did not
   * must leave a page the hand turned to alone. */
  private syncCursor() {
    const cursor = this.recording && !this.sequencer.isPlaying ? this.sequencer.editCursor : -1;
    if (cursor === this.editCursor) return;
    this.editCursor = cursor;
    if (cursor >= 0) this.showTick(cursor);
  }

  /** Turns to the page holding `tick` — never under a press in flight, and
   * not when overlapping last pages already show it. */
  private showTick(tick: number) {
    if (this.roll?.busy) return;
    const view = this.viewBars * TICKS_PER_BAR;
    if (tick >= this.originTick && tick < this.originTick + view) return;
    this.page = pageOfTick(tick, this.bars, this.viewBars);
  }

  /** An empty pattern keeps the window where it was. */
  private centreWindow() {
    this.lowPitch = centredLowPitch(this.notes) ?? this.lowPitch;
  }

  /** After an edit of our own: the controller does not echo those back. The
   * composed `change` tells the shell its session snapshot is stale. */
  private edited() {
    this.syncPattern();
    this.dispatchEvent(
      new CustomEvent("change", { detail: { type: "notes", value: this.selectedPattern }, bubbles: true, composed: true })
    );
  }

  // --- Transport ---

  private togglePlayPause() {
    // SYNC on: the master transport owns start/stop (conditional-relevance
    // rule — the toolbar buttons are ghosted, and Space lands here too).
    if (this.transportSynced) return;
    void this.audioContext?.resume();
    this.sequencer.togglePlayPause();
  }

  private stop() {
    if (this.transportSynced) return;
    this.sequencer.stop();
  }

  // --- Patterns ---

  private selectPattern(index: number) {
    if (index < 0 || index >= PATTERN_COUNT) return;
    this.sequencer.selectPattern(index);
    this.syncPattern();
  }

  private selectBank(bank: number) {
    // The bank is a view: it changes which ten slots are on screen, and the
    // next digit press is what actually changes the playing pattern.
    this.sequencer.setBank(bank);
    this.bank = this.sequencer.bank;
  }

  private setBars(bars: number) {
    this.sequencer.setPatternBars(Math.max(1, Math.min(MAX_BARS, bars)));
    this.edited();
  }

  private rotatePattern(cells: number) {
    this.sequencer.rotatePattern(cells * this.gridTicks);
    this.edited();
  }

  /** With a selection, CLEAR/Backspace remove just it; else the pattern. */
  private clearPattern() {
    if (this.selection.size > 0) {
      this.deleteSelection();
      return;
    }
    this.sequencer.clearPattern();
    this.edited();
  }

  private deleteSelection() {
    if (this.selection.size === 0) return;
    this.sequencer.removeNotes([...this.selection]);
    this.edited();
  }

  // --- Clipboard ---

  /** Copy the selected notes, else the whole pattern — chance included.
   * Reads the controller, not the render mirror: the source of truth. */
  private copyPattern() {
    const notes = this.sequencer.readNotes();
    const selected = notes.filter((n) => this.selection.has(n.id));
    if (selected.length > 0) {
      rollClipboard.set({ kind: "notes", notes: toClip(selected) });
    } else {
      rollClipboard.set({
        kind: "pattern",
        notes: notes.map(({ start, length, pitch, velocity, chance }) => ({ start, length, pitch, velocity, chance })),
        bars: this.sequencer.getPatternBars(),
      });
    }
    this.requestUpdate();
  }

  /** A notes clip lands at the step cursor (REC armed and stopped), else at
   * the first tick in view, and comes back selected so it can be moved; a
   * pattern clip replaces the whole pattern, length included. */
  private pastePattern() {
    const clip = rollClipboard.get();
    if (!clip) return;
    if (clip.kind === "pattern") {
      this.clearSelection();
      this.sequencer.clearPattern();
      this.sequencer.setPatternBars(clip.bars);
      for (const note of clip.notes) this.sequencer.addNote(note);
    } else {
      const at = this.editCursor >= 0 ? this.editCursor : this.originTick;
      const ids = placeClip(clip.notes, at, this.patternTicks).map((note) => this.sequencer.addNote(note));
      this.selection = new Set(ids.filter((id) => id >= 0));
    }
    this.edited();
  }

  // --- Selection ---

  private clearSelection() {
    if (this.selection.size > 0) this.selection = new Set();
  }

  private selectedNotes(): RollNote[] {
    return this.sequencer.readNotes().filter((n) => this.selection.has(n.id));
  }

  /** ←/→: the selection by one cell; without one, the step-write cursor. */
  private moveInTime(delta: 1 | -1) {
    if (this.selection.size > 0) {
      const from = this.selectedNotes();
      this.commit(from, shiftNotes(from, delta * this.gridTicks, this.patternTicks));
      return;
    }
    this.stepWrite(() => this.sequencer.moveCursor(delta));
  }

  /** ↑/↓: a semitone, or a scale tone under SNAP; Shift = an octave. */
  private moveInPitch(delta: 1 | -1, octave: boolean) {
    const from = this.selectedNotes();
    if (from.length === 0) return;
    // A partial octave would change the notes' names: all twelve or none.
    const to = octave
      ? transposeNotes(from, delta * 12)
      : this.config.snap
        ? stepInScale(from, delta, { key: this.config.key, scale: this.config.scale })
        : transposeNotes(from, delta);
    if (octave && Math.abs(to[0].pitch - from[0].pitch) !== 12) return;
    this.commit(from, to);
  }

  /**
   * Writes a move or a resize. A group is first put in place without
   * resolving — its notes may cross each other's old positions — and only
   * then made to claim its ground from the notes it landed on.
   */
  private commit(from: readonly RollNote[], to: readonly RollNote[]) {
    // The pattern may have moved on under the gesture (a recorder, a song
    // switch): only write notes that are still the ones it grabbed.
    const live = new Map(this.sequencer.readNotes().map((n) => [n.id, n]));
    const edits = to.filter((n, i) => {
      const now = live.get(n.id);
      return now !== undefined && now.start === from[i].start && now.pitch === from[i].pitch;
    });
    const patch = ({ start, length, pitch }: RollNote) => ({ start, length, pitch });
    if (edits.length > 1) {
      for (const n of edits) this.sequencer.updateNote(n.id, patch(n), undefined, false);
    }
    for (const n of edits) {
      // An earlier claim of this same pass may have removed it.
      if (edits.length > 1 && !this.sequencer.readNotes().some((m) => m.id === n.id)) continue;
      this.sequencer.updateNote(n.id, patch(n), undefined, true);
    }
    this.edited();
  }

  // --- Step write (REC armed, stopped): gated exactly like the cursor keys ---

  private stepWrite(action: () => void) {
    if (!this.recording || this.sequencer.isPlaying) return;
    action();
    this.syncPattern();
  }

  // --- The roll's gestures ---

  private onRollDraw(e: CustomEvent<{ notes: NoteInput[] }>) {
    for (const note of e.detail.notes) this.sequencer.addNote(note);
    this.edited();
  }

  private onRollEdit(e: CustomEvent<{ edits: NoteEdit[] }>) {
    this.commit(e.detail.edits.map((x) => x.from), e.detail.edits.map((x) => x.to));
  }

  private onRollRemove(e: CustomEvent<{ note: RollNote }>) {
    this.sequencer.removeNote(e.detail.note.id);
    this.edited();
  }

  private onRollChance(e: CustomEvent<{ note: RollNote; chance: number }>) {
    this.sequencer.updateNote(e.detail.note.id, { chance: e.detail.chance });
    this.edited();
  }

  /** Live write-through, so a drag is heard; the last write resolves. */
  private onRollVelocity(e: CustomEvent<{ edits: { id: number; velocity: number }[]; velocity: number; final: boolean }>) {
    const { edits, velocity, final } = e.detail;
    this.brushVelocity = velocity;
    const byId = new Map(edits.map((x) => [x.id, x.velocity]));
    const alive = new Set(this.sequencer.readNotes().map((n) => n.id));
    for (const x of edits) {
      if (alive.has(x.id)) this.sequencer.updateNote(x.id, { velocity: x.velocity }, undefined, final);
    }
    if (final) this.edited();
    else this.notes = this.notes.map((n) => (byId.has(n.id) ? { ...n, velocity: byId.get(n.id)! } : n));
  }

  private onRollSelect(e: CustomEvent<{ ids: number[] }>) {
    this.selection = new Set(e.detail.ids);
  }

  private onRollAudition(e: CustomEvent<{ pitches: number[]; velocity: number }>) {
    void this.audioContext?.resume();
    this.sequencer.audition(e.detail.pitches, e.detail.velocity);
  }

  private onRollScroll(e: CustomEvent<{ rows: number }>) {
    this.lowPitch = clampLowPitch(this.lowPitch + e.detail.rows);
  }

  render() {
    const c = this.config;
    return html`
      <div class="rollmops-layout">
        <row-element label="Transport">
          <rollmops-toolbar
            .bpm=${c.bpm}
            .synced=${this.transportSynced}
            .transport=${this.transport}
            .recording=${this.recording}
            .dub=${this.dub}
            .metronome=${c.metronome}
            .switchMode=${c.switchMode}
            .swing=${c.swing}
            .human=${c.human}
            .strum=${c.strum}
            @change=${this.onToolbarChange}
          ></rollmops-toolbar>
        </row-element>
        <row-element label="Harmony">
          <rollmops-harmony-panel
            .keyRoot=${c.key}
            .scale=${c.scale}
            .snap=${c.snap}
            .brush=${this.brush}
            .quality=${this.quality}
            .voices=${c.voices}
            .voicing=${c.voicing}
            .order=${c.order}
            @change=${this.onHarmonyChange}
          ></rollmops-harmony-panel>
        </row-element>
        <row-element label="Roll">
          <div class="roll-section">
            <rollmops-roll
              .notes=${this.notes}
              .selection=${this.selection}
              .playhead=${this.playhead}
              .playing=${this.playing}
              .patternTicks=${this.patternTicks}
              .originTick=${this.originTick}
              .viewTicks=${this.viewBars * TICKS_PER_BAR}
              .gridTicks=${this.gridTicks}
              .lowPitch=${this.lowPitch}
              .editCursor=${this.editCursor}
              .keyRoot=${c.key}
              .scale=${c.scale}
              .snap=${c.snap}
              .brush=${this.brush}
              .quality=${this.quality}
              .voices=${c.voices}
              .voicing=${c.voicing}
              .brushVelocity=${this.brushVelocity}
              @roll-draw=${this.onRollDraw}
              @roll-edit=${this.onRollEdit}
              @roll-remove=${this.onRollRemove}
              @roll-chance=${this.onRollChance}
              @roll-velocity=${this.onRollVelocity}
              @roll-select=${this.onRollSelect}
              @roll-audition=${this.onRollAudition}
              @roll-scroll=${this.onRollScroll}
            ></rollmops-roll>
          </div>
        </row-element>
        <row-element label="Patterns">
          <rollmops-pattern-panel
            .bank=${this.bank}
            .selectedPattern=${this.selectedPattern}
            .filled=${this.filled}
            .bars=${this.bars}
            .grid=${c.grid}
            .view=${c.view}
            .page=${this.page}
            .playing=${this.playing}
            .lowPitch=${this.lowPitch}
            .hasSelection=${this.selection.size > 0}
            .hasClipboard=${rollClipboard.has}
            @change=${this.onPatternPanelChange}
          ></rollmops-pattern-panel>
        </row-element>
      </div>
    `;
  }

  private onToolbarChange(e: SynthChangeEvent<ToolbarEvent>) {
    const type = e.detail.type;
    const value = e.detail.value as number;
    switch (type) {
      case ToolbarEvent.PLAY_PAUSE:
        this.togglePlayPause();
        break;
      case ToolbarEvent.STOP:
        this.stop();
        break;
      case ToolbarEvent.RECORD:
        this.sequencer.setRecording(value === 1);
        break;
      case ToolbarEvent.RECORD_MODE:
        this.sequencer.setRecordMode(value === 1 ? "overdub" : "replace");
        this.dub = this.sequencer.recordMode === "overdub";
        break;
      case ToolbarEvent.BPM:
        this.config = { ...this.config, bpm: value };
        this.sequencer.setBpm(value);
        break;
      case ToolbarEvent.METRONOME:
        this.config = { ...this.config, metronome: value === 1 };
        this.sequencer.setMetronome(value === 1);
        break;
      case ToolbarEvent.SWITCH_MODE:
        this.config = { ...this.config, switchMode: value as SwitchMode };
        this.sequencer.setSwitchMode(value as SwitchMode);
        break;
      case ToolbarEvent.SWING:
        this.config = { ...this.config, swing: value };
        this.sequencer.setSwing(value);
        break;
      case ToolbarEvent.HUMAN:
        this.config = { ...this.config, human: value };
        this.sequencer.setHuman(value);
        break;
      case ToolbarEvent.STRUM:
        this.config = { ...this.config, strum: value };
        this.sequencer.setStrum(value);
        break;
    }
  }

  private onHarmonyChange(e: SynthChangeEvent<HarmonyEvent>) {
    const type = e.detail.type;
    const value = e.detail.value as number;
    switch (type) {
      case HarmonyEvent.KEY: {
        // Steppers wrap: stepping below C lands on B and vice versa.
        const key = wrap(value, 12);
        this.config = { ...this.config, key };
        this.sequencer.setKey(key);
        break;
      }
      case HarmonyEvent.SCALE: {
        const scale = wrap(value, SCALE_NAMES.length);
        this.config = { ...this.config, scale };
        this.sequencer.setScale(scale);
        break;
      }
      case HarmonyEvent.SNAP:
        this.config = { ...this.config, snap: value === 1 };
        this.sequencer.setSnap(value === 1);
        break;
      case HarmonyEvent.BRUSH:
        this.brush = value;
        break;
      case HarmonyEvent.QUALITY:
        this.quality = wrap(value, QUALITY_NAMES.length);
        break;
      case HarmonyEvent.VOICES: {
        const voices = Math.max(3, Math.min(5, value));
        this.config = { ...this.config, voices };
        this.sequencer.setVoices(voices);
        break;
      }
      case HarmonyEvent.VOICING:
        this.config = { ...this.config, voicing: value as Voicing };
        this.sequencer.setVoicing(value as Voicing);
        break;
      case HarmonyEvent.ORDER:
        this.config = { ...this.config, order: value as EmitOrder };
        this.sequencer.setOrder(value as EmitOrder);
        break;
    }
  }

  private onPatternPanelChange(e: SynthChangeEvent<PatternEvent>) {
    const type = e.detail.type;
    const value = e.detail.value as number;
    switch (type) {
      case PatternEvent.SELECT_SLOT:
        this.selectPattern(this.bank * BANK_SIZE + value);
        break;
      case PatternEvent.SELECT_BANK:
        this.selectBank(value);
        break;
      case PatternEvent.BARS:
        this.setBars(this.bars + value);
        break;
      case PatternEvent.GRID: {
        const grid = Math.max(0, Math.min(GRID_TICKS.length - 1, this.config.grid + value));
        this.config = { ...this.config, grid };
        this.sequencer.setGrid(grid);
        // The step cursor always sits on the grid.
        this.syncCursor();
        break;
      }
      case PatternEvent.VIEW:
        this.stepView(value);
        break;
      case PatternEvent.PAGE:
        this.page += value;
        break;
      case PatternEvent.OCTAVE:
        this.lowPitch = clampLowPitch(this.lowPitch + 12 * value);
        break;
      case PatternEvent.ROTATE:
        this.rotatePattern(value);
        break;
      case PatternEvent.COPY:
        this.copyPattern();
        break;
      case PatternEvent.PASTE:
        this.pastePattern();
        break;
      case PatternEvent.CLEAR:
        this.clearPattern();
        break;
    }
  }

  /** Zooming keeps the bar on the left in view. Stepping down from a VIEW
   * longer than the pattern skips the stops that would show the same thing. */
  private stepView(delta: number) {
    const left = this.originTick;
    let view = this.config.view + delta;
    while (delta < 0 && view > 0 && VIEW_BARS[view] >= this.bars) view--;
    view = Math.max(0, Math.min(VIEW_BARS.length - 1, view));
    this.config = { ...this.config, view };
    this.sequencer.setView(view);
    this.page = pageOfTick(left, this.bars, this.viewBars);
  }

  static get styles() {
    return css`
      :host {
        display: block;
        width: 100%;
        --control-label-color: var(--light-secondary);
      }

      .rollmops-layout {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        width: 100%;
        background-color: var(--main-panel-color);
        border-radius: 0 0 0.5rem 0.5rem;
        padding: 1em;
        box-sizing: border-box;
      }

      .roll-section {
        background: var(--rollmops-roll-panel-color, var(--rollmops-panel-color));
        border-radius: 0.4rem;
        padding: 0.6em;
      }
    `;
  }
}

function wrap(v: number, n: number): number {
  return ((v % n) + n) % n;
}
