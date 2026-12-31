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

import { Disposable } from "../midi/types";
import { SelectOptions } from "../types/select-option";

export enum ControlID {
  NONE = -1,

  OSC1_SEMI,
  OSC1_CENT,
  OSC1_CYCLE,
  OSC_MIX,
  NOISE,
  OSC2_SEMI,
  OSC2_CENT,
  OSC2_CYCLE,
  CUTOFF,
  RESONANCE,
  DRIVE,
  ATTACK,
  DECAY,
  SUSTAIN,
  RELEASE,
  LFO1_FREQ,
  LFO1_MOD,
  LFO2_FREQ,
  LFO2_MOD,
  CUT_MOD,
  CUT_VEL,
  CUT_ATTACK,
  CUT_DECAY,
  GLIDE_TIME,
  FM_INDEX,
  SUB_LEVEL,
  STEREO_SPREAD,
  STEREO_WIDTH,
  PHASE_DRIFT,

  // Sequencer
  SEQ_BPM,
  SEQ_SWING,
  SEQ_GATE,

  // Monolog
  ML_CUTOFF,
  ML_RESONANCE,
  ML_DRIVE,
  ML_SUB_LEVEL,
  ML_NOISE_LEVEL,
  ML_PW,
  ML_AMP_ATTACK,
  ML_AMP_DECAY,
  ML_AMP_SUSTAIN,
  ML_AMP_RELEASE,
  ML_FLT_ATTACK,
  ML_FLT_DECAY,
  ML_FLT_AMOUNT,
  ML_FLT_VELOCITY,
  ML_LFO_RATE,
  ML_LFO_AMOUNT,
  ML_LFO_DELAY,
  ML_GLIDE,
  ML_SUB_OCTAVE,
  ML_SUB_WAVE,
  ML_DETUNE,
  ML_ACCENT,
  ML_DIRT,

  // Template (reference instrument)
  TPL_ATTACK,
  TPL_RELEASE,
  TPL_LEVEL,

  // Echo (effect)
  ECHO_TIME,
  ECHO_FEEDBACK,
  ECHO_TONE,

  // Drive (effect)
  DRIVE_AMOUNT,
  DRIVE_TONE,
  DRIVE_LEVEL,

  // Chorus (effect)
  CHORUS_RATE,
  CHORUS_DEPTH,
  CHORUS_SPREAD,

  // Verb (effect)
  VERB_SIZE,
  VERB_DECAY,
  VERB_DAMP,

  // Beatnik (drum synth)
  DRM_KICK_TUNE,
  DRM_KICK_PUNCH,
  DRM_KICK_DECAY,
  DRM_KICK_LEVEL,
  DRM_SNARE_TUNE,
  DRM_SNARE_SNAP,
  DRM_SNARE_DECAY,
  DRM_SNARE_LEVEL,
  DRM_CLAP_TONE,
  DRM_CLAP_DECAY,
  DRM_CLAP_LEVEL,
  DRM_CH_TONE, // born DRM_HAT_TONE — ordinal unchanged, learn bindings persist by id
  DRM_CH_DECAY,
  DRM_CH_LEVEL,
  DRM_OH_DECAY,
  DRM_OH_LEVEL,
  DRM_TOM_TUNE,
  DRM_TOM_DECAY,
  DRM_TOM_LEVEL,
  DRM_ACCENT,
  DRM_RIM_TUNE,
  DRM_RIM_DECAY,
  DRM_RIM_LEVEL,
  DRM_RIDE_TONE,
  DRM_RIDE_DECAY,
  DRM_RIDE_LEVEL,
  DRM_CRASH_TONE,
  DRM_CRASH_DECAY,
  DRM_CRASH_LEVEL,
  DRM_OH_TONE,
  DIS_BPM,
  DIS_SWING,
  DIS_GATE,
  DIS_STRUM,

  // Template LFO (appended — the enum is implicitly numbered, never insert)
  TPL_LFO_RATE,
  TPL_LFO_AMT,

  // RUDIMENT (drum sequencer) — appended
  RUD_BPM,
  RUD_SWING,
  RUD_GATE,

  // TAPE (effect) — appended
  TAPE_WOW,
  TAPE_FLUTTER,
  TAPE_RATE,
  TAPE_CRUSH,
  TAPE_SAT,
  TAPE_AGE,
  TAPE_HISS,

  // DRIFT, continuous pitch wander (ROADMAP item 15) — appended
  ML_DRIFT,
  PITCH_DRIFT,
  TPL_DRIFT,

  // GRAINFIELD (granular sampler, ROADMAP item 16) — appended
  GF_POSITION,
  GF_SIZE,
  GF_DENSITY,
  GF_JITTER,
  GF_PITCH,
  GF_SPREAD,
  GF_REVERSE,
  GF_SCAN,
  GF_ATTACK,
  GF_DECAY,
  GF_SUSTAIN,
  GF_RELEASE,
  GF_LEVEL,

