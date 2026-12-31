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

import { BeatnikNode, VoiceChannels } from "./beatnik-node";
import { BeatnikParamId as P } from "./types/beatnik-params";
import {
  BeatnikState,
  BeatnikStatePartial,
  Field,
  SampleRef,
  createBeatnikState,
  sampleFields,
  settleSamples,
} from "./types/beatnik-state";
import { BeatnikEvent, BeatnikSamplesDetail, VoiceSourceStatus } from "./types/beatnik-event";
import { KIT_SOUNDS, sourcesFor } from "./kit-sounds";
import { BeatnikFactoryPresets } from "./presets";
import { DRUM_VOICES, DrumVoice } from "./types/beatnik-notes";
import { MidiEvent, MidiTarget } from "../../midi/types";
import { noteFrequency } from "../../midi/codec/notes";
import { isNoteOn } from "../../midi/codec/decode";
import { ControlID } from "../../control/types";
import { getSample, putSampleFile, MAX_SAMPLE_BYTES, SampleRecord } from "../../core/sample-store";
import {
  InstrumentPlugin,
  PluginDescriptor,
  Learnable,
  HasPresets,
  HasAuxOutputs,
  AuxOutput,
  LearnableParam,
  PresetEntry,
  CONTROL_MAP_CHANGED,
} from "../../core/types";

// Every continuous knob sits in one table, which drives the whole control
// plane: panel setters, MIDI-learn, automation and syncParams all converge on
// setControl() — the single gate for external writes.
interface ControlSpec {
  control: ControlID;
  param: number;
  event: BeatnikEvent;
  field: (s: BeatnikState) => Field;
  section: (s: BeatnikState) => object;
}

// Receive notes and route toggles are discrete selectors: state + param, but
// no ControlID and no MIDI-learn — knobs learn, selectors don't (house rule).
interface VoiceFieldSpec {
  param: number;
  event: BeatnikEvent;
  field: (s: BeatnikState) => Field;
  section: (s: BeatnikState) => object;
}

// What a control writes while its voice plays a sample: the voice's own sample
// value, or nothing for a control only the synth has.
interface SampleControlSpec {
  voice: DrumVoice;
  spec: ControlSpec | null;
}

/** Where one voice stands between its reference and the sound it plays. */
interface VoiceSource {
  /** Id of the sample the worklet holds for the voice; null = it plays the synth. */
  held: string | null;
  /** How the voice's reference resolved. */
  status: "synth" | "loading" | "ready" | "missing" | "error";
  /** A LOAD that failed: shown until the next source gesture, changes nothing. */
  failure: "error" | "too-big" | null;
  /** Name of the file a LOAD is still bringing in. */
  incoming: string | null;
  // Monotonic tokens: the latest gesture wins, and a decode finishing after
  // its token moved on never lands. A LOAD answers to `gesture`; restoring the
  // voice's reference answers to `restore`, which a LOAD moves only once it
  // succeeds, so a failed one leaves a pending restore to land.
  gesture: number;
  restore: number;
}

const PAD_VELOCITY = 100;

const MAX_SAMPLE_SECONDS = 10;

/**
 * BEATNIK: 9-voice analog-modeled drum synth. One-shot voices — note-ons
 * trigger, note-offs are ignored (tails always ring out; sequels' GATE has no
 * effect by design, like any drum machine).
 */
