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

import { StutterState, createStutterState } from "./types/stutter-state";
import { StutterEvent } from "./types/stutter-event";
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
  TransportAnchor,
  MIX_CHANGED,
} from "../../core/types";

type ControlHandler = (value: number) => void;

/**
 * STUTTER — clock-synced beat repeat (Niun Niggung pass, item 17). 100%
 * wet like every send/return device. The DSP lives in stutter-processor.js;
 * this is the thin main-thread half: raw 0..127 state over the port, plus
 * the ClockObserver feed (the first effect to take the instrument-LFO
 * __clock path — the processor derives beats itself, so the grid costs no
 * tick messages). TRIG is the first edge-detecting learnable: a hardware
 * momentary sends 127 then 0 as plain CC values, so handleControlChange
 * fires on the rise across 64 and swallows the release.
 *
 *   input(gain) → AudioWorkletNode("stutter") → output(gain)
 */
export class StutterController
  extends EventTarget
  implements Plugin, AudioProducer, AudioEffect, Learnable, HasPresets, ClockObserver
{
  readonly descriptor: PluginDescriptor = {
    id: "stutter",
    name: "STUTTER",
    kind: "effect",
    accent: "var(--stutter-accent)",
    type: "instrument",
  };

  private readonly input: GainNode;
  private readonly output: GainNode;
  private node: AudioWorkletNode | null = null;
  private readonly audioContext: AudioContext;
  private state: StutterState;
  private controlHandlers = new Map<ControlID, ControlHandler>();
  // observe() may fire before init() creates the node — replayed there.
  private lastClock: { anchor: TransportAnchor; playing: boolean } | null = null;
  private lastTrigRaw = 0;
  /** Routing, not state (item 30): inserted on a feeder vs on its SEND loop. */
  private insertedFlag = false;

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.state = createStutterState();
    this.input = new GainNode(audioContext, { gain: 1 });
    this.output = new GainNode(audioContext, { gain: 1 });
    this.initControlHandlers();
  }

  init() {
    const r = this.state.repeat;
    this.node = new AudioWorkletNode(this.audioContext, "stutter", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      // Initial targets ride the constructor so a fresh mount starts right.
      processorOptions: {
        chance: r.chance.value,
        div: r.div.value,
        reps: r.reps.value,
        decay: r.decay.value,
        pitch: r.pitch.value,
        rev: r.rev.value,
        mix: this.state.blend.mix.value,
        inserted: this.insertedFlag,
      },
    });
    this.node.port.onmessage = this.onPortMessage;
    this.input.connect(this.node);
    this.node.connect(this.output);
    if (this.lastClock) this.onClock(this.lastClock.anchor, this.lastClock.playing);
  }

  /** ClockObserver — fires on observe, start, stop and every tempo change. */
  onClock(anchor: TransportAnchor, playing: boolean): void {
    this.lastClock = { anchor, playing };
    this.node?.port.postMessage({
      type: "__clock",
      anchorFrame: anchor.startFrame,
      bpm: anchor.bpm,
      playing,
    });
  }

  private onPortMessage = (e: MessageEvent) => {
    if (e.data?.type === "burst") {
      this.dispatch(StutterEvent.BURST, { on: e.data.on === true });
    }
  };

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
   * input passes and a burst REPLACES it sample-exactly (by MIX); on a
   * SEND loop the output is the burst alone, as ever. */
  setInserted(on: boolean): void {
    this.insertedFlag = on;
    this.node?.port.postMessage({ type: "inserted", on });
    this.dispatch(StutterEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  get inserted(): boolean {
    return this.insertedFlag;
  }

  getMix(): number {
    return this.state.blend.mix.value;
  }

  get defaultMix(): number {
    return createStutterState().blend.mix.value;
  }

  /** How much a burst replaces the dry, raw 0..127 — stored either way,
   * audible only while inserted. */
  setMix(value: number) {
    this.state.blend.mix.value = value;
    this.syncParams();
    this.dispatch(StutterEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  loadState(state: unknown): void {
    if (state) this.setState(state);
  }

  dispose(): void {
    this.node?.port.postMessage({ type: "__dispose" });
    this.node?.disconnect();
    this.input.disconnect();
    this.output.disconnect();
    this.node = null;
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.controlHandlers.get(controlId)?.(value);
  }

  getState() {
    return { ...this.state };
  }

  setState(newState: unknown) {
    this.state = createStutterState(newState as Partial<StutterState>);
    this.syncParams();
    this.dispatch(StutterEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
    this.dispatch(StutterEvent.PARAMS, { ...this.state.repeat });
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [
      ControlID.ST_CHANCE,
      ControlID.ST_DECAY,
      ControlID.ST_PITCH,
      ControlID.ST_REV,
      ControlID.ST_TRIG,
      ControlID.ST_MIX,
    ].map((id) => ({
      id,
      name: ControlID[id].replace(/^ST_/, "").replace(/_/g, " "),
    }));
  }

  getFactoryPresets(): PresetEntry[] {
    return [
      { name: "INIT", state: createStutterState() },
      // The bread-and-butter: eighth-note grabs, moderate odds.
      {
        name: "EIGHTH",
        state: createStutterState({
          repeat: {
            chance: { value: 60 },
            div: { value: 5 },
            reps: { value: 4 },
            decay: { value: 50 },
            pitch: { value: 63.5 },
            rev: { value: 0 },
          },
        }),
      },
      // Sixteenth bursts climbing out of the groove.
      {
        name: "RISER",
        state: createStutterState({
          repeat: {
            chance: { value: 55 },
            div: { value: 6 },
            reps: { value: 8 },
            decay: { value: 20 },
            pitch: { value: 96 },
            rev: { value: 0 },
          },
        }),
      },
      // Quarter slices sagging backwards into the floor.
      {
        name: "SLACKEN",
        state: createStutterState({
          repeat: {
            chance: { value: 45 },
            div: { value: 4 },
            reps: { value: 6 },
            decay: { value: 80 },
            pitch: { value: 30 },
            rev: { value: 90 },
          },
        }),
      },
    ];
  }

  // --- Param setters (state write → port post → notify UI) ---

  setChance(value: number) {
    this.setRepeatParam("chance", value);
  }

  setDiv(value: number) {
    this.setRepeatParam("div", value);
  }

  setReps(value: number) {
    this.setRepeatParam("reps", Math.max(1, Math.min(16, Math.round(value))));
  }

  setDecay(value: number) {
    this.setRepeatParam("decay", value);
  }

  setPitch(value: number) {
    this.setRepeatParam("pitch", value);
  }

  setRev(value: number) {
    this.setRepeatParam("rev", value);
  }

  /** Seize the last division and burst NOW — the unquantized performance
   * path (the CHANCE path stays on the boundary grid). Not a setting:
   * nothing is written to state. */
  trigger() {
    this.node?.port.postMessage({ type: "trig" });
  }

  private setRepeatParam(key: keyof StutterState["repeat"], value: number) {
    this.state.repeat[key].value = value;
    this.syncParams();
    this.dispatch(StutterEvent.PARAMS, { ...this.state.repeat });
  }

  private dispatch(event: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  /** Post the whole section; the processor maps raw → units itself and
   * only ever applies them to FUTURE windows/bursts. */
  private syncParams() {
    const r = this.state.repeat;
    this.node?.port.postMessage({
      type: "params",
      chance: r.chance.value,
      div: r.div.value,
      reps: r.reps.value,
      decay: r.decay.value,
      pitch: r.pitch.value,
      rev: r.rev.value,
      mix: this.state.blend.mix.value,
    });
  }

  private initControlHandlers() {
    const reg = (id: ControlID, update: (v: number) => void) => {
      this.controlHandlers.set(id, update);
    };
    reg(ControlID.ST_CHANCE, (v) => this.setChance(v));
    reg(ControlID.ST_DECAY, (v) => this.setDecay(v));
    reg(ControlID.ST_PITCH, (v) => this.setPitch(v));
    reg(ControlID.ST_REV, (v) => this.setRev(v));
    // Edge-fire: a momentary button's press (rise across 64) triggers; its
    // release (and a held value, e.g. MOTION settling) is swallowed.
    reg(ControlID.ST_TRIG, (v) => {
      const was = this.lastTrigRaw;
      this.lastTrigRaw = v;
      if (v >= 64 && was < 64) this.trigger();
    });
    // Inert on a SEND loop, like the ghosted knob (the gate sits where
    // MIDI-learn and automation converge).
    reg(ControlID.ST_MIX, (v) => { if (this.insertedFlag) this.setMix(v); });
  }
}
