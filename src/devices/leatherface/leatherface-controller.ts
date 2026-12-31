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

import {
  BladeName,
  MAX_STEPS,
  MODE_CHANCE,
  MODE_STEP,
  PATTERN_COUNT,
  StoredLeatherfaceState,
  LeatherfacePattern,
  LeatherfaceState,
  createLeatherfaceState,
  patternIndex,
  PeakSource,
  tempo,
} from "./types/leatherface-state";
import { LeatherfaceEvent } from "./types/leatherface-event";
import { BUILT_BLADES, BladeStepper } from "./blades";
import { Block, StepsClip } from "./blocks";
import { PeakListener } from "./peak-listener";
import { LeatherfacePatternBuffer } from "./pattern-buffer";
import { leatherfacePresets } from "./presets";
import type { StepRange } from "../../components/common/grid/step-gestures";
import { ControlID } from "../../control/types";
import {
  Plugin,
  PluginDescriptor,
  AudioProducer,
  AudioEffect,
  Learnable,
  HasPresets,
  LearnableParam,
  PresetEntry,
  ClockObserver,
  PatternAddressable,
  TransportAnchor,
  MIX_CHANGED,
} from "../../core/types";

type ControlHandler = (value: number) => void;

/** From play to the first step, as the transport has it: time for the messages
 * to reach the worklet before the frame they name. */
const START_LEAD_S = 0.025;

/** Everything but the patterns, which live in the shared buffer. */
type Settings = Omit<LeatherfaceState, "patterns">;

/** One raw number per field: `{ chance: { value: 45 } }` → `{ chance: 45 }`. */
const rawValues = (section: Record<string, { value: number }>) =>
  Object.fromEntries(Object.entries(section).map(([key, field]) => [key, field.value]));

/**
 * LEATHERFACE — clock-synced glitch cuts (Niun Niggung pass, item 17; blades and
 * the drawn pattern, item 32). 100% wet like every send/return device. The DSP lives in leatherface-processor.js;
 * this is the thin main-thread half: raw 0..127 state over the port, plus
 * the clock the engine hears (the instrument-LFO __clock path — the processor
 * derives beats itself, so the grid costs no tick messages). With SYNC on that
 * is the master's, off the ClockObserver feed, and the device rests while the
 * master is stopped; off, it is an anchor and a BPM of the device's own, and it
 * rests until play. The pattern is the exception to "over the port": it sits in
 * a SharedArrayBuffer both sides hold. TRIG is the first edge-detecting learnable: a hardware
 * momentary sends 127 then 0 as plain CC values, so handleControlChange
 * fires on the rise across 64 and swallows the release.
 * PatternAddressable: SONG switches and mutes it on the bar, like a sequencer.
 *
 *   input(gain) → AudioWorkletNode("leatherface") → output(gain)
 */
