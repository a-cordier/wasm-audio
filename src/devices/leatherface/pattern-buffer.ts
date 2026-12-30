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

import {
  BLADES,
  BladeName,
  DEFAULT_STEPS,
  MAX_STEPS,
  PATTERN_COUNT,
  LeatherfacePattern,
  isCut,
  mergePattern,
} from "./types/leatherface-state";
import { Block, FULL_DEPTH, StepsClip, TIE, blockSteps, depthOf, isTie } from "./blocks";
import { StepRange, rotatedFrom } from "../../components/common/grid/step-gestures";

// The layout, mirrored by hand in leatherface-processor.js: 8 patterns × 16 row
// slots × 64 steps of cells, a length per pattern, three status words. Rows sit
// at their blade's index in BLADES; the spare slots leave room for more.
const ROW_SLOTS = 16;
const PATTERN_BYTES = ROW_SLOTS * MAX_STEPS;
const LENGTHS_OFFSET = PATTERN_COUNT * PATTERN_BYTES;
const STATUS_OFFSET = LENGTHS_OFFSET + PATTERN_COUNT;
const STATUS_WORDS = 3;
const BUFFER_BYTES = STATUS_OFFSET + STATUS_WORDS * Int32Array.BYTES_PER_ELEMENT;

const STATUS_STEP = 0;
const STATUS_BLADES = 1;
const STATUS_PEAK = 2;

/**
 * The blades × steps grid, shared with the worklet (the rudiment idiom). A
 * cell is one byte — 0 = empty, bits 0–6 DEPTH, bit 7 TIE — written with a
 * single store, so painting never costs the audio thread a message. A block
 * is a head cell and the tied cells after it.
 *
 * The status words run the other way: the processor writes the step it is
 * playing, which blades sound and whether PEAK was reached, the panel reads them on its own frames.
 */
export class LeatherfacePatternBuffer {
  readonly buffer = new SharedArrayBuffer(BUFFER_BYTES);
  private readonly cells = new Uint8Array(this.buffer, 0, LENGTHS_OFFSET);
  private readonly lengths = new Uint8Array(this.buffer, LENGTHS_OFFSET, PATTERN_COUNT);
  private readonly status = new Int32Array(this.buffer, STATUS_OFFSET, STATUS_WORDS);

  constructor() {
    this.lengths.fill(DEFAULT_STEPS);
    this.status[STATUS_STEP] = -1;
  }

  // --- status (processor → panel) ---

  /** The step playing, -1 = none. */
  get playingStep(): number {
    return Atomics.load(this.status, STATUS_STEP);
  }

  /** A bit per sounding blade, at its index in BLADES. */
  get activeBlades(): number {
    return Atomics.load(this.status, STATUS_BLADES);
  }

  /** Has the running step reached PEAK? */
  get peakReached(): boolean {
    return Atomics.load(this.status, STATUS_PEAK) === 1;
  }

  // --- whole patterns (the saved form) ---

  load(patterns: LeatherfacePattern[]): void {
    patterns.forEach((pattern, p) => this.write(p, pattern));
  }

  write(pattern: number, { steps, rows }: LeatherfacePattern): void {
    this.setSteps(pattern, steps);
    for (const blade of BLADES) {
      for (let step = 0; step < MAX_STEPS; step++) this.setCell(pattern, blade, step, rows[blade]?.[step] ?? 0);
    }
  }

  read(pattern: number): LeatherfacePattern {
    const rows: LeatherfacePattern["rows"] = {};
    for (const blade of BLADES) {
      const row = this.offset(pattern, blade, 0);
      rows[blade] = Array.from(this.cells.subarray(row, row + MAX_STEPS));
    }
    return mergePattern({ steps: this.lengths[pattern], rows });
  }

  readAll(): LeatherfacePattern[] {
    return Array.from({ length: PATTERN_COUNT }, (_, p) => this.read(p));
  }

  /** Is anything drawn, the steps past the pattern's end included? */
  hasContent(pattern: number): boolean {
    const first = pattern * PATTERN_BYTES;
    return this.cells.subarray(first, first + PATTERN_BYTES).some((cell) => cell !== 0);
  }

  // --- edits ---

  setSteps(pattern: number, steps: number): void {
    Atomics.store(this.lengths, pattern, Math.max(1, Math.min(MAX_STEPS, Math.round(steps))));
  }

