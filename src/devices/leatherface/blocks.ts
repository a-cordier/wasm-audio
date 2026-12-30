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

import type { BladeName } from "./types/leatherface-state";

// What a pattern's bytes mean on the main thread: 0 = empty, bits 0–6 DEPTH,
// bit 7 TIE. Mirrored by hand in leatherface-processor.js.

/** A cell's top bit: "I continue the cell to my left". The rest is DEPTH. */
export const TIE = 0x80;
export const FULL_DEPTH = 127;

export const depthOf = (cell: number) => cell & FULL_DEPTH;
export const isTie = (cell: number) => (cell & TIE) !== 0;

/** A drawn block: the step its head is on, and its DEPTH (1..127). */
export interface Block {
  blade: BladeName;
  step: number;
  depth: number;
}

/** Some steps of every row, cut out whole: cells by blade, all as long. */
export interface StepsClip {
  length: number;
  rows: Partial<Record<BladeName, number[]>>;
}

/**
 * The steps of the block that holds `step`, head first, round the loop if it
 * wraps (none on an empty cell). A tie with nothing to its left is a head, as
 * the processor reads it.
 */
export function blockSteps(cellAt: (step: number) => number, steps: number, step: number): number[] {
  if (cellAt(step) === 0) return [];
  const left = (s: number) => (s === 0 ? steps - 1 : s - 1);
  let head = step;
  for (let n = 1; n < steps && isTie(cellAt(head)) && cellAt(left(head)) !== 0; n++) head = left(head);
  const block = [head];
  for (let s = (head + 1) % steps; s !== head && isTie(cellAt(s)); s = (s + 1) % steps) block.push(s);
  return block;
}