  // LEATHERFACE (beat repeat effect, ROADMAP item 17) — appended
  LF_CHANCE,
  LF_DECAY,
  LF_PITCH,
  LF_REV,
  LF_TRIG,

  // Sequencer feel pack (ROADMAP item 18) — appended
  SEQ_HUMAN,
  DIS_HUMAN,
  RUD_HUMAN,

  // ENSEMBLE (chorus grows voices, ROADMAP item 19) — appended
  CHORUS_WANDER,

  // Mixer strips (ROADMAP item 25) — appended. These address a STRIP entry
  // in the ParamDirectory (slot id "mix:<channelId>"), not a device; send
  // knobs get dynamic ids above MIX_SEND_BASE (strip-automation.ts).
  MIX_LEVEL,
  MIX_PAN,
  MIX_EQ_HI,
  MIX_EQ_MID,
  MIX_EQ_FREQ,
  MIX_EQ_LO,
  // Effect devices' dry/wet blend (item 30) — audible only while the effect
  // is INSERTED; on a SEND loop the device stays full wet and these are inert.
  ECHO_MIX,
  DRIVE_MIX,
  CHORUS_MIX,
  VERB_MIX,
  TAPE_MIX,
  LF_MIX,

  // POLYTICKS unison (stacked detuned copies per note) — appended
  UNISON_DETUNE,
  UNISON_SPREAD,

  // ROLLMOPS (the piano-roll sequencer) — appended
  ROLL_BPM,
  ROLL_SWING,
  ROLL_HUMAN,
  ROLL_STRUM,

  // LEATHERFACE's blades (ROADMAP item 32) — appended
  LF_REVERSE_CHANCE,
  LF_REVERSE_TRIG,
  LF_STOP_CHANCE,
  LF_STOP_TRIG,
  LF_STOP_CURVE,
  LF_PEAK,
  LF_CRUSH_CHANCE,
  LF_CRUSH_TRIG,
  LF_CRUSH_BITS,
  LF_CRUSH_RATE,
  LF_GATE_CHANCE,
  LF_GATE_TRIG,
  LF_GATE_DUTY,
  LF_STRETCH_CHANCE,
  LF_STRETCH_TRIG,
  LF_SHUFFLE_CHANCE,
  LF_SHUFFLE_TRIG,
  LF_SAW_CHANCE,
  LF_SAW_TRIG,
  LF_SAW_FREQ,
  LF_SAW_DEPTH,

  // BEATNIK's kick drive — appended
  DRM_KICK_DRIVE,
}

export interface ControlSignal {
  sourceId: string;
  value: number;
  protocol: string;
  raw?: unknown;
}

export interface ControlBinding {
  controlId: ControlID;
  sourceId: string;
  /** The binding's dispatch scope: a device slot id, or `mix:<channelId>`
   * for a strip address (item 25). Dispatch is slot-scoped, so a binding
   * without one has nowhere to land. */
  slotId: string;
}

export interface ControlSourceAdapter {
  readonly protocol: string;
  connect(): void;
  disconnect(): void;
  onSignal(handler: (signal: ControlSignal) => void): Disposable;
}

function toSelectOption(option: ControlID) {
  return {
    name: ControlID[option].replace(/_/g, " "),
    value: option,
  };
}

export const LearnOptions = new SelectOptions([
  toSelectOption(ControlID.OSC1_SEMI),
  toSelectOption(ControlID.OSC1_CENT),
  toSelectOption(ControlID.OSC1_CYCLE),
  toSelectOption(ControlID.OSC_MIX),
  toSelectOption(ControlID.NOISE),
  toSelectOption(ControlID.OSC2_SEMI),
  toSelectOption(ControlID.OSC2_CENT),
  toSelectOption(ControlID.OSC2_CYCLE),
  toSelectOption(ControlID.ATTACK),
  toSelectOption(ControlID.DECAY),
  toSelectOption(ControlID.SUSTAIN),
  toSelectOption(ControlID.RELEASE),
  toSelectOption(ControlID.CUTOFF),
  toSelectOption(ControlID.RESONANCE),
  toSelectOption(ControlID.DRIVE),
  toSelectOption(ControlID.CUT_MOD),
  toSelectOption(ControlID.CUT_VEL),
  toSelectOption(ControlID.CUT_ATTACK),
  toSelectOption(ControlID.CUT_DECAY),
  toSelectOption(ControlID.LFO1_FREQ),
  toSelectOption(ControlID.LFO1_MOD),
  toSelectOption(ControlID.LFO2_FREQ),
  toSelectOption(ControlID.LFO2_MOD),
  toSelectOption(ControlID.GLIDE_TIME),
]);
