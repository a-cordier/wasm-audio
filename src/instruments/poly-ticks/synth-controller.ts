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
import { SynthNode, ParamId, OscModeToCpp, FilterModeToCpp } from "./synth-node";
import { VoiceState, createVoiceState, UNISON_MAX_VOICES } from "./types/voice";
import { OscillatorMode } from "./types/oscillator-mode";
import { FilterMode } from "./types/filter-mode";
import { LfoDestination } from "./types/lfo-destination";
import { OscRouting } from "./types/osc-routing";
import { VoiceMode } from "./types/voice-mode";
import { MidiEvent, MidiTarget } from "../../midi/types";
import { noteFrequency } from "../../midi/codec/notes";
import { isNoteOn, isNoteOff } from "../../midi/codec/decode";
import { VoiceEvent } from "./types/voice-event";
import { PresetOptions } from "./presets";
import { ControlID } from "../../control/types";
import { DIVISIONS } from "../../core/divisions";
import { ClockObserver, InstrumentPlugin, PluginDescriptor, Learnable, HasPresets, LearnableParam, PresetEntry, TransportAnchor } from "../../core/types";

type ControlHandler = (value: number) => void;

export class SynthController extends EventTarget implements InstrumentPlugin, MidiTarget, Learnable, HasPresets, ClockObserver {
  readonly descriptor: PluginDescriptor = {
    id: "poly-ticks",
    name: "POLY TICKS",
    kind: "instrument",
    accent: "var(--poly-accent)",
    type: "instrument",
  };

  private synthNode: SynthNode | null = null;
  private output: GainNode;
  private audioContext: AudioContext;

  private state: VoiceState;

  private controlHandlers = new Map<ControlID, ControlHandler>();
  // observe() may fire before init() creates the node — replayed there.
  private lastClock: { anchor: TransportAnchor; playing: boolean } | null = null;

  constructor(audioContext: AudioContext) {
    super();
    this.audioContext = audioContext;
    this.output = new GainNode(audioContext);
    // at(0), not getCurrent(): the preset cursor is a module-level singleton
    // shared by every instance, so a second instance must not boot from
    // wherever the first instance's menu happens to point.
    this.setState(createVoiceState(PresetOptions.at(0).value as VoiceState));
    this.initControlHandlers();
  }

  init() {
    this.synthNode = new SynthNode(this.audioContext);
    this.synthNode.connect(this.output);
    this.syncParams();
    if (this.lastClock) this.onClock(this.lastClock.anchor, this.lastClock.playing);
  }

  /**
   * ClockObserver — the shell wires this at mount (transport.observe), so the
   * master clock always flows to the worklet; whether it is USED is each
   * LFO's own SYNC param. Fires on start/stop/tempo and once on observe.
   */
  onClock(anchor: TransportAnchor, playing: boolean): void {
    this.lastClock = { anchor, playing };
    this.synthNode?.setClock(anchor.startFrame, anchor.bpm, playing);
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
    this.synthNode?.dispose();
    this.synthNode = null;
    this.output.disconnect();
  }

  receive(event: MidiEvent): void {
    if (this.audioContext.state === "suspended") {
      this.audioContext.resume();
    }

    if (isNoteOn(event)) {
      const frequency = noteFrequency(event.data1);
      this.synthNode?.noteOn(event.data1, frequency, event.data2, event.frame ?? 0);
      this.dispatch(VoiceEvent.NOTE_ON, {
        midiValue: event.data1,
        frequency,
        velocity: event.data2,
      });
    } else if (isNoteOff(event)) {
      this.synthNode?.noteOff(event.data1, event.frame ?? 0);
      this.dispatch(VoiceEvent.NOTE_OFF, { midiValue: event.data1 });
    }
  }

  /**
   * Called by the BindingManager (or any external control source)
   * when a bound control value changes.
   */
  handleControlChange(controlId: ControlID, value: number) {
    const handler = this.controlHandlers.get(controlId);
    if (handler) handler(value);
  }

