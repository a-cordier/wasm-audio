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

import { ChorusState, createChorusState, VOICE_COUNTS } from "./types/chorus-state";
import { ChorusEvent } from "./types/chorus-event";
import { ControlID } from "../../control/types";
import { InsertMix } from "../../core/insert-mix";
import {
  Plugin,
  PluginDescriptor,
  AudioProducer,
  AudioEffect,
  Learnable,
  HasPresets,
  LearnableParam,
  PresetEntry,
  MIX_CHANGED,
} from "../../core/types";

type ControlHandler = (value: number) => void;

/** 10 ms one-pole on every param — the mixer's anti-zipper constant. */
const RAMP_TC = 0.01;

// Detuned comb bases, one per voice. Voices 1–2 keep the original pair
// (15/21 ms) so a two-voice chorus is byte-for-byte the pre-ensemble device;
// the rest interleave between them. Worst-case modulation (8 ms sine depth
// + 6 ms wander) keeps every delayTime inside (1 ms, 38 ms) ⊂ (0, MAX_DELAY).
const VOICE_BASES = [0.015, 0.021, 0.018, 0.024, 0.017, 0.023];
const MAX_VOICES = VOICE_BASES.length;
const MAX_DELAY = 0.06;

// One shared sine feeds every voice through a signed, tapered gain: pairs
// alternate phase (the original ±d idiom) and later pairs ride shallower,
// so the ensemble shimmers instead of pumping in step.
const SINE_SIGNS = [1, -1, 0.8, -0.8, 0.6, -0.6];

// Raw 0..127 → real units (the controller is the engine for a native-node
// device, so the Range mapping lives here, at the node boundary).
const rateHz = (raw: number) => 0.05 * Math.pow(160, raw / 127); // 0.05..8 Hz, log
const depthSeconds = (raw: number) => (raw / 127) * 0.008; // 0..8 ms
const spreadAmount = (raw: number) => raw / 127; // 0..1 pan split
const wanderSeconds = (raw: number) => (raw / 127) * 0.006; // 0..6 ms random drift

