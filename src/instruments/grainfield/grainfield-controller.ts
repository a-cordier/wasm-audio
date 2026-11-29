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

import { GrainfieldNode } from "./grainfield-node";
import { GrainfieldParamId } from "./types/grainfield-params";
import { GrainfieldState, createGrainfieldState } from "./types/grainfield-state";
import { GrainfieldEvent, SampleStatus } from "./types/grainfield-event";
import { MidiEvent, MidiTarget } from "../../midi/types";
import { isNoteOn, isNoteOff } from "../../midi/codec/decode";
import { ControlID } from "../../control/types";
import { getSample, putSampleFile, MAX_SAMPLE_BYTES, SampleRecord } from "../../core/sample-store";
import { FACTORY_SAMPLE_ID } from "../../core/factory-samples";
import {
  InstrumentPlugin,
  PluginDescriptor,
  Learnable,
  HasPresets,
  LearnableParam,
  PresetEntry,
} from "../../core/types";

type ControlHandler = (value: number) => void;

const PEAK_BINS = 1024;
const MAX_DECODE_SECONDS = 60;

export interface WaveformPeaks {
  min: Float32Array;
  max: Float32Array;
}

/**
 * Granular sampler controller. State persists only a sample REFERENCE
 * ({id, name}); the bytes live in core/sample-store (IndexedDB) and the
 * decoded PCM is transferred to the worklet on every load. Peaks for the
 * waveform are derived at decode time and never persisted.
 */
export class GrainfieldController extends EventTarget implements InstrumentPlugin, MidiTarget, Learnable, HasPresets {
  readonly descriptor: PluginDescriptor = {
    id: "grainfield",
    name: "GRAINFIELD",
    kind: "instrument",
    accent: "var(--grainfield-accent)",
    type: "instrument",
  };

  private node: GrainfieldNode | null = null;
  private output: GainNode;
  private audioContext: AudioContext;
  private state: GrainfieldState;
  private controlHandlers = new Map<ControlID, ControlHandler>();