export class LeatherfaceController
  extends EventTarget
  implements Plugin, AudioProducer, AudioEffect, Learnable, HasPresets, ClockObserver, PatternAddressable
{
  readonly descriptor: PluginDescriptor = {
    id: "leatherface",
    name: "LEATHERFACE",
    kind: "effect",
    accent: "var(--leatherface-accent)",
    type: "instrument",
  };

  private readonly input: GainNode;
  private readonly output: GainNode;
  private node: AudioWorkletNode | null = null;
  private readonly peakListener: PeakListener;
  private readonly audioContext: AudioContext;
  private state: Settings;
  private readonly pattern = new LeatherfacePatternBuffer();
  private controlHandlers = new Map<ControlID, ControlHandler>();
  /** The master, as last heard: kept while SYNC is off, to rejoin it. */
  private master = { anchor: { contextTime: 0, bpm: 120, startFrame: 0 }, playing: false };
  /** Beat 0 of the device's own clock. Its tempo is `clock.bpm`. */
  private ownStart = 0;
  /** What `__run` last said, null = nothing yet. */
  private told: boolean | null = null;
  private lastTrigRaw = new Map<BladeName, number>();
  /** Routing, not state (item 30): inserted on a feeder vs on its SEND loop. */
  private insertedFlag = false;
  /** The pattern a frame-targeted switch is on its way to. */
  private target: number | null = null;
  /** As the worklet confirmed it. Volatile, never state: SONG owns it. */
  private muted = false;

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.state = this.adopt(createLeatherfaceState());
    this.peakListener = new PeakListener(audioContext);
    this.input = new GainNode(audioContext, { gain: 1 });
    this.output = new GainNode(audioContext, { gain: 1 });
    this.initControlHandlers();
  }

  init() {
    this.node = new AudioWorkletNode(this.audioContext, "leatherface", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      // Initial targets ride the constructor so a fresh mount starts right.
      processorOptions: {
        ...this.params(),
        pattern: this.pattern.buffer,
        selected: this.selectedPattern,
        key: this.peakListener.buffer,
        inserted: this.insertedFlag,
        resting: true, // until __run
      },
    });
    this.node.port.onmessage = (e) => this.onWorkletMessage(e.data);
    this.input.connect(this.node);
    this.node.connect(this.output);
    this.peakListener.listen(this.state.peakSource?.id ?? null);
    // observe() may have fired before there was a node.
    this.told = null;
    this.syncClock();
  }

  private onWorkletMessage(message: { type: string; index: number; muted: boolean }) {
    if (message.type === "__pattern_applied") {
      // Overtaken by a switch by hand, it no longer counts; by another target,
      // it does, until that one lands.
      if (this.target === null) return;
      if (message.index === this.target) this.target = null;
      this.showPattern(message.index);
    } else if (message.type === "__mute_applied" && message.muted !== this.muted) {
      this.muted = message.muted;
      this.dispatch(LeatherfaceEvent.MUTE, { muted: this.muted });
    }
  }

  /** ClockObserver — fires on observe, start, stop and every tempo change. */
  onClock(anchor: TransportAnchor, playing: boolean): void {
    this.master = { anchor, playing };
    if (this.synced) this.syncClock();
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

  getInputNode(): AudioNode {
    return this.input;
  }

  /** AudioEffect — the shell says where the device sits (item 30). The dry
   * path lives in the processor here, not in native gains: inserted, the
   * input passes and a block REPLACES it sample-exactly (by MIX); on a
   * SEND loop the output is the block alone, as ever. */
  setInserted(on: boolean): void {
    this.insertedFlag = on;
    this.node?.port.postMessage({ type: "inserted", on });
    this.dispatch(LeatherfaceEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  get inserted(): boolean {
    return this.insertedFlag;
  }

  getMix(): number {
    return this.state.blend.mix.value;
  }

  get defaultMix(): number {
    return createLeatherfaceState().blend.mix.value;
  }

  /** How much a block replaces the dry, raw 0..127 — stored either way,
   * audible only while inserted. */
  setMix(value: number) {
    this.state.blend.mix.value = value;
    this.syncParams();
    this.dispatch(LeatherfaceEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  loadState(state: unknown): void {
    if (state) this.setState(state);
  }

  dispose(): void {
    this.peakListener.dispose();
    if (this.node) {
      this.node.port.postMessage({ type: "__dispose" });
      this.node.port.onmessage = null;
      this.node.disconnect();
    }
    this.input.disconnect();
    this.output.disconnect();
    this.node = null;
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.controlHandlers.get(controlId)?.(value);
  }

  getState(): LeatherfaceState {
    return { ...this.state, patterns: this.pattern.readAll() };
  }

  setState(newState: unknown) {
    const { sync, bpm, run } = this.state.clock;
    this.state = this.adopt(createLeatherfaceState(newState as StoredLeatherfaceState, { sync, bpm, run }));
    if (this.node) this.peakListener.listen(this.state.peakSource?.id ?? null);
    this.syncParams();
    this.syncPattern();
    this.setMuteAt(false);
    this.reclock({ sync: sync.value === 1, bpm: bpm.value, run: run.value === 1 });
    this.dispatch(LeatherfaceEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
    this.dispatchParams();
    this.dispatch(LeatherfaceEvent.PATTERN, { replaced: true });
    return this.getState();
  }

  /** The patterns go to the shared buffer, the rest stays here. */
  private adopt({ patterns, ...settings }: LeatherfaceState): Settings {
    this.pattern.load(patterns);
    return settings;
  }

  getLearnableParams(): LearnableParam[] {
    return [
      ...BUILT_BLADES.flatMap((b) => [b.chance, ...b.knobs.map((k) => k.controlId), b.trig]),
      ControlID.LF_PEAK,
      ControlID.LF_MIX,
    ].map((id) => ({
      id,
      name: ControlID[id].replace(/^LF_/, "").replace(/_/g, " "),
    }));
  }

  getFactoryPresets(): PresetEntry[] {
    return leatherfacePresets();
  }

  // --- Setters (state write → port post → notify UI). What a mode does not
  // --- use is inert in it, whoever writes: panel, MIDI-learn or automation.

  private get stepping(): boolean {
    return this.state.clock.mode.value === MODE_STEP;
  }

  setMode(mode: number) {
    this.state.clock.mode.value = mode === MODE_STEP ? MODE_STEP : MODE_CHANCE;
    this.applyParams();
  }

  setDiv(value: number) {
    this.state.clock.div.value = value;
    this.applyParams();
  }

  // --- What drives the device: the master, or its own play and BPM ---

  private get synced(): boolean {
    return this.state.clock.sync.value === 1;
  }

  /** Is the transport it follows playing? */
  get running(): boolean {
    return this.synced ? this.master.playing : this.state.clock.run.value === 1;
  }

  /** The tempo in force. */
  get bpm(): number {
    return this.synced ? this.master.anchor.bpm : this.state.clock.bpm.value;
  }

  /** Off, nothing is heard: the device takes the clock over as it stands, and
   * goes on if it was going. On, it joins the master where the master is. */
  setSync(on: boolean) {
    if (on === this.synced) return;
    const { sync, bpm, run } = this.state.clock;
    if (!on) {
      this.ownStart = this.master.anchor.contextTime;
      bpm.value = this.master.anchor.bpm;
      run.value = this.master.playing ? 1 : 0;
    }
    sync.value = on ? 1 : 0;
    this.syncClock(on);
    this.dispatchParams();
  }

  /** Play, from step 1, or stop. */
  setRun(on: boolean) {
    if (this.synced || on === this.running) return;
    this.state.clock.run.value = on ? 1 : 0;
    if (on) this.startOwn();
    else this.syncClock();
    this.dispatchParams();
  }

  setBpm(value: number) {
    if (this.synced) return;
    const bpm = tempo(value);
    if (bpm === this.bpm) return;
    this.retimeOwn(this.bpm, bpm);
    this.state.clock.bpm.value = bpm;
    this.syncClock();
    this.dispatchParams();
  }

  private startOwn() {
    if (this.audioContext.state === "suspended") void this.audioContext.resume();
    this.ownStart = this.audioContext.currentTime + START_LEAD_S;
    this.syncClock(true);
  }

  /** The beat it is on stays the beat it is on (the transport's setBpm). */
  private retimeOwn(from: number, to: number) {
    const now = this.audioContext.currentTime;
    this.ownStart = now - ((now - this.ownStart) * from) / to;
  }

  /** After a state load. A device that ran on its own clock and still does
   * keeps its place; one that now does starts. */
  private reclock(was: { sync: boolean; bpm: number; run: boolean }) {
    if (this.synced || !this.running) {
      this.syncClock(this.synced !== was.sync);
    } else if (!was.sync && was.run) {
      this.retimeOwn(was.bpm, this.bpm);
      this.syncClock();
    } else {
      this.told = null; // off the master's run, if it was on it
      this.startOwn();
    }
  }

  /** The clock in force, for the engine. `swapped`: it is another one than
   * before, so the grid is as well. A start names its frame; joining a clock
   * already under way takes the next step, wherever in the loop that is. */
  private syncClock(swapped = false) {
    const { running, bpm } = this;
    const { sampleRate, currentTime } = this.audioContext;
    const startFrame = this.synced ? this.master.anchor.startFrame : Math.round(this.ownStart * sampleRate);
    this.node?.port.postMessage({ type: "__clock", anchorFrame: startFrame, bpm, playing: running, swapped });
    if (running !== this.told) {
      this.told = running;
      const ahead = startFrame > currentTime * sampleRate;
      this.node?.port.postMessage({ type: "__run", on: running, frame: running && ahead ? startFrame : 0 });
    }
    this.dispatch(LeatherfaceEvent.CLOCK, { running, bpm });
  }

  /** A blade's odds per step — CHANCE mode's decider. */
  setChance(blade: BladeName, value: number) {
    if (this.stepping) return;
    this.setBladeParam(blade, "chance", value);
  }

  /** CHANCE rolls only right after a step this loud, 0 = at every step. */
  setPeak(value: number) {
    if (this.stepping) return;
    this.state.clock.peak.value = value;
    this.applyParams();
  }

  /** Whose peaks count, null = what goes through the device. */
  setPeakSource(source: PeakSource | null) {
    if (this.stepping) return;
    this.state.peakSource = source && { id: source.id, label: source.label };
    this.peakListener.listen(source?.id ?? null);
    this.applyParams();
  }

  /** How many steps a hit holds, 1..16 — a rolled one or a TRIG. Drawn
   * blocks carry their own. */
  setLen(blade: BladeName, value: number) {
    this.setBladeParam(blade, "len", Math.max(1, Math.min(16, Math.round(value))));
  }

  /** A discrete setting, held to its range. */
  setBladeOption(blade: BladeName, { key, min, max }: BladeStepper, value: number) {
    this.setBladeParam(blade, key, Math.max(min, Math.min(max, Math.round(value))));
  }

  setBladeParam(blade: BladeName, key: string, value: number) {
    (this.state.blades[blade] as Record<string, { value: number }>)[key].value = value;
    this.applyParams();
  }

  /** Fire a blade NOW for its LEN — the unquantized performance path, in
   * either mode. Not a setting: nothing is written to state. */
  trigger(blade: BladeName) {
    this.node?.port.postMessage({ type: "trig", blade });
  }

  // --- PatternAddressable (song mode) ---

  readonly patternCount = PATTERN_COUNT;

  /** The one that plays, is shown and takes the edits. */
  get selectedPattern(): number {
    return this.state.clock.pattern.value;
  }

  /** What the PAT LCD shows. */
  patternLabel(index: number): string {
    return String(patternIndex(index) + 1);
  }

  patternHasContent(index: number): boolean {
    return this.pattern.hasContent(patternIndex(index));
  }

  /**
   * With a frame: the worklet lands the pattern's first step on the first step
   * boundary at or past it, and only its word makes it the selected one. The
   * pattern that plays already keeps its phase, and calls off a switch on its
   * way. Without one, or with the device at rest: selected here and now,
   * heard from the next step on, wherever in the loop that is.
   */
  selectPatternAt(index: number, frame = 0): void {
    const pattern = patternIndex(index);
    if (pattern === this.selectedPattern) {
      if (this.target !== null) this.syncPattern();
    } else if (frame > 0 && this.running) {
      this.target = pattern;
      this.node?.port.postMessage({ type: "__pattern_at", index: pattern, frame });
    } else {
      this.showPattern(pattern);
      this.syncPattern();
    }
  }

  /** Rests both deciders; TRIG stays live. On the first step boundary at or
   * past `frame`, else at once. */
  setMuteAt(muted: boolean, frame = 0): void {
    const at = this.running ? frame : 0;
    this.node?.port.postMessage({ type: "__mute", muted, frame: at });
  }

  isMuted(): boolean {
    return this.muted;
  }

  private showPattern(index: number) {
    this.state.clock.pattern.value = index;
    this.dispatchParams();
    this.dispatch(LeatherfaceEvent.PATTERN, { replaced: true });
  }

  /** The selected pattern, in a message of its own: riding `params`, a knob
   * turned while a switch is on its way would undo it. */
  private syncPattern() {
    this.target = null;
    this.node?.port.postMessage({ type: "__pattern", index: this.selectedPattern });
  }

  // --- The pattern (shared memory: nothing to post) ---

  /** The selected pattern, in its saved form (a fresh copy). */
  getPattern(): LeatherfacePattern {
    return this.pattern.read(this.selectedPattern);
  }

  setSteps(steps: number) {
    this.editPattern(() => this.pattern.setSteps(this.selectedPattern, steps));
  }

  /** Draw one block over steps `start`..`end`. A CUT block clears the other
   * CUT rows under it — there is one read head. */
  drawBlock(blade: BladeName, start: number, end: number) {
    this.editPattern(() => this.pattern.drawBlock(this.selectedPattern, blade, start, end));
  }

  eraseCells(blade: BladeName, start: number, end: number) {
    this.editPattern(() => this.pattern.erase(this.selectedPattern, blade, start, end));
  }

  /** DEPTH (1..127) of the whole block that holds the cell. Sounding blocks
   * keep the one they started with. */
  setDepth(blade: BladeName, step: number, depth: number) {
    this.editPattern(() => this.pattern.setDepth(this.selectedPattern, blade, step, depth));
  }

  /** The blocks the range touches, in row order. */
  blocksIn(range: StepRange): Block[] {
    return this.pattern.blocksIn(this.selectedPattern, range);
  }

  /** The range of every row, ties and DEPTH included; a block it cuts into
   * begins at the cut. */
  copySteps(range: StepRange): StepsClip {
    return this.pattern.readSteps(this.selectedPattern, range);
  }

  pasteSteps(at: number, clip: StepsClip) {
    this.editPattern(() => this.pattern.writeSteps(this.selectedPattern, at, clip));
  }

  /** The whole pattern replaced, its length too. */
  pastePattern(pattern: LeatherfacePattern) {
    this.editPattern(() => this.pattern.write(this.selectedPattern, pattern), true);
  }

  clearSteps(range: StepRange) {
    this.editPattern(() => this.pattern.eraseSteps(this.selectedPattern, range));
  }

  /** Every cell, the ones past STEPS included; the length stays. */
  clearPattern() {
    this.clearSteps({ start: 0, end: MAX_STEPS - 1 });
  }

  /** Round the loop by `delta` steps, all rows together. */
  rotatePattern(delta: number) {
    this.editPattern(() => this.pattern.rotate(this.selectedPattern, delta));
  }

  /** The one gate: the pattern is inert in CHANCE, whoever edits it. */
  private editPattern(edit: () => void, replaced = false) {
    if (!this.stepping) return;
    edit();
    this.dispatch(LeatherfaceEvent.PATTERN, { replaced });
  }

  /** The step the worklet is playing, -1 = none (read it per frame). */
  get playingStep(): number {
    return this.pattern.playingStep;
  }

  /** The sounding blades, a bit each at their index in BLADES. */
  get activeBlades(): number {
    return this.pattern.activeBlades;
  }

  /** Has the running step reached PEAK? */
  get peakReached(): boolean {
    return this.pattern.peakReached;
  }

  private applyParams() {
    this.syncParams();
    this.dispatchParams();
  }

  private dispatchParams() {
    this.dispatch(LeatherfaceEvent.PARAMS, {
      clock: this.state.clock,
      peakSource: this.state.peakSource,
      blades: this.state.blades,
    });
  }

  private dispatch(event: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  /** The processor's inputs, raw — it maps them to units itself. */
  private params() {
    const { clock, blades, blend } = this.state;
    return {
      mode: clock.mode.value,
      div: clock.div.value,
      mix: blend.mix.value,
      peak: clock.peak.value,
      keyed: this.state.peakSource !== null,
      blades: Object.fromEntries(BUILT_BLADES.map(({ name }) => [name, rawValues(blades[name])])),
    };
  }

  /** Post them all; the processor only ever applies them to FUTURE
   * blocks. */
  private syncParams() {
    this.node?.port.postMessage({ type: "params", ...this.params() });
  }

  private initControlHandlers() {
    const reg = (id: ControlID, update: (v: number) => void) => {
      this.controlHandlers.set(id, update);
    };
    for (const blade of BUILT_BLADES) {
      reg(blade.chance, (v) => this.setChance(blade.name, v));
      for (const { key, controlId } of blade.knobs) reg(controlId, (v) => this.setBladeParam(blade.name, key, v));
      // Edge-fire: a momentary button's press (rise across 64) triggers; its
      // release (and a held value, e.g. MOTION settling) is swallowed.
      reg(blade.trig, (v) => {
        const was = this.lastTrigRaw.get(blade.name) ?? 0;
        this.lastTrigRaw.set(blade.name, v);
        if (v >= 64 && was < 64) this.trigger(blade.name);
      });
    }
    reg(ControlID.LF_PEAK, (v) => this.setPeak(v));
    // Inert on a SEND loop, like the ghosted knob (the gate sits where
    // MIDI-learn and automation converge).
    reg(ControlID.LF_MIX, (v) => { if (this.insertedFlag) this.setMix(v); });
  }
}
