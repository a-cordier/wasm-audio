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

import { PresetEntry } from "../../core/types";
import {
  DEFAULT_CONFIG,
  EmitOrder,
  RollmopsConfig,
  RollmopsState,
  SerializedNote,
  SerializedRollPattern,
  STATE_VERSION,
} from "./types";

function state(patterns: SerializedRollPattern[], overrides: Partial<RollmopsConfig> = {}): RollmopsState {
  return {
    version: STATE_VERSION,
    config: { ...DEFAULT_CONFIG, ...overrides },
    patterns,
    activePattern: 0,
    bank: 0,
  };
}

/** One chord: every pitch from `start` for `length` ticks. */
function chord(start: number, length: number, velocity: number, pitches: number[]): SerializedNote[] {
  return pitches.map((pitch): SerializedNote => [start, length, pitch, velocity]);
}

// Ticks: 1/16 = 6, 1/8 = 12, a beat = 24, a bar = 96.
export const RollmopsPresets: PresetEntry[] = [
  {
    name: "INIT",
    state: state([]),
  },
  {
    // Two note lengths in one pattern: an A-minor pad held across both bars
    // under a line that never waits for it.
    name: "HARBOR",
    state: state(
      [
        {
          index: 0,
          bars: 2,
          notes: [
            ...chord(0, 192, 70, [45, 52, 60]),
            [0, 18, 76, 96],
            [18, 18, 74, 84],
            [36, 12, 72, 88],
            [48, 36, 71, 92],
            [84, 12, 69, 78],
            [96, 18, 72, 94],
            [114, 18, 71, 84],
            [132, 12, 67, 86],
            [144, 48, 69, 90],
          ],
        },
      ],
      { bpm: 92, key: 9, scale: 1 } // A MIN
    ),
  },
  {
    // Dm9 – Bbmaj7 – Fmaj7 – C over four bars, raked by STRUM. The short high
    // notes carry their own CHANCE: ghosts that come and go over chords that
    // always sound.
    name: "BRINE",
    state: state(
      [
        {
          index: 0,
          bars: 4,
          notes: [
            ...chord(0, 90, 84, [50, 57, 60, 64, 65]),
            ...chord(96, 90, 80, [46, 53, 57, 62]),
            ...chord(192, 90, 82, [53, 57, 60, 64]),
            ...chord(288, 90, 80, [48, 55, 60, 64]),
            [36, 6, 81, 52, 50],
            [66, 6, 77, 46, 35],
            [126, 6, 77, 52, 50],
            [156, 6, 74, 46, 40],
            [228, 6, 79, 52, 50],
            [258, 6, 81, 44, 30],
            [330, 6, 76, 52, 60],
            [354, 6, 79, 46, 35],
          ],
        },
      ],
      { bpm: 84, key: 2, scale: 1, strum: 28, human: 20, grid: 1, view: 2 } // D MIN
    ),
  },
  {
    // One mono voice, two articulations: notes that OVERLAP the next by a
    // 1/32 slide into it, notes that merely touch it strike again.
    name: "EEL",
    state: state(
      [
        {
          index: 0,
          bars: 2,
          notes: [
            [0, 12, 33, 112],
            [12, 6, 33, 84],
            [18, 9, 45, 100],
            [24, 12, 43, 92],
            [36, 12, 33, 104],
            [48, 15, 36, 100],
            [60, 12, 38, 96],
            [72, 6, 33, 108],
            [78, 9, 40, 92],
            [84, 12, 43, 96],
            [96, 12, 33, 112],
            [108, 6, 33, 84],
            [114, 9, 45, 100],
            [120, 12, 48, 96],
            [132, 12, 33, 104],
            [144, 15, 41, 100],
            [156, 15, 40, 98],
            [168, 24, 38, 102],
          ],
        },
      ],
      { bpm: 118, swing: 20, key: 9, scale: 1, order: EmitOrder.BASS } // A MIN
    ),
  },
];