  // Decode-time artefacts, main thread only (never persisted).
  sampleStatus: SampleStatus = "empty";
  peaks: WaveformPeaks | null = null;
  sampleDuration = 0;
  private loadedSampleId: string | null = null;
  // Monotonic token: an older decode finishing after a newer pick must not
  // clobber the newer sample.
  private loadToken = 0;

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.output = new GainNode(audioContext);
    this.state = createGrainfieldState();
    this.initControlHandlers();
  }

  init() {
    this.node = new GrainfieldNode(this.audioContext);
    this.node.connect(this.output);
    this.syncParams();
    if (this.state.sample.id) void this.restoreSample(this.state.sample.id);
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

  loadState(state: unknown): void {
    if (state) this.setState(state);
  }

  dispose(): void {
    this.node?.dispose();
    this.node = null;
    this.output.disconnect();
  }

  receive(event: MidiEvent): void {
    if (this.audioContext.state === "suspended") {
      this.audioContext.resume();
    }
    if (isNoteOn(event)) {
      this.node?.noteOn(event.data1, 0, event.data2, event.frame ?? 0);
      this.dispatch(GrainfieldEvent.NOTE_ON, { midiValue: event.data1 });
    } else if (isNoteOff(event)) {
      this.node?.noteOff(event.data1, event.frame ?? 0);
      this.dispatch(GrainfieldEvent.NOTE_OFF, { midiValue: event.data1 });
    }
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.controlHandlers.get(controlId)?.(value);
  }

  getState() {
    return createGrainfieldState(this.state);
  }

  setState(newState: unknown) {
    this.state = createGrainfieldState(newState as Partial<GrainfieldState>);
    this.syncParams();
    this.notifyStateChange();
    const id = this.state.sample.id;
    if (id !== this.loadedSampleId) {
      if (id) void this.restoreSample(id);
      else this.clearLoadedSample();
    }
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [
      ControlID.GF_POSITION,
      ControlID.GF_SIZE,
      ControlID.GF_DENSITY,
      ControlID.GF_JITTER,
      ControlID.GF_PITCH,
      ControlID.GF_SPREAD,
      ControlID.GF_REVERSE,
      ControlID.GF_SCAN,
      ControlID.GF_ATTACK,
      ControlID.GF_DECAY,
      ControlID.GF_SUSTAIN,
      ControlID.GF_RELEASE,
      ControlID.GF_LEVEL,
    ].map((id) => ({
      id,
      name: ControlID[id].replace(/^GF_/, "").replace(/_/g, " "),
    }));
  }

  getFactoryPresets(): PresetEntry[] {
    // Each preset references a factory-bank sample by its content hash:
    // the store heals a miss from public/samples (fetch + hash-verify), so
    // these sound right on first launch with nothing in IndexedDB yet.
    const p = (
      name: string,
      sample: string,
      grain: Partial<Record<"size" | "density" | "jitter" | "reverse", number>>,
      field: Partial<Record<"position" | "scan" | "spread" | "pitch", number>>,
      amp: Partial<Record<"attack" | "decay" | "sustain" | "release" | "level", number>> = {},
    ): PresetEntry => {
      const state = createGrainfieldState({ sample: { id: FACTORY_SAMPLE_ID[sample], name: sample } });
      for (const [k, v] of Object.entries(grain)) state.grain[k as keyof typeof state.grain].value = v;
      for (const [k, v] of Object.entries(field)) state.field[k as keyof typeof state.field].value = v;
      for (const [k, v] of Object.entries(amp)) state.amp[k as keyof typeof state.amp].value = v;
      return { name, state };
    };
    return [
      { name: "INIT", state: createGrainfieldState() },
      p("FOG BED", "fog", { size: 95, density: 100, jitter: 45, reverse: 20 }, { position: 25, scan: 72, spread: 85 }, { attack: 60, release: 85 }),
      p("RUST DUST", "rust", { size: 25, density: 55, jitter: 85, reverse: 45 }, { position: 5, spread: 95 }, { attack: 5, release: 50 }),
      p("MURK PAD", "murk", { size: 110, density: 90, jitter: 25 }, { position: 30, scan: 68, spread: 60 }, { attack: 70, release: 95 }),
      p("THUD KEYS", "thud", { size: 105, density: 110, jitter: 5 }, { position: 0, spread: 10 }, { attack: 0, release: 30 }),
      p("SURFACE", "grit", { size: 60, density: 105, jitter: 70, reverse: 30 }, { position: 15, scan: 70, spread: 75 }, { attack: 40, release: 70 }),
      p("GLASS", "chime", { size: 45, density: 85, jitter: 60, reverse: 35 }, { position: 8, scan: 66, spread: 100 }, { attack: 20, release: 75 }),
    ];
  }

  // --- Sample path ---

  /** The panel's LOAD gesture: store (content-hashed) → decode → worklet. */
  async loadSampleFile(file: File): Promise<void> {
    if (file.size > MAX_SAMPLE_BYTES) {
      this.setSampleStatus("too-big");
      return;
    }
    const token = ++this.loadToken;
    this.setSampleStatus("loading");
    try {
      const record = await putSampleFile(file);
      if (token !== this.loadToken) return;
      await this.applySampleRecord(record, token);
    } catch (err) {
      console.warn("grainfield: sample load failed", err);
      if (token === this.loadToken) this.setSampleStatus("error");
    }
  }

  /** Reload the referenced sample from the store (init / preset open). */
  private async restoreSample(id: string): Promise<void> {
    const token = ++this.loadToken;
    this.setSampleStatus("loading");
    try {
      const record = await getSample(id);
      if (token !== this.loadToken) return;
      if (!record) {
        // Keep the reference: a later preset IMPORT can heal it.
        this.setSampleStatus("missing");
        return;
      }
      await this.applySampleRecord(record, token);
    } catch (err) {
      console.warn("grainfield: sample restore failed", err);
      if (token === this.loadToken) this.setSampleStatus("error");
    }
  }

  private async applySampleRecord(record: SampleRecord, token: number): Promise<void> {
    // decodeAudioData detaches the buffer it is given — hand it a copy so
    // the record stays intact. Decoding also resamples to the context rate.
    const decoded = await this.audioContext.decodeAudioData(record.bytes.slice(0));
    if (token !== this.loadToken) return;

    const frames = Math.min(decoded.length, Math.round(MAX_DECODE_SECONDS * decoded.sampleRate));
    const channels: Float32Array[] = [];
    for (let c = 0; c < Math.min(2, decoded.numberOfChannels); c++) {
      // Fresh copies: the node TRANSFERS these to the audio thread, and an
      // AudioBuffer's own storage must not be detached.
      channels.push(new Float32Array(decoded.getChannelData(c).subarray(0, frames)));
    }

    this.peaks = computePeaks(channels, PEAK_BINS);
    this.sampleDuration = frames / decoded.sampleRate;
    this.state.sample = { id: record.id, name: record.name };
    this.loadedSampleId = record.id;
    this.node?.setSample(channels); // detaches `channels`
    this.setSampleStatus("ready");
  }

  private clearLoadedSample() {
    this.loadToken++;
    this.loadedSampleId = null;
    this.peaks = null;
    this.sampleDuration = 0;
    this.node?.clearSample();
    this.setSampleStatus("empty");
  }

  private setSampleStatus(status: SampleStatus) {
    this.sampleStatus = status;
    this.dispatch(GrainfieldEvent.SAMPLE, {
      status,
      name: this.state.sample.name,
      peaks: this.peaks,
      duration: this.sampleDuration,
    });
  }

  // --- Param setters (state write → node → notify UI) ---

  setPosition(value: number) {
    this.state.field.position.value = value;
    this.sendParam(GrainfieldParamId.POSITION, value);
    this.dispatch(GrainfieldEvent.FIELD, { ...this.state.field });
  }

  setScan(value: number) {
    this.state.field.scan.value = value;
    this.sendParam(GrainfieldParamId.SCAN, value);
    this.dispatch(GrainfieldEvent.FIELD, { ...this.state.field });
  }

  setSpread(value: number) {
    this.state.field.spread.value = value;
    this.sendParam(GrainfieldParamId.SPREAD, value);
    this.dispatch(GrainfieldEvent.FIELD, { ...this.state.field });
  }

  setPitch(value: number) {
    this.state.field.pitch.value = value;
    this.sendParam(GrainfieldParamId.PITCH, value);
    this.dispatch(GrainfieldEvent.FIELD, { ...this.state.field });
  }

  setSize(value: number) {
    this.state.grain.size.value = value;
    this.sendParam(GrainfieldParamId.SIZE, value);
    this.dispatch(GrainfieldEvent.GRAIN, { ...this.state.grain });
  }

  setDensity(value: number) {
    this.state.grain.density.value = value;
    this.sendParam(GrainfieldParamId.DENSITY, value);
    this.dispatch(GrainfieldEvent.GRAIN, { ...this.state.grain });
  }

  setJitter(value: number) {
    this.state.grain.jitter.value = value;
    this.sendParam(GrainfieldParamId.JITTER, value);
    this.dispatch(GrainfieldEvent.GRAIN, { ...this.state.grain });
  }

  setReverse(value: number) {
    this.state.grain.reverse.value = value;
    this.sendParam(GrainfieldParamId.REVERSE, value);
    this.dispatch(GrainfieldEvent.GRAIN, { ...this.state.grain });
  }

  setAttack(value: number) {
    this.state.amp.attack.value = value;
    this.sendParam(GrainfieldParamId.ATTACK, value);
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  setDecay(value: number) {
    this.state.amp.decay.value = value;
    this.sendParam(GrainfieldParamId.DECAY, value);
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  setSustain(value: number) {
    this.state.amp.sustain.value = value;
    this.sendParam(GrainfieldParamId.SUSTAIN, value);
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  setRelease(value: number) {
    this.state.amp.release.value = value;
    this.sendParam(GrainfieldParamId.RELEASE, value);
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  setLevel(value: number) {
    this.state.amp.level.value = value;
    this.sendParam(GrainfieldParamId.LEVEL, value);
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  private sendParam(id: number, value: number) {
    this.node?.setParam(id, value);
  }

  private dispatch(event: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  private notifyStateChange() {
    this.dispatch(GrainfieldEvent.GRAIN, { ...this.state.grain });
    this.dispatch(GrainfieldEvent.FIELD, { ...this.state.field });
    this.dispatch(GrainfieldEvent.AMP, { ...this.state.amp });
  }

  private syncParams() {
    if (!this.node) return;
    const s = this.state;
    this.sendParam(GrainfieldParamId.POSITION, s.field.position.value);
    this.sendParam(GrainfieldParamId.SIZE, s.grain.size.value);
    this.sendParam(GrainfieldParamId.DENSITY, s.grain.density.value);
    this.sendParam(GrainfieldParamId.JITTER, s.grain.jitter.value);
    this.sendParam(GrainfieldParamId.PITCH, s.field.pitch.value);
    this.sendParam(GrainfieldParamId.SPREAD, s.field.spread.value);
    this.sendParam(GrainfieldParamId.REVERSE, s.grain.reverse.value);
    this.sendParam(GrainfieldParamId.SCAN, s.field.scan.value);
    this.sendParam(GrainfieldParamId.ATTACK, s.amp.attack.value);
    this.sendParam(GrainfieldParamId.DECAY, s.amp.decay.value);
    this.sendParam(GrainfieldParamId.SUSTAIN, s.amp.sustain.value);
    this.sendParam(GrainfieldParamId.RELEASE, s.amp.release.value);
    this.sendParam(GrainfieldParamId.LEVEL, s.amp.level.value);
  }

  private initControlHandlers() {
    this.controlHandlers.set(ControlID.GF_POSITION, (v) => this.setPosition(v));
    this.controlHandlers.set(ControlID.GF_SIZE, (v) => this.setSize(v));
    this.controlHandlers.set(ControlID.GF_DENSITY, (v) => this.setDensity(v));
    this.controlHandlers.set(ControlID.GF_JITTER, (v) => this.setJitter(v));
    this.controlHandlers.set(ControlID.GF_PITCH, (v) => this.setPitch(v));
    this.controlHandlers.set(ControlID.GF_SPREAD, (v) => this.setSpread(v));
    this.controlHandlers.set(ControlID.GF_REVERSE, (v) => this.setReverse(v));
    this.controlHandlers.set(ControlID.GF_SCAN, (v) => this.setScan(v));
    this.controlHandlers.set(ControlID.GF_ATTACK, (v) => this.setAttack(v));
    this.controlHandlers.set(ControlID.GF_DECAY, (v) => this.setDecay(v));
    this.controlHandlers.set(ControlID.GF_SUSTAIN, (v) => this.setSustain(v));
    this.controlHandlers.set(ControlID.GF_RELEASE, (v) => this.setRelease(v));
    this.controlHandlers.set(ControlID.GF_LEVEL, (v) => this.setLevel(v));
  }
}

function computePeaks(channels: Float32Array[], bins: number): WaveformPeaks {
  const min = new Float32Array(bins);
  const max = new Float32Array(bins);
  const data = channels[0];
  if (!data || data.length === 0) return { min, max };
  const perBin = data.length / bins;
  for (let b = 0; b < bins; b++) {
    const start = Math.floor(b * perBin);
    const end = Math.min(data.length, Math.max(start + 1, Math.floor((b + 1) * perBin)));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = start; i < end; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    // Fold the second channel in so the drawing reflects the mix.
    const data2 = channels[1];
    if (data2) {
      for (let i = start; i < end; i++) {
        const v = data2[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    min[b] = lo === Infinity ? 0 : lo;
    max[b] = hi === -Infinity ? 0 : hi;
  }
  return { min, max };
}
