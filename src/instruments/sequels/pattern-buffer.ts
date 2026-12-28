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
  CHANCE_OFFSET,
  DEFAULT_PATTERN_STEPS,
  LENGTHS_OFFSET,
  MAX_STEPS,
  PATTERN_BUFFER_BYTES,
  PATTERN_BYTES,
  PATTERN_COUNT,
  SLIDE_BIT,
  STEP_SLOT_SIZE,
} from "./types";

/**
 * SharedArrayBuffer-backed pattern storage for all 40 patterns.
 *
 * Layout:
 *   [0 .. 5119]     40 patterns x 64 slots x 2 bytes
 *                     slot[n * 128 + i * 2]     = MIDI note (0 = step off, 1-127 = active)
 *                     slot[n * 128 + i * 2 + 1] = velocity (bits 0-6) + slide (bit 7)
 *   [5120 .. 5159]  40 length bytes (1-64 steps per pattern)
 *   [5160 .. 7719]  40 patterns x 64 chance bytes (0 = always, 1-100 = percent)
 *
 * Main thread writes when the user edits or records; the worklet reads the
 * active pattern's slots and length at step boundaries.
 */
export class PatternBuffer {
  readonly buffer: SharedArrayBuffer;
  private readonly view: Uint8Array;
  private readonly lengths: Uint8Array;
  private readonly chances: Uint8Array;

  constructor();
  constructor(buffer: SharedArrayBuffer);
  constructor(arg?: SharedArrayBuffer) {
    if (arg instanceof SharedArrayBuffer) {
      this.buffer = arg;
    } else {
      this.buffer = new SharedArrayBuffer(PATTERN_BUFFER_BYTES);
    }
    this.view = new Uint8Array(this.buffer, 0, LENGTHS_OFFSET);
    this.lengths = new Uint8Array(this.buffer, LENGTHS_OFFSET, PATTERN_COUNT);
    this.chances = new Uint8Array(this.buffer, CHANCE_OFFSET, PATTERN_COUNT * MAX_STEPS);

    if (!(arg instanceof SharedArrayBuffer)) {
      this.lengths.fill(DEFAULT_PATTERN_STEPS);
    }
  }

  private offset(pattern: number, index: number): number {
    return pattern * PATTERN_BYTES + index * STEP_SLOT_SIZE;
  }

  setStep(pattern: number, index: number, note: number, velocity: number, slide = false): void {
    const offset = this.offset(pattern, index);
    this.view[offset] = note & 0x7f;
    this.view[offset + 1] = (velocity & 0x7f) | (slide ? SLIDE_BIT : 0);
  }

  clearStep(pattern: number, index: number): void {
    const offset = this.offset(pattern, index);
    this.view[offset] = 0;
    this.view[offset + 1] = 0;
    // A cleared cell sheds its chance too — repainting must not resurrect it.
    this.chances[pattern * MAX_STEPS + index] = 0;
  }

  getStep(
    pattern: number,
    index: number
  ): { note: number; velocity: number; slide: boolean; chance: number } {
    const offset = this.offset(pattern, index);
    const velByte = this.view[offset + 1];
    return {
      note: this.view[offset],
      velocity: velByte & 0x7f,
      slide: (velByte & SLIDE_BIT) !== 0,
      chance: this.chances[pattern * MAX_STEPS + index],
    };
  }

  /** Fire probability: 0 = always (the default), 1..100 = percent. */
  setChance(pattern: number, index: number, chance: number): void {
    this.chances[pattern * MAX_STEPS + index] = Math.max(0, Math.min(100, Math.round(chance)));
  }

  getChance(pattern: number, index: number): number {
    return this.chances[pattern * MAX_STEPS + index];
  }

  /** Toggles the per-step slide flag without disturbing note or velocity. */
  setSlide(pattern: number, index: number, slide: boolean): void {
    const offset = this.offset(pattern, index) + 1;
    this.view[offset] = (this.view[offset] & 0x7f) | (slide ? SLIDE_BIT : 0);
  }

  getSlide(pattern: number, index: number): boolean {
    return (this.view[this.offset(pattern, index) + 1] & SLIDE_BIT) !== 0;
  }

  isStepActive(pattern: number, index: number): boolean {
    return this.view[this.offset(pattern, index)] !== 0;
  }

  /** True when the pattern holds at least one active step. */
  hasContent(pattern: number): boolean {
    const start = pattern * PATTERN_BYTES;
    for (let i = 0; i < MAX_STEPS; i++) {
      if (this.view[start + i * STEP_SLOT_SIZE] !== 0) return true;
    }
    return false;
  }

  getLength(pattern: number): number {
    return this.lengths[pattern] || DEFAULT_PATTERN_STEPS;
  }

  setLength(pattern: number, steps: number): void {
    this.lengths[pattern] = Math.max(1, Math.min(MAX_STEPS, Math.round(steps)));
  }

  /** Copies notes, length and chances from one pattern slot to another. */
  copy(from: number, to: number): void {
    if (from === to) return;
    this.view.copyWithin(to * PATTERN_BYTES, from * PATTERN_BYTES, (from + 1) * PATTERN_BYTES);
    this.lengths[to] = this.lengths[from];
    this.chances.copyWithin(to * MAX_STEPS, from * MAX_STEPS, (from + 1) * MAX_STEPS);
  }

  /**
   * Rotates the pattern `delta` steps to the right (negative = left) within
   * its own length, notes and chances together — the U8 nudge. Steps past
   * the length are untouched: they are outside the cycle.
   */
  rotate(pattern: number, delta: number): void {
    const length = this.getLength(pattern);
    const d = ((delta % length) + length) % length;
    if (d === 0) return;
    const base = pattern * PATTERN_BYTES;
    const chanceBase = pattern * MAX_STEPS;
    const slots = this.view.slice(base, base + length * STEP_SLOT_SIZE);
    const chances = this.chances.slice(chanceBase, chanceBase + length);
    for (let i = 0; i < length; i++) {
      const from = (((i - d) % length) + length) % length;
      this.view[base + i * STEP_SLOT_SIZE] = slots[from * STEP_SLOT_SIZE];
      this.view[base + i * STEP_SLOT_SIZE + 1] = slots[from * STEP_SLOT_SIZE + 1];
      this.chances[chanceBase + i] = chances[from];
    }
  }

  clear(pattern: number): void {
    this.view.fill(0, pattern * PATTERN_BYTES, (pattern + 1) * PATTERN_BYTES);
    this.chances.fill(0, pattern * MAX_STEPS, (pattern + 1) * MAX_STEPS);
  }

  clearAll(): void {
    this.view.fill(0);
    this.lengths.fill(DEFAULT_PATTERN_STEPS);
    this.chances.fill(0);
  }
}