  next({ frequency, midiValue, velocity = 60 }) {
    this.synthNode?.noteOn(midiValue, frequency, velocity);
  }

  stop({ midiValue }) {
    this.synthNode?.noteOff(midiValue);
  }

  /**
   * @deprecated Use connectAudio() instead. Kept for backward compat during migration.
   */
  connect(input: AudioNode) {
    this.output.connect(input);
  }

  dispatch(actionId: string, detail: any) {
    this.dispatchEvent(new CustomEvent(actionId, { detail }));
    return this;
  }

  getState() {
    return { ...this.state };
  }

  setState(newState) {
    this.state = createVoiceState(newState);
    this.syncParams();
    this.notifyStateChange();
    return this.getState();
  }

  private notifyStateChange() {
    const s = this.state;
    this.dispatch(VoiceEvent.OSC1, { ...s.osc1 });
    this.dispatch(VoiceEvent.OSC_MIX, s.osc2Amplitude);
    this.dispatch(VoiceEvent.NOISE, s.noiseLevel);
    this.dispatch(VoiceEvent.OSC2, { ...s.osc2 });
    this.dispatch(VoiceEvent.FILTER, { ...s.filter });
    this.dispatch(VoiceEvent.ENVELOPE, { ...s.envelope });
    this.dispatch(VoiceEvent.LFO1, { ...s.lfo1 });
    this.dispatch(VoiceEvent.LFO2, { ...s.lfo2 });
    this.dispatch(VoiceEvent.CUTOFF_MOD, { ...s.cutoffMod });
    this.dispatch(VoiceEvent.VOICE_CONFIG, { ...s.voiceConfig });
    this.dispatch(VoiceEvent.ROUTING, { ...s.routing });
    this.dispatch(VoiceEvent.SPACE, { ...s.space });
    this.dispatch(VoiceEvent.UNISON, { ...s.unison });
  }

  getLearnableParams(): LearnableParam[] {
    return [
      ControlID.OSC1_SEMI, ControlID.OSC1_CENT, ControlID.OSC1_CYCLE,
      ControlID.OSC_MIX, ControlID.NOISE,
      ControlID.OSC2_SEMI, ControlID.OSC2_CENT, ControlID.OSC2_CYCLE,
      ControlID.CUTOFF, ControlID.RESONANCE, ControlID.DRIVE,
      ControlID.ATTACK, ControlID.DECAY, ControlID.SUSTAIN, ControlID.RELEASE,
      ControlID.LFO1_FREQ, ControlID.LFO1_MOD,
      ControlID.LFO2_FREQ, ControlID.LFO2_MOD,
      ControlID.CUT_MOD, ControlID.CUT_VEL, ControlID.CUT_ATTACK, ControlID.CUT_DECAY,
      ControlID.GLIDE_TIME,
      ControlID.FM_INDEX, ControlID.SUB_LEVEL,
      ControlID.STEREO_SPREAD, ControlID.STEREO_WIDTH, ControlID.PHASE_DRIFT,
      ControlID.PITCH_DRIFT,
      ControlID.UNISON_DETUNE, ControlID.UNISON_SPREAD,
    ].map((id) => ({ id, name: ControlID[id].replace(/_/g, " ") }));
  }

  getFactoryPresets(): PresetEntry[] {
    return PresetOptions.map((o: { name: string; value: unknown }) => ({
      name: o.name,
      state: o.value,
    })) as PresetEntry[];
  }

  // --- Oscillator 1 ---

  setOsc1Mode(newMode: OscillatorMode) {
    this.state.osc1.mode.value = newMode;
    this.sendParam(ParamId.OSC1_MODE, OscModeToCpp[newMode]);
    return this;
  }

  setOsc1SemiShift(newSemiShift: number) {
    this.state.osc1.semiShift.value = newSemiShift;
    this.sendParam(ParamId.OSC1_SEMI_SHIFT, newSemiShift);
    return this;
  }

  setOsc1CentShift(newCentShift: number) {
    this.state.osc1.centShift.value = newCentShift;
    this.sendParam(ParamId.OSC1_CENT_SHIFT, newCentShift);
    return this;
  }

