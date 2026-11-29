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

// Pure-JS worklet instrument: this enum must match the PARAM_COUNT in
// grainfield-processor.js (the untyped twin tsc can't see). The
// check:conventions script asserts the pair. Append only — never renumber,
// presets store the raw indices. All values arrive raw 0..127; the
// processor owns the unit mapping.
export const GrainfieldParamId = Object.freeze({
  POSITION: 0, // 0..1 of sample length       → knob + waveform click/drag
  SIZE: 1, //     grain length 10..500 ms exp → knob
  DENSITY: 2, //  2..80 grains/s exp          → knob
  JITTER: 3, //   0..1 timing+position spray  → knob
  PITCH: 4, //    ±12 semitones, centre 63.5  → knob
  SPREAD: 5, //   0..1 per-grain random pan   → knob
  REVERSE: 6, //  0..1 backwards-grain chance → knob
  SCAN: 7, //     ±2x playhead drift, centre hold → knob
  ATTACK: 8, //   amp env                     → knob
  DECAY: 9, //    amp env                     → knob
  SUSTAIN: 10, // amp env                     → knob
  RELEASE: 11, // amp env                     → knob
  LEVEL: 12, //   output level, smoothed      → knob
  PARAM_COUNT: 13,
});