export class BeatnikController
  extends EventTarget
  implements InstrumentPlugin, MidiTarget, Learnable, HasPresets, HasAuxOutputs
{
  readonly descriptor: PluginDescriptor = {
    id: "beatnik",
    name: "BEATNIK",
    kind: "instrument",
    accent: "var(--beatnik-accent)",
    type: "instrument",
  };

  private node: BeatnikNode | null = null;
  private output: GainNode;
  private audioContext: AudioContext;
  private state: BeatnikState;
  private specs = new Map<ControlID, ControlSpec>();
  private noteSpecs = new Map<DrumVoice, VoiceFieldSpec>();
  private routeSpecs = new Map<DrumVoice, VoiceFieldSpec>();
  private auxGains = new Map<DrumVoice, GainNode>();
  private sampleSpecs = new Map<ControlID, SampleControlSpec>();
  private sources = new Map<DrumVoice, VoiceSource>(
    DRUM_VOICES.map((voice) => [
      voice,
      { held: null, status: "synth", failure: null, incoming: null, gesture: 0, restore: 0 },
    ]),
  );

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.output = new GainNode(audioContext);
    this.state = createBeatnikState();
    this.initControlSpecs();
    this.initNoteSpecs();
    this.initRouteSpecs();
    this.initSampleSpecs();
  }

  init() {
    this.node = new BeatnikNode(this.audioContext);
    this.node.connect(this.output); // main mix = worklet output 0
    // One permanently-connected gain per separate out (worklet outputs 1–9);
    // the shell hangs a mixer channel off it only while the voice is routed.
    DRUM_VOICES.forEach((voice, k) => {
      const gain = new GainNode(this.audioContext);
      this.node!.connect(gain, k + 1, 0);
      this.auxGains.set(voice, gain);
    });
    this.syncParams();
    this.restoreSources();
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
    for (const source of this.sources.values()) {
      source.gesture++;
      source.restore++;
    }
    this.node?.dispose();
    this.node = null;
    this.output.disconnect();
    for (const gain of this.auxGains.values()) gain.disconnect();
    this.auxGains.clear();
  }

  // --- Separate outs (HasAuxOutputs) ---

  /** The DESIRED set: only routed voices. The shell reconciles against it. */
  getAuxOutputs(): AuxOutput[] {
    const out: AuxOutput[] = [];
    for (const voice of DRUM_VOICES) {
      const spec = this.routeSpecs.get(voice)!;
      const gain = this.auxGains.get(voice);
      if (spec.field(this.state).value > 0 && gain) {
        out.push({ id: voice, label: voice.toUpperCase(), node: gain });
      }
    }
    return out;
  }

  /** Shell confirmation — a cap refusal reverts the toggle here. */
  setAuxActive(id: string, active: boolean): void {
    const voice = id as DrumVoice;
    const spec = this.routeSpecs.get(voice);
    if (!spec) return;
    const want = active ? 1 : 0;
    if (spec.field(this.state).value === want) return;
    spec.field(this.state).value = want;
    this.sendParam(spec.param, want);
    this.dispatch(spec.event, { ...spec.section(this.state) });
  }

  /** Panel toggle. The param only moves audio once the shell has a strip. */
  setVoiceRouting(voice: DrumVoice, on: boolean): void {
    const spec = this.routeSpecs.get(voice);
    if (!spec) return;
    const want = on ? 1 : 0;
    if (spec.field(this.state).value === want) return;
    spec.field(this.state).value = want;
    this.sendParam(spec.param, want);
    this.dispatch(spec.event, { ...spec.section(this.state) });
    // The shell reconciles mixer channels synchronously off this event.
    this.dispatch("aux-outputs-changed", { outputs: this.getAuxOutputs() });
  }

  receive(event: MidiEvent): void {
    if (this.audioContext.state === "suspended") {
      this.audioContext.resume();
    }
    // One-shot drums: note-offs carry no meaning, so they never enter the ring.
    if (!isNoteOn(event)) return;
    const voices = this.voicesForNote(event.data1);
    if (voices.length === 0) return; // unmapped notes are silent by design
    this.node?.noteOn(event.data1, noteFrequency(event.data1), event.data2, event.frame ?? 0);
    for (const voice of voices) {
      this.dispatch(BeatnikEvent.TRIGGER, { voice, midiValue: event.data1, velocity: event.data2 });
    }
  }

  /** Pad audition path (panel pointerdown) — plays now (frame 0). */
  trigger(note: number, velocity = PAD_VELOCITY): void {
    if (this.audioContext.state === "suspended") {
      this.audioContext.resume();
    }
    const voices = this.voicesForNote(note);
    if (voices.length === 0) return;
    this.node?.noteOn(note, noteFrequency(note), velocity, 0);
    for (const voice of voices) {
      this.dispatch(BeatnikEvent.TRIGGER, { voice, midiValue: note, velocity });
    }
  }

  /** Pad path by voice — plays the voice's CURRENT receive note. */
  triggerVoice(voice: DrumVoice, velocity = PAD_VELOCITY): void {
    this.trigger(this.noteFor(voice), velocity);
  }

  /** The voice's current receive note (feeds the panel steppers). */
  noteFor(voice: DrumVoice): number {
    const spec = this.noteSpecs.get(voice);
    return spec ? spec.field(this.state).value : 0;
  }

  /** Discrete selector path: no ControlID, no MIDI-learn. */
  setVoiceNote(voice: DrumVoice, note: number): void {
    const spec = this.noteSpecs.get(voice);
    if (!spec) return;
    const clamped = Math.max(0, Math.min(127, Math.round(note)));
    spec.field(this.state).value = clamped;
    this.sendParam(spec.param, clamped);
    this.dispatch(spec.event, { ...spec.section(this.state) });
  }

  /** Which voices answer this note — several may (layering is a feature). */
  private voicesForNote(note: number): DrumVoice[] {
    const out: DrumVoice[] = [];
    for (const [voice, spec] of this.noteSpecs) {
      const base = spec.field(this.state).value;
      if (voice === "tom") {
        if (note === base - 2 || note === base || note === base + 2) out.push(voice);
      } else if (note === base) {
        out.push(voice);
      }
    }
    return out;
  }

  // --- Voice sources: the synth, or a sample ---

  /** What the voice's SOURCE stepper walks after SYNTH. */
  sourcesFor(voice: DrumVoice): SampleRef[] {
    return sourcesFor(voice, this.state.samples.pool);
  }

  /** SYNTH, then every source, wrapping both ways. */
  stepVoiceSource(voice: DrumVoice, delta: number): void {
    const sources = [null, ...this.sourcesFor(voice)];
    const id = this.state.samples.voices[voice]?.id;
    const at = id === undefined ? 0 : Math.max(0, sources.findIndex((ref) => ref?.id === id));
    this.setVoiceSource(voice, sources[(at + delta + sources.length) % sources.length]);
  }

  setVoiceSource(voice: DrumVoice, ref: SampleRef | null): void {
    this.assignSource(voice, ref);
    this.restoreSource(voice);
    this.dispatchSamples();
  }

  /** The panel's LOAD and drop: store, decode, then play it on this voice.
   * Until all of that has worked the voice keeps the source it had. */
  async loadVoiceSample(voice: DrumVoice, file: File): Promise<void> {
    const source = this.sources.get(voice)!;
    const token = ++source.gesture;
    source.incoming = null;
    source.failure = file.size > MAX_SAMPLE_BYTES ? "too-big" : null;
    if (!source.failure) source.incoming = file.name;
    this.dispatchSamples();
    if (source.failure) return;
    try {
      const record = await putSampleFile(file);
      if (token !== source.gesture) return;
      const channels = await this.decode(record);
      if (token !== source.gesture) return;
      this.assignSource(voice, this.knownRef(record.id) ?? { id: record.id, name: file.name });
      this.holdSample(voice, record.id, channels);
    } catch (err) {
      console.warn("beatnik: sample load failed", err);
      if (token !== source.gesture) return;
      source.incoming = null;
      source.failure = "error";
    }
    this.dispatchSamples();
  }

  /** Everything the panel shows about sources (the SAMPLES event's detail). */
  getSamples(): BeatnikSamplesDetail {
    const status = {} as Record<DrumVoice, VoiceSourceStatus>;
    const sampled = {} as Record<DrumVoice, boolean>;
    const incoming: BeatnikSamplesDetail["incoming"] = {};
    for (const [voice, source] of this.sources) {
      status[voice] = source.failure ?? (source.incoming !== null ? "loading" : source.status);
      sampled[voice] = source.held !== null;
      if (source.incoming !== null) incoming[voice] = source.incoming;
    }
    return { ...settleSamples(this.state.samples), status, sampled, incoming };
  }

  /** A sample already on this device keeps the name it is known by. */
  private knownRef(id: string): SampleRef | null {
    const known = KIT_SOUNDS.find((k) => k.id === id) ?? this.state.samples.pool.find((ref) => ref.id === id);
    return known ? { id: known.id, name: known.name } : null;
  }

  /** Write the voice's reference, ending whatever was still loading for it. */
  private assignSource(voice: DrumVoice, ref: SampleRef | null) {
    const { pool, voices } = this.state.samples;
    this.state.samples = settleSamples({ pool, voices: { ...voices, [voice]: ref ?? undefined } });
    this.settleSource(voice);
  }

  private settleSource(voice: DrumVoice) {
    const source = this.sources.get(voice)!;
    source.gesture++;
    source.restore++;
    source.incoming = null;
    source.failure = null;
  }

  /** Make every voice play what the state says (init, preset, session). */
  private restoreSources() {
    for (const voice of DRUM_VOICES) {
      this.settleSource(voice);
      this.restoreSource(voice);
    }
  }

  /** Bring the voice's referenced sample into the worklet. Until it lands the
   * voice plays what it held. Without the bytes it plays its synth and keeps
   * the reference: a later preset import can heal it. */
  private restoreSource(voice: DrumVoice) {
    const source = this.sources.get(voice)!;
    const ref = this.state.samples.voices[voice];
    if (!ref) {
      this.releaseSample(voice, "synth");
    } else if (source.held === ref.id) {
      source.status = "ready";
    } else {
      source.status = "loading";
      if (this.node) void this.fetchSample(voice, ref.id);
    }
  }

  private async fetchSample(voice: DrumVoice, id: string): Promise<void> {
    const source = this.sources.get(voice)!;
    const token = source.restore;
    try {
      const record = await getSample(id);
      if (token !== source.restore) return;
      if (!record) {
        this.releaseSample(voice, "missing");
      } else {
        const channels = await this.decode(record);
        if (token !== source.restore) return;
        this.holdSample(voice, id, channels);
      }
    } catch (err) {
      console.warn("beatnik: sample restore failed", err);
      if (token !== source.restore) return;
      this.releaseSample(voice, "error");
    }
    this.dispatchSamples();
  }

  private holdSample(voice: DrumVoice, id: string, channels: VoiceChannels) {
    const source = this.sources.get(voice)!;
    this.node?.setSample(voice, channels); // empties `channels`
    const flipped = source.held === null;
    source.held = id;
    source.status = "ready";
    if (flipped) this.dispatch(CONTROL_MAP_CHANGED, { voice });
  }

  private releaseSample(voice: DrumVoice, status: "synth" | "missing" | "error") {
    const source = this.sources.get(voice)!;
    const flipped = source.held !== null;
    if (flipped) this.node?.clearSample(voice);
    source.held = null;
    source.status = status;
    // TUN/TON, DEC and LVL now write the other set of values (specFor).
    if (flipped) this.dispatch(CONTROL_MAP_CHANGED, { voice });
  }

  private async decode(record: SampleRecord): Promise<VoiceChannels> {
    // decodeAudioData detaches the buffer it is given: hand it a copy, so the
    // record stays intact. Decoding also resamples to the context rate.
    const decoded = await this.audioContext.decodeAudioData(record.bytes.slice(0));
    const frames = Math.min(decoded.length, Math.round(MAX_SAMPLE_SECONDS * decoded.sampleRate));
    // Fresh copies, one per side even for mono: the node transfers them.
    const side = (c: number) => new Float32Array(decoded.getChannelData(c).subarray(0, frames));
    return { left: side(0), right: side(decoded.numberOfChannels > 1 ? 1 : 0) };
  }

  private dispatchSamples() {
    this.dispatch(BeatnikEvent.SAMPLES, this.getSamples());
  }

  /** The control's target: while its voice plays a sample, the sample's value,
   * or nothing when only the synth has that control. */
  private specFor(control: ControlID): ControlSpec | null {
    const sample = this.sampleSpecs.get(control);
    if (sample && this.sources.get(sample.voice)!.held !== null) return sample.spec;
    return this.specs.get(control) ?? null;
  }

  /** The one setter: panel knobs, MIDI-learn and automation all land here. */
  setControl(control: ControlID, value: number) {
    const spec = this.specFor(control);
    if (!spec) return;
    spec.field(this.state).value = value;
    this.sendParam(spec.param, value);
    this.dispatch(spec.event, { ...spec.section(this.state) });
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.setControl(controlId, value);
  }

  getState(): BeatnikState {
    return { ...this.state, samples: settleSamples(this.state.samples) };
  }

  /** A state without a pool leaves the files loaded on this device in place;
   * the voices are always the state's own. */
  setState(newState: unknown) {
    const partial = newState as BeatnikStatePartial;
    this.state = createBeatnikState({
      ...partial,
      samples: { pool: this.state.samples.pool, ...partial.samples },
    });
    this.syncParams();
    this.restoreSources();
    this.notifyStateChange();
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [...this.specs.keys()].map((id) => ({
      id,
      name: ControlID[id].replace(/^DRM_/, "").replace(/_/g, " "),
    }));
  }

  /** The kits, without their (empty) pools: stepping through them keeps the
   * files loaded on this device. */
  getFactoryPresets(): PresetEntry[] {
    return BeatnikFactoryPresets.map(({ name, state }) => {
      const kit = state as BeatnikState;
      return { name, state: { ...kit, samples: { voices: kit.samples.voices } } };
    });
  }

  private sendParam(id: number, value: number) {
    this.node?.setParam(id, value);
  }

  private dispatch(event: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(event, { detail }));
  }

  private notifyStateChange() {
    const s = this.state;
    this.dispatch(BeatnikEvent.KICK, { ...s.kick });
    this.dispatch(BeatnikEvent.SNARE, { ...s.snare });
    this.dispatch(BeatnikEvent.CLAP, { ...s.clap });
    this.dispatch(BeatnikEvent.HATS, { ...s.hats });
    this.dispatch(BeatnikEvent.TOM, { ...s.tom });
    this.dispatch(BeatnikEvent.RIM, { ...s.rim });
    this.dispatch(BeatnikEvent.RIDE, { ...s.ride });
    this.dispatch(BeatnikEvent.CRASH, { ...s.crash });
    this.dispatch(BeatnikEvent.OUT, { ...s.out });
    this.dispatchSamples();
  }

  private syncParams() {
    if (!this.node) return;
    for (const spec of this.specs.values()) {
      this.sendParam(spec.param, spec.field(this.state).value);
    }
    for (const { spec } of this.sampleSpecs.values()) {
      if (spec) this.sendParam(spec.param, spec.field(this.state).value);
    }
    for (const spec of this.noteSpecs.values()) {
      this.sendParam(spec.param, spec.field(this.state).value);
    }
    for (const spec of this.routeSpecs.values()) {
      this.sendParam(spec.param, spec.field(this.state).value);
    }
  }

  private initRouteSpecs() {
    const E = BeatnikEvent;
    const r = (
      voice: DrumVoice,
      param: number,
      event: BeatnikEvent,
      field: (s: BeatnikState) => Field,
      section: (s: BeatnikState) => object
    ) => this.routeSpecs.set(voice, { param, event, field, section });
    r("kick", P.KICK_ROUTE, E.KICK, (s) => s.kick.route, (s) => s.kick);
    r("snare", P.SNARE_ROUTE, E.SNARE, (s) => s.snare.route, (s) => s.snare);
    r("clap", P.CLAP_ROUTE, E.CLAP, (s) => s.clap.route, (s) => s.clap);
    r("ch", P.CH_ROUTE, E.HATS, (s) => s.hats.chRoute, (s) => s.hats);
    r("oh", P.OH_ROUTE, E.HATS, (s) => s.hats.ohRoute, (s) => s.hats);
    r("tom", P.TOM_ROUTE, E.TOM, (s) => s.tom.route, (s) => s.tom);
    r("rim", P.RIM_ROUTE, E.RIM, (s) => s.rim.route, (s) => s.rim);
    r("ride", P.RIDE_ROUTE, E.RIDE, (s) => s.ride.route, (s) => s.ride);
    r("crash", P.CRASH_ROUTE, E.CRASH, (s) => s.crash.route, (s) => s.crash);
  }

  private initNoteSpecs() {
    const E = BeatnikEvent;
    const n = (
      voice: DrumVoice,
      param: number,
      event: BeatnikEvent,
      field: (s: BeatnikState) => Field,
      section: (s: BeatnikState) => object
    ) => this.noteSpecs.set(voice, { param, event, field, section });
    n("kick", P.KICK_NOTE, E.KICK, (s) => s.kick.note, (s) => s.kick);
    n("snare", P.SNARE_NOTE, E.SNARE, (s) => s.snare.note, (s) => s.snare);
    n("clap", P.CLAP_NOTE, E.CLAP, (s) => s.clap.note, (s) => s.clap);
    n("ch", P.CH_NOTE, E.HATS, (s) => s.hats.chNote, (s) => s.hats);
    n("oh", P.OH_NOTE, E.HATS, (s) => s.hats.ohNote, (s) => s.hats);
    n("tom", P.TOM_NOTE, E.TOM, (s) => s.tom.note, (s) => s.tom);
    n("rim", P.RIM_NOTE, E.RIM, (s) => s.rim.note, (s) => s.rim);
    n("ride", P.RIDE_NOTE, E.RIDE, (s) => s.ride.note, (s) => s.ride);
    n("crash", P.CRASH_NOTE, E.CRASH, (s) => s.crash.note, (s) => s.crash);
  }

  private initSampleSpecs() {
    const C = ControlID;
    const s = (voice: DrumVoice, tune: ControlID, decay: ControlID, level: ControlID) => {
      const k = DRUM_VOICES.indexOf(voice);
      const reg = (control: ControlID, base: number, field: ControlSpec["field"]) => {
        const { event, section } = this.specs.get(control)!;
        this.sampleSpecs.set(control, { voice, spec: { control, param: base + k, event, field, section } });
      };
      reg(tune, P.KICK_SMP_TUNE, (state) => sampleFields(state, voice).tune);
      reg(decay, P.KICK_SMP_DECAY, (state) => sampleFields(state, voice).decay);
      reg(level, P.KICK_SMP_LEVEL, (state) => sampleFields(state, voice).level);
    };
    s("kick", C.DRM_KICK_TUNE, C.DRM_KICK_DECAY, C.DRM_KICK_LEVEL);
    s("snare", C.DRM_SNARE_TUNE, C.DRM_SNARE_DECAY, C.DRM_SNARE_LEVEL);
    s("clap", C.DRM_CLAP_TONE, C.DRM_CLAP_DECAY, C.DRM_CLAP_LEVEL);
    s("ch", C.DRM_CH_TONE, C.DRM_CH_DECAY, C.DRM_CH_LEVEL);
    s("oh", C.DRM_OH_TONE, C.DRM_OH_DECAY, C.DRM_OH_LEVEL);
    s("tom", C.DRM_TOM_TUNE, C.DRM_TOM_DECAY, C.DRM_TOM_LEVEL);
    s("rim", C.DRM_RIM_TUNE, C.DRM_RIM_DECAY, C.DRM_RIM_LEVEL);
    s("ride", C.DRM_RIDE_TONE, C.DRM_RIDE_DECAY, C.DRM_RIDE_LEVEL);
    s("crash", C.DRM_CRASH_TONE, C.DRM_CRASH_DECAY, C.DRM_CRASH_LEVEL);
    this.sampleSpecs.set(C.DRM_KICK_PUNCH, { voice: "kick", spec: null });
    this.sampleSpecs.set(C.DRM_KICK_DRIVE, { voice: "kick", spec: null });
    this.sampleSpecs.set(C.DRM_SNARE_SNAP, { voice: "snare", spec: null });
  }

  private initControlSpecs() {
    const reg = (
      control: ControlID,
      param: number,
      event: BeatnikEvent,
      field: (s: BeatnikState) => Field,
      section: (s: BeatnikState) => object
    ) => this.specs.set(control, { control, param, event, field, section });

    const C = ControlID;
    const E = BeatnikEvent;
    reg(C.DRM_KICK_TUNE, P.KICK_TUNE, E.KICK, (s) => s.kick.tune, (s) => s.kick);
    reg(C.DRM_KICK_PUNCH, P.KICK_PUNCH, E.KICK, (s) => s.kick.punch, (s) => s.kick);
    reg(C.DRM_KICK_DECAY, P.KICK_DECAY, E.KICK, (s) => s.kick.decay, (s) => s.kick);
    reg(C.DRM_KICK_LEVEL, P.KICK_LEVEL, E.KICK, (s) => s.kick.level, (s) => s.kick);
    reg(C.DRM_KICK_DRIVE, P.KICK_DRIVE, E.KICK, (s) => s.kick.drive, (s) => s.kick);
    reg(C.DRM_SNARE_TUNE, P.SNARE_TUNE, E.SNARE, (s) => s.snare.tune, (s) => s.snare);
    reg(C.DRM_SNARE_SNAP, P.SNARE_SNAP, E.SNARE, (s) => s.snare.snap, (s) => s.snare);
    reg(C.DRM_SNARE_DECAY, P.SNARE_DECAY, E.SNARE, (s) => s.snare.decay, (s) => s.snare);
    reg(C.DRM_SNARE_LEVEL, P.SNARE_LEVEL, E.SNARE, (s) => s.snare.level, (s) => s.snare);
    reg(C.DRM_CLAP_TONE, P.CLAP_TONE, E.CLAP, (s) => s.clap.tone, (s) => s.clap);
    reg(C.DRM_CLAP_DECAY, P.CLAP_DECAY, E.CLAP, (s) => s.clap.decay, (s) => s.clap);
    reg(C.DRM_CLAP_LEVEL, P.CLAP_LEVEL, E.CLAP, (s) => s.clap.level, (s) => s.clap);
    reg(C.DRM_CH_TONE, P.CH_TONE, E.HATS, (s) => s.hats.tone, (s) => s.hats);
    reg(C.DRM_OH_TONE, P.OH_TONE, E.HATS, (s) => s.hats.ohTone, (s) => s.hats);
    reg(C.DRM_CH_DECAY, P.CH_DECAY, E.HATS, (s) => s.hats.chDecay, (s) => s.hats);
    reg(C.DRM_CH_LEVEL, P.CH_LEVEL, E.HATS, (s) => s.hats.chLevel, (s) => s.hats);
    reg(C.DRM_OH_DECAY, P.OH_DECAY, E.HATS, (s) => s.hats.ohDecay, (s) => s.hats);
    reg(C.DRM_OH_LEVEL, P.OH_LEVEL, E.HATS, (s) => s.hats.ohLevel, (s) => s.hats);
    reg(C.DRM_TOM_TUNE, P.TOM_TUNE, E.TOM, (s) => s.tom.tune, (s) => s.tom);
    reg(C.DRM_TOM_DECAY, P.TOM_DECAY, E.TOM, (s) => s.tom.decay, (s) => s.tom);
    reg(C.DRM_TOM_LEVEL, P.TOM_LEVEL, E.TOM, (s) => s.tom.level, (s) => s.tom);
    reg(C.DRM_ACCENT, P.ACCENT, E.OUT, (s) => s.out.accent, (s) => s.out);
    reg(C.DRM_RIM_TUNE, P.RIM_TUNE, E.RIM, (s) => s.rim.tune, (s) => s.rim);
    reg(C.DRM_RIM_DECAY, P.RIM_DECAY, E.RIM, (s) => s.rim.decay, (s) => s.rim);
    reg(C.DRM_RIM_LEVEL, P.RIM_LEVEL, E.RIM, (s) => s.rim.level, (s) => s.rim);
    reg(C.DRM_RIDE_TONE, P.RIDE_TONE, E.RIDE, (s) => s.ride.tone, (s) => s.ride);
    reg(C.DRM_RIDE_DECAY, P.RIDE_DECAY, E.RIDE, (s) => s.ride.decay, (s) => s.ride);
    reg(C.DRM_RIDE_LEVEL, P.RIDE_LEVEL, E.RIDE, (s) => s.ride.level, (s) => s.ride);
    reg(C.DRM_CRASH_TONE, P.CRASH_TONE, E.CRASH, (s) => s.crash.tone, (s) => s.crash);
    reg(C.DRM_CRASH_DECAY, P.CRASH_DECAY, E.CRASH, (s) => s.crash.decay, (s) => s.crash);
    reg(C.DRM_CRASH_LEVEL, P.CRASH_LEVEL, E.CRASH, (s) => s.crash.level, (s) => s.crash);
  }
}