  setOsc1Cycle(newCycle: number) {
    this.state.osc1.cycle.value = newCycle;
    this.sendParam(ParamId.OSC1_CYCLE, newCycle);
    return this;
  }

  // --- Oscillator 2 ---

  setOsc2Mode(newMode: OscillatorMode) {
    this.state.osc2.mode.value = newMode;
    this.sendParam(ParamId.OSC2_MODE, OscModeToCpp[newMode]);
    return this;
  }

  setOsc2SemiShift(newSemiShift: number) {
    this.state.osc2.semiShift.value = newSemiShift;
    this.sendParam(ParamId.OSC2_SEMI_SHIFT, newSemiShift);
    return this;
  }

  setOsc2CentShift(newCentShift: number) {
    this.state.osc2.centShift.value = newCentShift;
    this.sendParam(ParamId.OSC2_CENT_SHIFT, newCentShift);
    return this;
  }

  setOsc2Cycle(newCycle: number) {
    this.state.osc2.cycle.value = newCycle;
    this.sendParam(ParamId.OSC2_CYCLE, newCycle);
    return this;
  }

  // --- Mix ---

  setOsc2Amplitude(newOsc2Amplitude: number) {
    this.state.osc2Amplitude.value = newOsc2Amplitude;
    this.sendParam(ParamId.OSC2_AMPLITUDE, newOsc2Amplitude);
    return this;
  }

  setNoiseLevel(newLevel: number) {
    this.state.noiseLevel.value = newLevel;
    this.sendParam(ParamId.NOISE_LEVEL, newLevel);
    return this;
  }

  // --- Envelope ---

  setAmplitudeEnvelopeAttack(newAttackTime: number) {
    this.state.envelope.attack.value = newAttackTime;
    this.sendParam(ParamId.AMPLITUDE_ATTACK, newAttackTime);
    return this;
  }

  setAmplitudeEnvelopeDecay(newDecayTime: number) {
    this.state.envelope.decay.value = newDecayTime;
    this.sendParam(ParamId.AMPLITUDE_DECAY, newDecayTime);
    return this;
  }

  setAmplitudeEnvelopeSustain(newSustainLevel: number) {
    this.state.envelope.sustain.value = newSustainLevel;
    this.sendParam(ParamId.AMPLITUDE_SUSTAIN, newSustainLevel);
    return this;
  }

  setAmplitudeEnvelopeRelease(newReleaseTime: number) {
    this.state.envelope.release.value = newReleaseTime;
    this.sendParam(ParamId.AMPLITUDE_RELEASE, newReleaseTime);
    return this;
  }

  // --- Filter ---

  setFilterMode(newMode: FilterMode) {
    this.state.filter.mode.value = newMode;
    this.sendParam(ParamId.FILTER_MODE, FilterModeToCpp[newMode]);
    return this;
  }

  setFilterCutoff(newCutoff: number) {
    this.state.filter.cutoff.value = newCutoff;
    this.sendParam(ParamId.CUTOFF, newCutoff);
    return this;
  }

  setFilterResonance(newResonance: number) {
    this.state.filter.resonance.value = newResonance;
    this.sendParam(ParamId.RESONANCE, newResonance);
    return this;
  }

  setDrive(newDrive: number) {
    this.state.filter.drive.value = newDrive;
    this.sendParam(ParamId.DRIVE, newDrive);
    return this;
  }

  // --- Oscillator routing ---

  setOscRouting(newRouting: OscRouting) {
    this.state.routing.routing.value = newRouting;
    this.sendParam(ParamId.OSC_ROUTING, newRouting);
    // Unlike the knob setters, this one drives derived UI state (the fm knob is
    // only enabled under FM), so the panel has to be told to re-render.
    this.dispatch(VoiceEvent.ROUTING, { ...this.state.routing });
    return this;
  }

  setFmIndex(newIndex: number) {
    this.state.routing.fmIndex.value = newIndex;
    this.sendParam(ParamId.FM_INDEX, newIndex);
    return this;
  }

