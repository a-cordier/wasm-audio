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

import type { PresetEntry } from "../../core/types";
import { FULL_DEPTH, TIE } from "./blocks";
import { MODE_STEP, StoredLeatherfaceState, LeatherfacePattern, createLeatherfaceState } from "./types/leatherface-state";

/** A drawn block: the step it starts on, as the ruler counts them (from 1), and
 * how many it holds. */
type DrawnBlock = [step: number, length: number, depth?: number];

/** One row of a pattern, from its blocks. */
function row(...blocks: DrawnBlock[]): number[] {
  const cells: number[] = [];
  for (const [step, length, depth = FULL_DEPTH] of blocks) {
    for (let i = 0; i < length; i++) cells[step - 1 + i] = i === 0 ? depth : depth | TIE;
  }
  return Array.from(cells, (cell) => cell ?? 0);
}

/** A whole state but for what drives the device: SYNC, BPM and run stay as the
 * user has them. */
function preset(name: string, stored?: StoredLeatherfaceState): PresetEntry {
  const { clock, ...rest } = createLeatherfaceState(stored);
  const { sync, bpm, run, ...sound } = clock;
  return { name, state: { clock: sound, ...rest } };
}

/** A bar of sixteenths, PAT 1: beats start on steps 1, 5, 9 and 13. */
const bar = (name: string, blades: StoredLeatherfaceState["blades"], rows: LeatherfacePattern["rows"]): PresetEntry =>
  preset(name, {
    clock: { mode: { value: MODE_STEP }, div: { value: 6 } },
    blades,
    patterns: [{ steps: 16, rows }],
  });

export const leatherfacePresets = (): PresetEntry[] => [
  preset("INIT"),
  // The bread-and-butter: eighth-note grabs, moderate odds.
  preset("EIGHTH", {
    clock: { div: { value: 5 } },
    blades: {
      repeat: {
        chance: { value: 60 },
        len: { value: 4 },
        decay: { value: 50 },
        pitch: { value: 63.5 },
        rev: { value: 0 },
      },
    },
  }),
  // Sixteenth bursts climbing out of the groove.
  preset("RISER", {
    clock: { div: { value: 6 } },
    blades: {
      repeat: {
        chance: { value: 55 },
        len: { value: 8 },
        decay: { value: 20 },
        pitch: { value: 96 },
        rev: { value: 0 },
      },
    },
  }),
  // Quarter slices sagging backwards into the floor.
  preset("SLACKEN", {
    clock: { div: { value: 4 } },
    blades: {
      repeat: {
        chance: { value: 45 },
        len: { value: 6 },
        decay: { value: 80 },
        pitch: { value: 30 },
        rev: { value: 90 },
      },
    },
  }),
  // Fills, drawn for a 4/4 drum loop: three beats of it, then the cut.
  // Beat 4 is beat 3 played backwards.
  bar("REWIND", {}, { reverse: row([13, 4]) }),
  // Beat 4 grinds to a halt in three steps under a motor; the last is silent.
  bar(
    "STALL",
    { stop: { brake: { value: 6 }, curve: { value: 64 } }, saw: { freq: { value: 48 }, depth: { value: 90 } } },
    { stop: row([13, 4]), saw: row([13, 3]) }
  ),
  // Beat 4 hangs on its first sixteenth, four times as long, at its own pitch.
  bar("TREACLE", { stretch: { ratio: { value: 2 }, grainDiv: { value: 1 } } }, { stretch: row([13, 4]) }),
  // The end of beat 3, then of beat 4: the two steps before it, traded; the
  // very last step is chopped in four.
  bar(
    "SIDESTEP",
    { shuffle: { order: { value: 0 } }, gate: { rate: { value: 4 }, duty: { value: 64 } } },
    { shuffle: row([11, 2], [15, 2]), gate: row([16, 1]) }
  ),
  // Beat 4 is the steps of beat 3 from last to first, each dirtier than the one
  // before.
  bar(
    "BACKTRACK",
    { shuffle: { order: { value: 1 } }, crush: { bits: { value: 40 }, rate: { value: 70 } } },
    { shuffle: row([13, 4]), crush: row([13, 1, 32], [14, 1, 64], [15, 1, 96], [16, 1, 127]) }
  ),
];
