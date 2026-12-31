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

import { BeatnikNode } from "./beatnik-node";
import { BeatnikParamId as P } from "./types/beatnik-params";
import { BeatnikState, BeatnikStatePartial, Field, createBeatnikState } from "./types/beatnik-state";
import { BeatnikEvent } from "./types/beatnik-event";
import { BeatnikFactoryPresets } from "./presets";
import { DrumVoice } from "./types/beatnik-notes";
import { MidiEvent, MidiTarget } from "../../midi/types";
import { noteFrequency } from "../../midi/codec/notes";
import { isNoteOn } from "../../midi/codec/decode";
import { ControlID } from "../../control/types";
import {
  InstrumentPlugin,
  PluginDescriptor,
  Learnable,
  HasPresets,
  HasAuxOutputs,
  AuxOutput,
  LearnableParam,
  PresetEntry,
} from "../../core/types";

// Every param is a continuous knob, so one table drives the whole control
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

/** Aux output order = params 39–47 order = worklet outputs 1–9. */
const AUX_ORDER: DrumVoice[] = ["kick", "snare", "clap", "ch", "oh", "tom", "rim", "ride", "crash"];

const PAD_VELOCITY = 100;

/**
 * BEATNIK: 6-voice analog-modeled drum synth. One-shot voices — note-ons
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

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.output = new GainNode(audioContext);
    this.state = createBeatnikState();
    this.initControlSpecs();
    this.initNoteSpecs();
    this.initRouteSpecs();
  }

  init() {
    this.node = new BeatnikNode(this.audioContext);
    this.node.connect(this.output); // main mix = worklet output 0
    // One permanently-connected gain per separate out (worklet outputs 1–9);
    // the shell hangs a mixer channel off it only while the voice is routed.
    AUX_ORDER.forEach((voice, k) => {
      const gain = new GainNode(this.audioContext);
      this.node!.connect(gain, k + 1, 0);
      this.auxGains.set(voice, gain);
    });
    this.syncParams();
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
    for (const gain of this.auxGains.values()) gain.disconnect();
    this.auxGains.clear();
  }

  // --- Separate outs (HasAuxOutputs) ---

  /** The DESIRED set: only routed voices. The shell reconciles against it. */
  getAuxOutputs(): AuxOutput[] {
    const out: AuxOutput[] = [];
    for (const voice of AUX_ORDER) {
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

  /** The one setter: panel knobs, MIDI-learn and automation all land here. */
  setControl(control: ControlID, value: number) {
    const spec = this.specs.get(control);
    if (!spec) return;
    spec.field(this.state).value = value;
    this.sendParam(spec.param, value);
    this.dispatch(spec.event, { ...spec.section(this.state) });
  }

  handleControlChange(controlId: ControlID, value: number) {
    this.setControl(controlId, value);
  }

  getState() {
    return { ...this.state };
  }

  setState(newState: unknown) {
    this.state = createBeatnikState(newState as BeatnikStatePartial);
    this.syncParams();
    this.notifyStateChange();
    return this.getState();
  }

  getLearnableParams(): LearnableParam[] {
    return [...this.specs.keys()].map((id) => ({
      id,
      name: ControlID[id].replace(/^DRM_/, "").replace(/_/g, " "),
    }));
  }

  getFactoryPresets(): PresetEntry[] {
    return BeatnikFactoryPresets;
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
  }

  private syncParams() {
    if (!this.node) return;
    for (const spec of this.specs.values()) {
      this.sendParam(spec.param, spec.field(this.state).value);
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