  setSubLevel(newLevel: number) {
    this.state.routing.subLevel.value = newLevel;
    this.sendParam(ParamId.SUB_LEVEL, newLevel);
    return this;
  }

  // --- Stereo field ---

  setStereoSpread(newSpread: number) {
    this.state.space.spread.value = newSpread;
    this.sendParam(ParamId.STEREO_SPREAD, newSpread);
    return this;
  }

  setStereoWidth(newWidth: number) {
    this.state.space.width.value = newWidth;
    this.sendParam(ParamId.STEREO_WIDTH, newWidth);
    return this;
  }

  setPhaseDrift(newDrift: number) {
    this.state.space.drift.value = newDrift;
    this.sendParam(ParamId.PHASE_DRIFT, newDrift);
    return this;
  }

  setPitchDrift(newDrift: number) {
    this.state.space.pitchDrift.value = newDrift;
    this.sendParam(ParamId.PITCH_DRIFT, newDrift);
    return this;
  }

  // --- Unison ---

  // A selector (LCD stepper): whole copies, clamped to what the engine has.
  setUnisonVoices(newVoices: number) {
    const voices = Math.max(1, Math.min(UNISON_MAX_VOICES, Math.round(newVoices)));
    this.state.unison.voices.value = voices;
    this.sendParam(ParamId.UNISON_VOICES, voices);
    this.dispatch(VoiceEvent.UNISON, { ...this.state.unison });
    return this;
  }

  setUnisonDetune(newDetune: number) {
    this.state.unison.detune.value = newDetune;
    this.sendParam(ParamId.UNISON_DETUNE, newDetune);
    return this;
  }

  setUnisonSpread(newSpread: number) {
    this.state.unison.spread.value = newSpread;
    this.sendParam(ParamId.UNISON_SPREAD, newSpread);
    return this;
  }

  // --- Cutoff Mod ---

  setCutoffEnvelopeAmount(newAmount: number) {
    this.state.cutoffMod.amount.value = newAmount;
    this.sendParam(ParamId.CUTOFF_ENV_AMOUNT, newAmount);
    return this;
  }

  setCutoffEnvelopeVelocity(newVelocity: number) {
    this.state.cutoffMod.velocity.value = newVelocity;
    this.sendParam(ParamId.CUTOFF_ENV_VELOCITY, newVelocity);
    return this;
  }

  setCutoffEnvelopeAttack(newAttackTime: number) {
    this.state.cutoffMod.attack.value = newAttackTime;
    this.sendParam(ParamId.CUTOFF_ENV_ATTACK, newAttackTime);
    return this;
  }

  setCutoffEnvelopeDecay(newDecayTime: number) {
    this.state.cutoffMod.decay.value = newDecayTime;
    this.sendParam(ParamId.CUTOFF_ENV_DECAY, newDecayTime);
    return this;
  }

  // --- LFO 1 ---

  setLfo1Mode(newMode: OscillatorMode) {
    this.state.lfo1.mode.value = newMode;
    this.sendParam(ParamId.LFO1_MODE, OscModeToCpp[newMode]);
    return this;
  }

  setLfo1Destination(newDestination: LfoDestination) {
    this.state.lfo1.destination.value = newDestination;
    this.sendParam(ParamId.LFO1_DESTINATION, newDestination);
    return this;
  }

  setLfo1Frequency(newFrequency: number) {
    // Ghosted under SYNC exactly like the panel knob: the master clock owns
    // the rate, so external writers (MIDI-learn CCs, automation) are inert
    // too — the LFO1_FREQ handler routes through this setter, which is
    // where every input path converges (the sequels SEQ_BPM rule).
    if (this.state.lfo1.sync.value >= 64) return this;
    this.state.lfo1.frequency.value = newFrequency;
    this.sendParam(ParamId.LFO1_FREQUENCY, newFrequency);
    return this;
  }

