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

import type { DrumVoice } from "./beatnik-notes";
import type { SampleRef } from "./beatnik-state";

// The controller dispatches these so the UI can mirror state (preset loads,
// MIDI-learn/automation writes) without reaching into the controller.
// TRIGGER carries { voice, velocity } and drives the pad flash.
// SAMPLES carries a BeatnikSamplesDetail.
export enum BeatnikEvent {
  TRIGGER = "beatnik:trigger",
  KICK = "beatnik:kick",
  SNARE = "beatnik:snare",
  CLAP = "beatnik:clap",
  HATS = "beatnik:hats",
  TOM = "beatnik:tom",
  RIM = "beatnik:rim",
  RIDE = "beatnik:ride",
  CRASH = "beatnik:crash",
  OUT = "beatnik:out",
  SAMPLES = "beatnik:samples",
}

export type VoiceSourceStatus = "synth" | "loading" | "ready" | "missing" | "error" | "too-big";

export interface BeatnikSamplesDetail {
  /** Every file loaded on this device, in load order. */
  pool: SampleRef[];
  /** The voices set to a sample; an absent one plays its synth. */
  voices: Partial<Record<DrumVoice, SampleRef>>;
  status: Record<DrumVoice, VoiceSourceStatus>;
  /** The voices whose triggers play a sample now: their knobs show the
   * sample's values. A failed LOAD leaves this as it was, status aside. */
  sampled: Record<DrumVoice, boolean>;
  /** The name of the file a voice is still loading. */
  incoming: Partial<Record<DrumVoice, string>>;
}