  /** One block over steps `start`..`end`: a head and its ties. */
  drawBlock(pattern: number, blade: BladeName, start: number, end: number): void {
    if (isCut(blade)) {
      for (const other of BLADES) if (other !== blade && isCut(other)) this.erase(pattern, other, start, end);
    }
    for (let step = start; step <= end; step++) {
      this.setCell(pattern, blade, step, step === start ? FULL_DEPTH : FULL_DEPTH | TIE);
    }
    this.promote(pattern, blade, end + 1);
  }

  erase(pattern: number, blade: BladeName, start: number, end: number): void {
    for (let step = start; step <= end; step++) this.setCell(pattern, blade, step, 0);
    this.promote(pattern, blade, end + 1);
  }

  /** DEPTH belongs to the block: every cell of it carries the same, so a head
   * cut off leaves the rest at its level. */
  setDepth(pattern: number, blade: BladeName, step: number, depth: number): void {
    const value = Math.max(1, Math.min(FULL_DEPTH, Math.round(depth)));
    for (const s of this.blockAt(pattern, blade, step)) {
      this.setCell(pattern, blade, s, (this.cell(pattern, blade, s) & TIE) | value);
    }
  }

  /** Every block with a cell in the range, whole ones and cut ones alike. */
  blocksIn(pattern: number, { start, end }: StepRange): Block[] {
    const blocks: Block[] = [];
    for (const blade of BLADES) {
      const heads = new Set<number>();
      for (let step = start; step <= end; step++) {
        const [head] = this.blockAt(pattern, blade, step);
        if (head !== undefined) heads.add(head);
      }
      for (const step of heads) blocks.push({ blade, step, depth: depthOf(this.cell(pattern, blade, step)) });
    }
    return blocks;
  }

  /** The range cut out to stand on its own: a block it cuts into begins at
   * the cut, and a step holds one CUT blade (the top one, as it plays). */
  readSteps(pattern: number, { start, end }: StepRange): StepsClip {
    const length = end - start + 1;
    const rows: StepsClip["rows"] = {};
    const taken = new Array<boolean>(length).fill(false);
    for (const blade of BLADES) {
      const cells: number[] = [];
      for (let i = 0; i < length; i++) {
        let cell = this.cell(pattern, blade, start + i);
        if (cell !== 0 && isCut(blade)) {
          if (taken[i]) cell = 0;
          taken[i] = true;
        }
        cells.push(isTie(cell) && !cells[i - 1] ? depthOf(cell) : cell);
      }
      rows[blade] = cells;
    }
    return { length, rows };
  }

  /** The clip takes the place of what was there, every row, up to the
   * pattern's end. */
  writeSteps(pattern: number, at: number, { length, rows }: StepsClip): void {
    const end = Math.min(at + length, this.lengths[pattern]);
    for (const blade of BLADES) {
      for (let step = at; step < end; step++) this.setCell(pattern, blade, step, rows[blade]?.[step - at] ?? 0);
      this.promote(pattern, blade, end);
    }
  }

  eraseSteps(pattern: number, { start, end }: StepRange): void {
    for (const blade of BLADES) this.erase(pattern, blade, start, end);
  }

  /** Every row round the loop by `delta` steps (> 0 = later). */
  rotate(pattern: number, delta: number): void {
    const steps = this.lengths[pattern];
    for (const blade of BLADES) {
      const row = Array.from({ length: steps }, (_, step) => this.cell(pattern, blade, step));
      for (let step = 0; step < steps; step++) this.setCell(pattern, blade, step, row[rotatedFrom(step, delta, steps)]);
    }
  }

  /** What an edit cut loose from its block becomes the head of its own, so a
   * later cell painted beside it never swallows it. */
  private promote(pattern: number, blade: BladeName, step: number): void {
    const at = step === this.lengths[pattern] ? 0 : step;
    if (at >= MAX_STEPS) return;
    this.setCell(pattern, blade, at, this.cell(pattern, blade, at) & ~TIE);
  }

  private blockAt(pattern: number, blade: BladeName, step: number): number[] {
    return blockSteps((s) => this.cell(pattern, blade, s), this.lengths[pattern], step);
  }

  private cell(pattern: number, blade: BladeName, step: number): number {
    return this.cells[this.offset(pattern, blade, step)];
  }

  private setCell(pattern: number, blade: BladeName, step: number, cell: number): void {
    Atomics.store(this.cells, this.offset(pattern, blade, step), cell);
  }

  private offset(pattern: number, blade: BladeName, step: number): number {
    return pattern * PATTERN_BYTES + BLADES.indexOf(blade) * MAX_STEPS + step;
  }
}