  setLfo1Sync(value: number) {
    this.state.lfo1.sync.value = value;
    this.sendParam(ParamId.LFO1_SYNC, value);
    // Unlike the knob setters, dispatch: the panel's SYNC/DIV ghosting
    // re-renders off the LFO slice events.
    this.dispatch(VoiceEvent.LFO1, { ...this.state.lfo1 });
    return this;
  }

  setLfo1Div(index: number) {
    // The controller owns authoritative state: clamp here, not only in the
    // panel, so programmatic writers can't persist an out-of-range index.
    const next = Math.max(0, Math.min(DIVISIONS.length - 1, Math.round(index)));
    this.state.lfo1.div.value = next;
    this.sendParam(ParamId.LFO1_DIV, next);
    this.dispatch(VoiceEvent.LFO1, { ...this.state.lfo1 });
    return this;
  }

  setLfo1ModAmount(newAmount: number) {
    this.state.lfo1.modAmount.value = newAmount;
    this.sendParam(ParamId.LFO1_MOD_AMOUNT, newAmount);
    return this;
  }

  // --- LFO 2 ---

  setLfo2Mode(newMode: OscillatorMode) {
    this.state.lfo2.mode.value = newMode;
    this.sendParam(ParamId.LFO2_MODE, OscModeToCpp[newMode]);
    return this;
  }

  setLfo2Destination(newDestination: LfoDestination) {
    this.state.lfo2.destination.value = newDestination;
    this.sendParam(ParamId.LFO2_DESTINATION, newDestination);
    return this;
  }

  setLfo2Frequency(newFrequency: number) {
    // Gated under SYNC like setLfo1Frequency — see the comment there.
    if (this.state.lfo2.sync.value >= 64) return this;
    this.state.lfo2.frequency.value = newFrequency;
    this.sendParam(ParamId.LFO2_FREQUENCY, newFrequency);
    return this;
  }

  setLfo2Sync(value: number) {
    this.state.lfo2.sync.value = value;
    this.sendParam(ParamId.LFO2_SYNC, value);
    this.dispatch(VoiceEvent.LFO2, { ...this.state.lfo2 });
    return this;
  }

  setLfo2Div(index: number) {
    const next = Math.max(0, Math.min(DIVISIONS.length - 1, Math.round(index)));
    this.state.lfo2.div.value = next;
    this.sendParam(ParamId.LFO2_DIV, next);
    this.dispatch(VoiceEvent.LFO2, { ...this.state.lfo2 });
    return this;
  }

  setLfo2ModAmount(newAmount: number) {
    this.state.lfo2.modAmount.value = newAmount;
    this.sendParam(ParamId.LFO2_MOD_AMOUNT, newAmount);
    return this;
  }

  // --- Voice Config ---

  setVoiceMode(mode: VoiceMode) {
    this.state.voiceConfig.voiceMode.value = mode;
    this.sendParam(ParamId.VOICE_MODE, mode);
    this.dispatch(VoiceEvent.VOICE_CONFIG, { ...this.state.voiceConfig });
    return this;
  }

  setGlideTime(time: number) {
    this.state.voiceConfig.glideTime.value = time;
    this.sendParam(ParamId.GLIDE_TIME, time);
    this.dispatch(VoiceEvent.VOICE_CONFIG, { ...this.state.voiceConfig });
    return this;
  }

  setRetrigger(value: number) {
    this.state.voiceConfig.retrigger.value = value;
    this.sendParam(ParamId.RETRIGGER, value);
    this.dispatch(VoiceEvent.VOICE_CONFIG, { ...this.state.voiceConfig });
    return this;
  }

  dumpState() {
    console.log(JSON.stringify(this.state));
  }

  // --- Internal ---