// WANDER's modulator is a looped buffer of band-limited noise (0.25–2 Hz),
// one per voice with its own random phases — decorrelation by construction.
// The band-limiting happens at synthesis, not through a runtime lowpass: a
// biquad at these frequencies would pass ~0.6% of white-noise RMS and the
// knob would do nothing. Every component is periodic in the loop, so the
// seam is inaudible.
const WANDER_LOOP_SECONDS = 4;
function makeWanderBuffer(ctx: BaseAudioContext): AudioBuffer {
  const length = Math.round(WANDER_LOOP_SECONDS * ctx.sampleRate);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const parts = 8; // harmonics of 1/4 Hz: 0.25..2 Hz
  const amps: number[] = [];
  const phases: number[] = [];
  for (let k = 0; k < parts; k++) {
    amps.push(0.3 + 0.7 * Math.random());
    phases.push(Math.random() * 2 * Math.PI);
  }
  let peak = 0;
  for (let i = 0; i < length; i++) {
    let v = 0;
    const t = i / ctx.sampleRate;
    for (let k = 0; k < parts; k++) {
      v += amps[k] * Math.sin(2 * Math.PI * ((k + 1) / WANDER_LOOP_SECONDS) * t + phases[k]);
    }
    data[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  for (let i = 0; i < length; i++) data[i] /= peak; // full throw = the mapped depth
  return buffer;
}

/**
 * Wet-only ensemble doubling with stereo spread — 100% wet like every effect
 * device: the dry signal stays on the sending channels, blend lives on their
 * SEND knobs and this device's return fader. Native nodes only (no worklet,
 * no build step):
 *
 *   input → voice_i(delay) → voiceGain_i → pan_i → output     (i = 0..5)
 *   lfo(sine) → depth_i(±taper·d) → voice_i.delayTime         (shared vibrato)
 *   noise_i(loop) → wander_i(w) → voice_i.delayTime           (per-voice drift)
 *
 * All six chains exist from birth; VOICES enables 2/4/6 of them by ramping
 * voiceGains — no graph rebuilds, no clicks. The output gain is 1/√N
 * (equal-power, N=2 = the original −3 dB). No feedback path (plain chorus,
 * not flanger) — nothing recirculates.
 */
export class ChorusController extends EventTarget implements Plugin, AudioProducer, AudioEffect, Learnable, HasPresets {
  readonly descriptor: PluginDescriptor = {
    id: "chorus",
    name: "CHORUS",
    kind: "effect",
    accent: "var(--chorus-accent)",
    type: "instrument",
  };

  private readonly input: GainNode;
  private readonly voices: DelayNode[] = [];
  private readonly voiceGains: GainNode[] = [];
  private readonly pans: StereoPannerNode[] = [];
  private readonly depthGains: GainNode[] = [];
  private readonly wanderSources: AudioBufferSourceNode[] = [];
  private readonly wanderGains: GainNode[] = [];
  private readonly lfo: OscillatorNode;
  private readonly output: GainNode;
  /** The dry path (item 30): full wet on a SEND loop, MIX-blended inserted. */
  private readonly mix: InsertMix;
  private readonly audioContext: AudioContext;
  private state: ChorusState;
  private controlHandlers = new Map<ControlID, ControlHandler>();

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.state = createChorusState();

    this.input = new GainNode(audioContext, { gain: 1 });
    this.lfo = new OscillatorNode(audioContext, { type: "sine" });
    this.output = new GainNode(audioContext, { gain: Math.SQRT1_2 });

    for (let i = 0; i < MAX_VOICES; i++) {
      const delay = new DelayNode(audioContext, { delayTime: VOICE_BASES[i], maxDelayTime: MAX_DELAY });
      const voiceGain = new GainNode(audioContext, { gain: i < 2 ? 1 : 0 });
      const pan = new StereoPannerNode(audioContext, { pan: 0 });
      const depthGain = new GainNode(audioContext, { gain: 0 });
      const wanderSource = new AudioBufferSourceNode(audioContext, {
        buffer: makeWanderBuffer(audioContext),
        loop: true,
      });
      const wanderGain = new GainNode(audioContext, { gain: 0 });

      this.input.connect(delay);
      delay.connect(voiceGain);
      voiceGain.connect(pan);
      pan.connect(this.output);
      this.lfo.connect(depthGain);
      depthGain.connect(delay.delayTime);
      wanderSource.connect(wanderGain);
      wanderGain.connect(delay.delayTime);
      wanderSource.start();

      this.voices.push(delay);
      this.voiceGains.push(voiceGain);
      this.pans.push(pan);
      this.depthGains.push(depthGain);
      this.wanderSources.push(wanderSource);
      this.wanderGains.push(wanderGain);
    }
    this.lfo.start();

    // Equal-power — the wet is decorrelated from the dry.
    this.mix = new InsertMix(audioContext, this.input, this.output, "power");
    this.mix.setMix(this.state.blend.mix.value, true);

    this.initControlHandlers();
  }

  init() {
    this.syncParams(true);
  }

  connectAudio(destination: AudioNode): void {
    this.mix.output.connect(destination);
  }

  disconnectAudio(): void {
    this.mix.output.disconnect();
  }

  getOutputNode(): AudioNode {
    return this.mix.output;
  }

  getInputNode(): AudioNode {
    return this.input;
  }

  /** AudioEffect — the shell says where the device sits (item 30): on its
   * SEND loop (full wet) or inserted on a feeder (MIX blends dry and wet). */
  setInserted(on: boolean): void {
    this.mix.setInserted(on);
    this.dispatch(ChorusEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  get inserted(): boolean {
    return this.mix.isInserted;
  }

  getMix(): number {
    return this.state.blend.mix.value;
  }

  get defaultMix(): number {
    return createChorusState().blend.mix.value;
  }

  /** Dry/wet, raw 0..127 — stored either way, audible only while inserted. */
  setMix(value: number) {
    this.state.blend.mix.value = value;
    this.mix.setMix(value);
    this.dispatch(ChorusEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
  }

  loadState(state: unknown): void {
    if (state) this.setState(state);
  }

  dispose(): void {
    this.mix.dispose();
    this.lfo.stop();
    this.lfo.disconnect();
    this.input.disconnect();
    this.output.disconnect();
    for (let i = 0; i < MAX_VOICES; i++) {
      this.wanderSources[i].stop();
      this.wanderSources[i].disconnect();
      this.wanderGains[i].disconnect();
      this.depthGains[i].disconnect();
      this.voices[i].disconnect();
      this.voiceGains[i].disconnect();
      this.pans[i].disconnect();
    }
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.controlHandlers.get(controlId)?.(value);
  }

  getState() {
    return { ...this.state };
  }

  setState(newState: unknown) {
    this.state = createChorusState(newState as Partial<ChorusState>);
    this.syncParams();
    this.mix.setMix(this.state.blend.mix.value);
    this.dispatch(ChorusEvent.BLEND, { ...this.state.blend });
    this.dispatchEvent(new Event(MIX_CHANGED));
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [ControlID.CHORUS_RATE, ControlID.CHORUS_DEPTH, ControlID.CHORUS_SPREAD, ControlID.CHORUS_WANDER, ControlID.CHORUS_MIX].map(
      (id) => ({
        id,
        name: ControlID[id].replace(/^CHORUS_/, "").replace(/_/g, " "),
      })
    );
  }

  getFactoryPresets(): PresetEntry[] {
    return [{ name: "INIT", state: createChorusState() }];
  }

  // --- Param setters (state write → node ramp → notify UI) ---

  setRate(value: number) {
    this.state.mod.rate.value = value;
    this.lfo.frequency.setTargetAtTime(rateHz(value), this.audioContext.currentTime, RAMP_TC);
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
  }

  setDepth(value: number) {
    this.state.mod.depth.value = value;
    const now = this.audioContext.currentTime;
    const d = depthSeconds(value);
    for (let i = 0; i < MAX_VOICES; i++) {
      this.depthGains[i].gain.setTargetAtTime(SINE_SIGNS[i] * d, now, RAMP_TC);
    }
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
  }

  setSpread(value: number) {
    this.state.mod.spread.value = value;
    this.applySpread(this.audioContext.currentTime);
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
  }

  setWander(value: number) {
    this.state.mod.wander.value = value;
    const now = this.audioContext.currentTime;
    const w = wanderSeconds(value);
    for (let i = 0; i < MAX_VOICES; i++) {
      this.wanderGains[i].gain.setTargetAtTime(w, now, RAMP_TC);
    }
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
  }

  setVoices(count: number) {
    // Snap to the nearest legal count — the stepper only sends legal ones,
    // but presets are data.
    const n = VOICE_COUNTS.reduce((best, c) => (Math.abs(c - count) < Math.abs(best - count) ? c : best), VOICE_COUNTS[0]);
    this.state.mod.voices.value = n;
    const now = this.audioContext.currentTime;
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voiceGains[i].gain.setTargetAtTime(i < n ? 1 : 0, now, RAMP_TC);
    }
    this.output.gain.setTargetAtTime(1 / Math.sqrt(n), now, RAMP_TC);
    this.applySpread(now);
    this.dispatch(ChorusEvent.MOD, { ...this.state.mod });
  }

  private dispatch(event: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  /** Active voices ALTERNATE hard sides at ±spread (N=2 = the original
   * ∓spread pair). Measured, not guessed: fanning voices evenly across the
   * field parks the inner ones near center, and a center-panned voice feeds
   * L and R identically — correlation RISES with voice count (0.39 → 0.62).
   * Side-assignment keeps each voice's leak at the N=2 level and lets the
   * per-voice wander decorrelate the two sides' content instead. Inactive
   * pans are left alone — they carry no signal. */
  private applySpread(now: number, snap = false) {
    const s = spreadAmount(this.state.mod.spread.value);
    const n = this.state.mod.voices.value;
    for (let i = 0; i < n; i++) {
      const pos = (i % 2 === 0 ? -1 : 1) * s;
      if (snap) this.pans[i].pan.value = pos;
      else this.pans[i].pan.setTargetAtTime(pos, now, RAMP_TC);
    }
  }

  /** Push the whole state to the nodes; snap (no ramp) on init/preset load. */
  private syncParams(snap = false) {
    const now = this.audioContext.currentTime;
    const m = this.state.mod;
    const d = depthSeconds(m.depth.value);
    const w = wanderSeconds(m.wander.value);
    const n = m.voices.value;
    const out = 1 / Math.sqrt(n);
    if (snap) {
      this.lfo.frequency.value = rateHz(m.rate.value);
      for (let i = 0; i < MAX_VOICES; i++) {
        this.depthGains[i].gain.value = SINE_SIGNS[i] * d;
        this.wanderGains[i].gain.value = w;
        this.voiceGains[i].gain.value = i < n ? 1 : 0;
      }
      this.output.gain.value = out;
      this.applySpread(now, true);
      return;
    }
    this.lfo.frequency.setTargetAtTime(rateHz(m.rate.value), now, RAMP_TC);
    for (let i = 0; i < MAX_VOICES; i++) {
      this.depthGains[i].gain.setTargetAtTime(SINE_SIGNS[i] * d, now, RAMP_TC);
      this.wanderGains[i].gain.setTargetAtTime(w, now, RAMP_TC);
      this.voiceGains[i].gain.setTargetAtTime(i < n ? 1 : 0, now, RAMP_TC);
    }
    this.output.gain.setTargetAtTime(out, now, RAMP_TC);
    this.applySpread(now);
  }

  private initControlHandlers() {
    const reg = (id: ControlID, update: (v: number) => void) => {
      this.controlHandlers.set(id, update);
    };
    reg(ControlID.CHORUS_RATE, (v) => this.setRate(v));
    reg(ControlID.CHORUS_DEPTH, (v) => this.setDepth(v));
    reg(ControlID.CHORUS_SPREAD, (v) => this.setSpread(v));
    reg(ControlID.CHORUS_WANDER, (v) => this.setWander(v));
    // Inert on a SEND loop, like the ghosted knob (the gate sits where
    // MIDI-learn and automation converge).
    reg(ControlID.CHORUS_MIX, (v) => { if (this.mix.isInserted) this.setMix(v); });
  }
}
