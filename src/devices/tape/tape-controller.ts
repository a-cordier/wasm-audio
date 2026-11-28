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

import { TapeState, createTapeState } from "./types/tape-state";
import { TapeEvent } from "./types/tape-event";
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
} from "../../core/types";

type ControlHandler = (value: number) => void;

/**
 * TAPE — the lo-fi colour box (Niun Niggung pass, item 14). 100% wet like
 * every send/return device — dry stays on the sending channels. The DSP
 * lives entirely in tape-processor.js (per-instance state, degrade chain,
 * wow/flutter wobble); this controller is the thin main-thread half:
 * raw 0..127 state in, the same raw values out over the node's port — the
 * processor owns the mapping to real units, the way a wasm engine would.
 *
 *   input(gain) → AudioWorkletNode("tape") → output(gain)
 *
 * The stable Gain endpoints exist so the mixer can route before/after the
 * worklet node's lifetime: the shell loads the module before the factory
 * runs, and init() drops the node in between them.
 */
export class TapeController extends EventTarget implements Plugin, AudioProducer, AudioEffect, Learnable, HasPresets {
  readonly descriptor: PluginDescriptor = {
    id: "tape",
    name: "TAPE",
    kind: "effect",
    accent: "var(--tape-accent)",
    type: "instrument",
  };

  private readonly input: GainNode;
  private readonly output: GainNode;
  private node: AudioWorkletNode | null = null;
  private readonly audioContext: AudioContext;
  private state: TapeState;
  private controlHandlers = new Map<ControlID, ControlHandler>();

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.state = createTapeState();
    this.input = new GainNode(audioContext, { gain: 1 });
    this.output = new GainNode(audioContext, { gain: 1 });
    this.initControlHandlers();
  }

  init() {
    const d = this.state.deck;
    this.node = new AudioWorkletNode(this.audioContext, "tape", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      // Initial targets ride the constructor so the processor snaps its
      // smoothers to them — a fresh mount never sweeps in from defaults.
      processorOptions: {
        wow: d.wow.value,
        flutter: d.flutter.value,
        rate: d.rate.value,
        crush: d.crush.value,
        sat: d.sat.value,
        age: d.age.value,
        hiss: d.hiss.value,
      },
    });
    this.input.connect(this.node);
    this.node.connect(this.output);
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
    this.state = createTapeState(newState as Partial<TapeState>);
    this.syncParams();
    this.dispatch(TapeEvent.DECK, { ...this.state.deck });
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [
      ControlID.TAPE_WOW,
      ControlID.TAPE_FLUTTER,
      ControlID.TAPE_RATE,
      ControlID.TAPE_CRUSH,
      ControlID.TAPE_SAT,
      ControlID.TAPE_AGE,
      ControlID.TAPE_HISS,
    ].map((id) => ({
      id,
      name: ControlID[id].replace(/^TAPE_/, "").replace(/_/g, " "),
    }));
  }

  getFactoryPresets(): PresetEntry[] {
    return [
      { name: "INIT", state: createTapeState() },
      // A worn consumer deck: audible wobble, soft grit, dark hissy top.
      {
        name: "CASSETTE",
        state: createTapeState({
          deck: {
            wow: { value: 45 },
            flutter: { value: 30 },
            rate: { value: 0 },
            crush: { value: 0 },
            sat: { value: 50 },
            age: { value: 60 },
            hiss: { value: 35 },
          },
        }),
      },
      // A pocket memo machine: tiny converter, heavy wobble, dead top end.
      {
        name: "DICTAPHONE",
        state: createTapeState({
          deck: {
            wow: { value: 60 },
            flutter: { value: 50 },
            rate: { value: 70 },
            crush: { value: 45 },
            sat: { value: 75 },
            age: { value: 95 },
            hiss: { value: 55 },
          },
        }),
      },
    ];
  }

  // --- Param setters (state write → port post → notify UI) ---

  setWow(value: number) {
    this.setDeckParam("wow", value);
  }

  setFlutter(value: number) {
    this.setDeckParam("flutter", value);
  }

  setRate(value: number) {
    this.setDeckParam("rate", value);
  }

  setCrush(value: number) {
    this.setDeckParam("crush", value);
  }

  setSat(value: number) {
    this.setDeckParam("sat", value);
  }

  setAge(value: number) {
    this.setDeckParam("age", value);
  }

  setHiss(value: number) {
    this.setDeckParam("hiss", value);
  }

  private setDeckParam(key: keyof TapeState["deck"], value: number) {
    this.state.deck[key].value = value;
    this.syncParams();
    this.dispatch(TapeEvent.DECK, { ...this.state.deck });
  }

  private dispatch(event: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  /** Post the whole deck; the processor one-poles every target itself, so
   * there is no snap/ramp split on this side. */
  private syncParams() {
    const d = this.state.deck;
    this.node?.port.postMessage({
      type: "params",
      wow: d.wow.value,
      flutter: d.flutter.value,
      rate: d.rate.value,
      crush: d.crush.value,
      sat: d.sat.value,
      age: d.age.value,
      hiss: d.hiss.value,
    });
  }

  private initControlHandlers() {
    const reg = (id: ControlID, update: (v: number) => void) => {
      this.controlHandlers.set(id, update);
    };
    reg(ControlID.TAPE_WOW, (v) => this.setWow(v));
    reg(ControlID.TAPE_FLUTTER, (v) => this.setFlutter(v));
    reg(ControlID.TAPE_RATE, (v) => this.setRate(v));
    reg(ControlID.TAPE_CRUSH, (v) => this.setCrush(v));
    reg(ControlID.TAPE_SAT, (v) => this.setSat(v));
    reg(ControlID.TAPE_AGE, (v) => this.setAge(v));
    reg(ControlID.TAPE_HISS, (v) => this.setHiss(v));
  }
}