  private initControlHandlers() {
    const reg = (id: ControlID, paramId: number, event: VoiceEvent,
                 update: (v: number) => void, slice: () => any) => {
      this.controlHandlers.set(id, (value: number) => {
        update(value);
        this.sendParam(paramId, value);
        this.dispatch(event, { ...slice() });
      });
    };

    reg(ControlID.OSC1_SEMI, ParamId.OSC1_SEMI_SHIFT, VoiceEvent.OSC1,
      (v) => { this.state.osc1.semiShift.value = v; }, () => this.state.osc1);
    reg(ControlID.OSC1_CENT, ParamId.OSC1_CENT_SHIFT, VoiceEvent.OSC1,
      (v) => { this.state.osc1.centShift.value = v; }, () => this.state.osc1);
    reg(ControlID.OSC1_CYCLE, ParamId.OSC1_CYCLE, VoiceEvent.OSC1,
      (v) => { this.state.osc1.cycle.value = v; }, () => this.state.osc1);

    reg(ControlID.OSC2_SEMI, ParamId.OSC2_SEMI_SHIFT, VoiceEvent.OSC2,
      (v) => { this.state.osc2.semiShift.value = v; }, () => this.state.osc2);
    reg(ControlID.OSC2_CENT, ParamId.OSC2_CENT_SHIFT, VoiceEvent.OSC2,
      (v) => { this.state.osc2.centShift.value = v; }, () => this.state.osc2);
    reg(ControlID.OSC2_CYCLE, ParamId.OSC2_CYCLE, VoiceEvent.OSC2,
      (v) => { this.state.osc2.cycle.value = v; }, () => this.state.osc2);

    reg(ControlID.OSC_MIX, ParamId.OSC2_AMPLITUDE, VoiceEvent.OSC_MIX,
      (v) => { this.state.osc2Amplitude.value = v; }, () => this.state.osc2Amplitude);
    reg(ControlID.NOISE, ParamId.NOISE_LEVEL, VoiceEvent.NOISE,
      (v) => { this.state.noiseLevel.value = v; }, () => this.state.noiseLevel);

    reg(ControlID.CUTOFF, ParamId.CUTOFF, VoiceEvent.FILTER,
      (v) => { this.state.filter.cutoff.value = v; }, () => this.state.filter);
    reg(ControlID.RESONANCE, ParamId.RESONANCE, VoiceEvent.FILTER,
      (v) => { this.state.filter.resonance.value = v; }, () => this.state.filter);
    reg(ControlID.DRIVE, ParamId.DRIVE, VoiceEvent.FILTER,
      (v) => { this.state.filter.drive.value = v; }, () => this.state.filter);

    reg(ControlID.ATTACK, ParamId.AMPLITUDE_ATTACK, VoiceEvent.ENVELOPE,
      (v) => { this.state.envelope.attack.value = v; }, () => this.state.envelope);
    reg(ControlID.DECAY, ParamId.AMPLITUDE_DECAY, VoiceEvent.ENVELOPE,
      (v) => { this.state.envelope.decay.value = v; }, () => this.state.envelope);
    reg(ControlID.SUSTAIN, ParamId.AMPLITUDE_SUSTAIN, VoiceEvent.ENVELOPE,
      (v) => { this.state.envelope.sustain.value = v; }, () => this.state.envelope);
    reg(ControlID.RELEASE, ParamId.AMPLITUDE_RELEASE, VoiceEvent.ENVELOPE,
      (v) => { this.state.envelope.release.value = v; }, () => this.state.envelope);

    // Through the public setters, not reg(): the setters gate frequency
    // writes under SYNC, and that gate must cover MIDI-learn/automation too.
    this.controlHandlers.set(ControlID.LFO1_FREQ, (v) => {
      this.setLfo1Frequency(v);
      this.dispatch(VoiceEvent.LFO1, { ...this.state.lfo1 });
    });
    reg(ControlID.LFO1_MOD, ParamId.LFO1_MOD_AMOUNT, VoiceEvent.LFO1,
      (v) => { this.state.lfo1.modAmount.value = v; }, () => this.state.lfo1);

    this.controlHandlers.set(ControlID.LFO2_FREQ, (v) => {
      this.setLfo2Frequency(v);
      this.dispatch(VoiceEvent.LFO2, { ...this.state.lfo2 });
    });
    reg(ControlID.LFO2_MOD, ParamId.LFO2_MOD_AMOUNT, VoiceEvent.LFO2,
      (v) => { this.state.lfo2.modAmount.value = v; }, () => this.state.lfo2);

    reg(ControlID.CUT_ATTACK, ParamId.CUTOFF_ENV_ATTACK, VoiceEvent.CUTOFF_MOD,
      (v) => { this.state.cutoffMod.attack.value = v; }, () => this.state.cutoffMod);
    reg(ControlID.CUT_DECAY, ParamId.CUTOFF_ENV_DECAY, VoiceEvent.CUTOFF_MOD,
      (v) => { this.state.cutoffMod.decay.value = v; }, () => this.state.cutoffMod);
    reg(ControlID.CUT_MOD, ParamId.CUTOFF_ENV_AMOUNT, VoiceEvent.CUTOFF_MOD,
      (v) => { this.state.cutoffMod.amount.value = v; }, () => this.state.cutoffMod);
    reg(ControlID.CUT_VEL, ParamId.CUTOFF_ENV_VELOCITY, VoiceEvent.CUTOFF_MOD,
      (v) => { this.state.cutoffMod.velocity.value = v; }, () => this.state.cutoffMod);

    // GLIDE_TIME's wire value is 0..1 (the engine squares it into seconds) and
    // the UI already divides by 127 — a learned CC arrives raw 0-127 and must
    // be normalized here too, or glide times reach hours and the saved state
    // is corrupted.
    this.controlHandlers.set(ControlID.GLIDE_TIME, (value: number) => {
      this.setGlideTime(value / 127);
    });

    reg(ControlID.FM_INDEX, ParamId.FM_INDEX, VoiceEvent.ROUTING,
      (v) => { this.state.routing.fmIndex.value = v; }, () => this.state.routing);
    reg(ControlID.SUB_LEVEL, ParamId.SUB_LEVEL, VoiceEvent.ROUTING,
      (v) => { this.state.routing.subLevel.value = v; }, () => this.state.routing);

    reg(ControlID.STEREO_SPREAD, ParamId.STEREO_SPREAD, VoiceEvent.SPACE,
      (v) => { this.state.space.spread.value = v; }, () => this.state.space);
    reg(ControlID.STEREO_WIDTH, ParamId.STEREO_WIDTH, VoiceEvent.SPACE,
      (v) => { this.state.space.width.value = v; }, () => this.state.space);
    reg(ControlID.PHASE_DRIFT, ParamId.PHASE_DRIFT, VoiceEvent.SPACE,
      (v) => { this.state.space.drift.value = v; }, () => this.state.space);
    reg(ControlID.PITCH_DRIFT, ParamId.PITCH_DRIFT, VoiceEvent.SPACE,
      (v) => { this.state.space.pitchDrift.value = v; }, () => this.state.space);

    reg(ControlID.UNISON_DETUNE, ParamId.UNISON_DETUNE, VoiceEvent.UNISON,
      (v) => { this.state.unison.detune.value = v; }, () => this.state.unison);
    reg(ControlID.UNISON_SPREAD, ParamId.UNISON_SPREAD, VoiceEvent.UNISON,
      (v) => { this.state.unison.spread.value = v; }, () => this.state.unison);
  }

