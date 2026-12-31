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

// The param id / count. Pure-JS worklet: must match the PARAM_COUNT in
// beatnik-processor.js (the check:conventions script asserts it).
// Append only — never renumber, presets store the raw indices.
export const BeatnikParamId = Object.freeze({
  KICK_TUNE: 0,
  KICK_PUNCH: 1,
  KICK_DECAY: 2,
  KICK_LEVEL: 3,
  SNARE_TUNE: 4,
  SNARE_SNAP: 5,
  SNARE_DECAY: 6,
  SNARE_LEVEL: 7,
  CLAP_TONE: 8,
  CLAP_DECAY: 9,
  CLAP_LEVEL: 10,
  CH_TONE: 11, // born HAT_TONE — the index is baked into saved presets
  CH_DECAY: 12,
  CH_LEVEL: 13,
  OH_DECAY: 14,
  OH_LEVEL: 15,
  TOM_TUNE: 16,
  TOM_DECAY: 17,
  TOM_LEVEL: 18,
  ACCENT: 19,
  RIM_TUNE: 20,
  RIM_DECAY: 21,
  RIM_LEVEL: 22,
  RIDE_TONE: 23,
  RIDE_DECAY: 24,
  RIDE_LEVEL: 25,
  CRASH_TONE: 26,
  CRASH_DECAY: 27,
  CRASH_LEVEL: 28,
  // Per-voice receive notes (raw value = the MIDI note; tom answers base ±2).
  KICK_NOTE: 29,
  SNARE_NOTE: 30,
  CLAP_NOTE: 31,
  CH_NOTE: 32,
  OH_NOTE: 33,
  TOM_NOTE: 34,
  RIM_NOTE: 35,
  RIDE_NOTE: 36,
  CRASH_NOTE: 37,
  OH_TONE: 38, // CH kept index 11 when the hats' shared TONE split
  // Separate outs: 0/1 route flags, voice order = aux output order (1..9).
  KICK_ROUTE: 39,
  SNARE_ROUTE: 40,
  CLAP_ROUTE: 41,
  CH_ROUTE: 42,
  OH_ROUTE: 43,
  TOM_ROUTE: 44,
  RIM_ROUTE: 45,
  RIDE_ROUTE: 46,
  CRASH_ROUTE: 47,
  KICK_DRIVE: 48,
  // Sample voices: each voice's own knob values while it plays a sample, in the
  // same voice order.
  KICK_SMP_TUNE: 49,
  SNARE_SMP_TUNE: 50,
  CLAP_SMP_TUNE: 51,
  CH_SMP_TUNE: 52,
  OH_SMP_TUNE: 53,
  TOM_SMP_TUNE: 54,
  RIM_SMP_TUNE: 55,
  RIDE_SMP_TUNE: 56,
  CRASH_SMP_TUNE: 57,
  KICK_SMP_DECAY: 58,
  SNARE_SMP_DECAY: 59,
  CLAP_SMP_DECAY: 60,
  CH_SMP_DECAY: 61,
  OH_SMP_DECAY: 62,
  TOM_SMP_DECAY: 63,
  RIM_SMP_DECAY: 64,
  RIDE_SMP_DECAY: 65,
  CRASH_SMP_DECAY: 66,
  KICK_SMP_LEVEL: 67,
  SNARE_SMP_LEVEL: 68,
  CLAP_SMP_LEVEL: 69,
  CH_SMP_LEVEL: 70,
  OH_SMP_LEVEL: 71,
  TOM_SMP_LEVEL: 72,
  RIM_SMP_LEVEL: 73,
  RIDE_SMP_LEVEL: 74,
  CRASH_SMP_LEVEL: 75,
  PARAM_COUNT: 76,
});