  private sendParam(id: number, value: number) {
    this.synthNode?.setParam(id, value);
  }

  private syncParams() {
    if (!this.synthNode) return;
    const s = this.state;
    this.sendParam(ParamId.OSC1_MODE, OscModeToCpp[s.osc1.mode.value]);
    this.sendParam(ParamId.OSC1_SEMI_SHIFT, s.osc1.semiShift.value as number);
    this.sendParam(ParamId.OSC1_CENT_SHIFT, s.osc1.centShift.value as number);
    this.sendParam(ParamId.OSC1_CYCLE, s.osc1.cycle.value as number);
    this.sendParam(ParamId.OSC2_MODE, OscModeToCpp[s.osc2.mode.value]);
    this.sendParam(ParamId.OSC2_SEMI_SHIFT, s.osc2.semiShift.value as number);
    this.sendParam(ParamId.OSC2_CENT_SHIFT, s.osc2.centShift.value as number);
    this.sendParam(ParamId.OSC2_CYCLE, s.osc2.cycle.value as number);
    this.sendParam(ParamId.OSC2_AMPLITUDE, s.osc2Amplitude.value as number);
    this.sendParam(ParamId.NOISE_LEVEL, s.noiseLevel.value as number);
    this.sendParam(ParamId.AMPLITUDE_ATTACK, s.envelope.attack.value as number);
    this.sendParam(ParamId.AMPLITUDE_DECAY, s.envelope.decay.value as number);
    this.sendParam(ParamId.AMPLITUDE_SUSTAIN, s.envelope.sustain.value as number);
    this.sendParam(ParamId.AMPLITUDE_RELEASE, s.envelope.release.value as number);
    this.sendParam(ParamId.FILTER_MODE, FilterModeToCpp[s.filter.mode.value]);
    this.sendParam(ParamId.CUTOFF, s.filter.cutoff.value as number);
    this.sendParam(ParamId.RESONANCE, s.filter.resonance.value as number);
    this.sendParam(ParamId.DRIVE, s.filter.drive.value as number);
    this.sendParam(ParamId.CUTOFF_ENV_AMOUNT, s.cutoffMod.amount.value as number);
    this.sendParam(ParamId.CUTOFF_ENV_VELOCITY, s.cutoffMod.velocity.value as number);
    this.sendParam(ParamId.CUTOFF_ENV_ATTACK, s.cutoffMod.attack.value as number);
    this.sendParam(ParamId.CUTOFF_ENV_DECAY, s.cutoffMod.decay.value as number);
    this.sendParam(ParamId.LFO1_MODE, OscModeToCpp[s.lfo1.mode.value]);
    this.sendParam(ParamId.LFO1_DESTINATION, s.lfo1.destination.value as number);
    this.sendParam(ParamId.LFO1_FREQUENCY, s.lfo1.frequency.value as number);
    this.sendParam(ParamId.LFO1_MOD_AMOUNT, s.lfo1.modAmount.value as number);
    this.sendParam(ParamId.LFO2_MODE, OscModeToCpp[s.lfo2.mode.value]);
    this.sendParam(ParamId.LFO2_DESTINATION, s.lfo2.destination.value as number);
    this.sendParam(ParamId.LFO2_FREQUENCY, s.lfo2.frequency.value as number);
    this.sendParam(ParamId.LFO2_MOD_AMOUNT, s.lfo2.modAmount.value as number);
    this.sendParam(ParamId.LFO1_SYNC, s.lfo1.sync.value as number);
    this.sendParam(ParamId.LFO1_DIV, s.lfo1.div.value as number);
    this.sendParam(ParamId.LFO2_SYNC, s.lfo2.sync.value as number);
    this.sendParam(ParamId.LFO2_DIV, s.lfo2.div.value as number);
    this.sendParam(ParamId.VOICE_MODE, VoiceMode.POLY);
    this.sendParam(ParamId.GLIDE_TIME, 0);
    this.sendParam(ParamId.RETRIGGER, 1);
    this.sendParam(ParamId.OSC_ROUTING, s.routing.routing.value as number);
    this.sendParam(ParamId.FM_INDEX, s.routing.fmIndex.value as number);
    this.sendParam(ParamId.SUB_LEVEL, s.routing.subLevel.value as number);
    this.sendParam(ParamId.STEREO_SPREAD, s.space.spread.value as number);
    this.sendParam(ParamId.STEREO_WIDTH, s.space.width.value as number);
    this.sendParam(ParamId.PHASE_DRIFT, s.space.drift.value as number);
    this.sendParam(ParamId.PITCH_DRIFT, s.space.pitchDrift.value as number);
    this.sendParam(ParamId.UNISON_VOICES, s.unison.voices.value as number);
    this.sendParam(ParamId.UNISON_DETUNE, s.unison.detune.value as number);
    this.sendParam(ParamId.UNISON_SPREAD, s.unison.spread.value as number);
  }
}
