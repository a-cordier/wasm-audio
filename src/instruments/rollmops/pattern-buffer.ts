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
  BARS_OFFSET_WORDS,
  DEFAULT_PATTERN_BARS,
  DEFAULT_VELOCITY,
  MAX_BARS,
  MAX_NOTES,
  NOTE_MAX,
  NOTE_MIN,
  NOTE_WORDS,
  NoteInput,
  NotePatch,
  PATTERN_BUFFER_BYTES,
  PATTERN_COUNT,
  PATTERN_WORDS,
  RollNote,
  TICKS_PER_BAR,
  WORD_CHANCE_FLAGS,
  WORD_LENGTH,
  WORD_PITCH_VEL,
  WORD_START,
} from "./types";

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * SharedArrayBuffer-backed note lists for the rollmops worklet (layout and
 * write order: types.ts). Owns every rule a note must obey — ranges, the
 * pattern's end, one voice per pitch — so no caller can store a bad one.
 */
export class RollPatternBuffer {
  readonly buffer: SharedArrayBuffer;
  private readonly view: Uint16Array;

  constructor(buffer?: SharedArrayBuffer) {
    this.buffer = buffer ?? new SharedArrayBuffer(PATTERN_BUFFER_BYTES);
    this.view = new Uint16Array(this.buffer);
    if (!buffer) {
      for (let i = 0; i < PATTERN_COUNT; i++) this.store(BARS_OFFSET_WORDS + i, DEFAULT_PATTERN_BARS);
    }
  }

  // --- Length ---

  getBars(index: number): number {
    if (!this.validPattern(index)) return DEFAULT_PATTERN_BARS;
    return Atomics.load(this.view, BARS_OFFSET_WORDS + index) || DEFAULT_PATTERN_BARS;
  }

  getTicks(index: number): number {
    return this.getBars(index) * TICKS_PER_BAR;
  }

  /** Shortening deletes the notes starting past the new end and clips those
   * that cross it — before the new length is published. */
  setBars(index: number, bars: number): void {
    if (!this.validPattern(index)) return;
    const next = clampInt(bars, 1, MAX_BARS, DEFAULT_PATTERN_BARS);
    const ticks = next * TICKS_PER_BAR;
    for (const note of this.readNotes(index)) {
      const at = this.offset(index, note.id);
      if (note.start >= ticks) this.store(at + WORD_LENGTH, 0);
      else if (note.start + note.length > ticks) this.store(at + WORD_LENGTH, ticks - note.start);
    }
    this.store(BARS_OFFSET_WORDS + index, next);
  }

  // --- Notes ---

  /** The note in slot `id`, or null when the slot is free. */
  getNote(index: number, id: number): RollNote | null {
    if (!this.validPattern(index) || !this.validSlot(id)) return null;
    const at = this.offset(index, id);
    const length = Atomics.load(this.view, at + WORD_LENGTH);
    if (length === 0) return null;
    const pitchVel = Atomics.load(this.view, at + WORD_PITCH_VEL);
    return {
      id,
      start: Atomics.load(this.view, at + WORD_START),
      length,
      pitch: pitchVel & 0x7f,
      velocity: (pitchVel >> 8) & 0x7f,
      chance: Atomics.load(this.view, at + WORD_CHANCE_FLAGS) & 0xff,
    };
  }

  /** Every live note, in slot order. */
  readNotes(index: number): RollNote[] {
    const out: RollNote[] = [];
    for (let id = 0; id < MAX_NOTES; id++) {
      const note = this.getNote(index, id);
      if (note) out.push(note);
    }
    return out;
  }

  /** Returns the new note's slot, or -1 (nothing touched) when the pattern
   * is full and the overlap rule would not free a slot either. */
  addNote(index: number, input: NoteInput, resolve = true): number {
    if (!this.validPattern(index)) return -1;
    const note = this.clampNote(index, { chance: 0, ...input });
    if (this.freeSlot(index) < 0 && !(resolve && this.wouldFree(index, note))) return -1;
    if (resolve) this.resolveOverlaps(index, note, -1);
    const id = this.freeSlot(index);
    this.insert(index, id, note);
    return id;
  }

  updateNote(index: number, id: number, patch: NotePatch, resolve = true): void {
    const current = this.getNote(index, id);
    if (!current) return;
    const next = this.clampNote(index, { ...current, ...patch });
    if (resolve) this.resolveOverlaps(index, next, id);
    const at = this.offset(index, id);
    if (next.start !== current.start) this.store(at + WORD_START, next.start);
    if (next.length !== current.length) this.store(at + WORD_LENGTH, next.length);
    if (next.pitch !== current.pitch || next.velocity !== current.velocity) {
      this.store(at + WORD_PITCH_VEL, next.pitch | (next.velocity << 8));
    }
    if (next.chance !== current.chance) this.store(at + WORD_CHANCE_FLAGS, next.chance);
  }

  removeNote(index: number, id: number): void {
    if (!this.validPattern(index) || !this.validSlot(id)) return;
    this.store(this.offset(index, id) + WORD_LENGTH, 0);
  }

  removeNotes(index: number, ids: readonly number[]): void {
    for (const id of ids) this.removeNote(index, id);
  }

  // --- Whole patterns ---

  hasContent(index: number): boolean {
    if (!this.validPattern(index)) return false;
    for (let id = 0; id < MAX_NOTES; id++) {
      if (Atomics.load(this.view, this.offset(index, id) + WORD_LENGTH) !== 0) return true;
    }
    return false;
  }

  copy(from: number, to: number): void {
    if (from === to || !this.validPattern(from) || !this.validPattern(to)) return;
    const notes = this.readNotes(from);
    this.clear(to);
    this.store(BARS_OFFSET_WORDS + to, this.getBars(from));
    for (const note of notes) this.insert(to, note.id, note);
  }

  /** Removes the notes; the pattern keeps its length. */
  clear(index: number): void {
    for (let id = 0; id < MAX_NOTES; id++) this.removeNote(index, id);
  }

  /** Back to factory: no notes, default lengths (what a load starts from). */
  clearAll(): void {
    for (let i = 0; i < PATTERN_COUNT; i++) {
      this.clear(i);
      this.store(BARS_OFFSET_WORDS + i, DEFAULT_PATTERN_BARS);
    }
  }

  /** Moves every start by `ticks`, wrapping; a note that would then cross
   * the pattern's end is clipped to it. */
  rotate(index: number, ticks: number): void {
    if (!this.validPattern(index) || !Number.isFinite(ticks)) return;
    const total = this.getTicks(index);
    const delta = ((Math.round(ticks) % total) + total) % total;
    if (delta === 0) return;
    for (const note of this.readNotes(index)) {
      // No overlap pass: the whole pattern moves together.
      this.updateNote(index, note.id, { start: (note.start + delta) % total }, false);
    }
  }

  // --- Rules ---

  private clampNote(index: number, note: Omit<RollNote, "id">): Omit<RollNote, "id"> {
    const ticks = this.getTicks(index);
    const start = clampInt(note.start, 0, ticks - 1, 0);
    return {
      start,
      length: clampInt(note.length, 1, ticks - start, 1),
      pitch: clampInt(note.pitch, NOTE_MIN, NOTE_MAX, NOTE_MIN),
      velocity: clampInt(note.velocity, 1, 127, DEFAULT_VELOCITY),
      chance: clampInt(note.chance, 0, 100, 0),
    };
  }

  /** One pitch, one voice: an earlier note under `note` is shortened to end
   * where it starts, one that starts inside it is removed. */
  private resolveOverlaps(index: number, note: Omit<RollNote, "id">, self: number): void {
    const end = note.start + note.length;
    for (const other of this.readNotes(index)) {
      if (other.id === self || other.pitch !== note.pitch) continue;
      if (other.start >= note.start && other.start < end) {
        this.removeNote(index, other.id);
      } else if (other.start < note.start && other.start + other.length > note.start) {
        this.store(this.offset(index, other.id) + WORD_LENGTH, note.start - other.start);
      }
    }
  }

  private wouldFree(index: number, note: Omit<RollNote, "id">): boolean {
    return this.readNotes(index).some(
      (o) => o.pitch === note.pitch && o.start >= note.start && o.start < note.start + note.length
    );
  }

  // --- Storage ---

  /** Activation word LAST: the worklet never sees a half-written note. */
  private insert(index: number, id: number, note: Omit<RollNote, "id">): void {
    const at = this.offset(index, id);
    this.store(at + WORD_START, note.start);
    this.store(at + WORD_PITCH_VEL, note.pitch | (note.velocity << 8));
    this.store(at + WORD_CHANCE_FLAGS, note.chance);
    this.store(at + WORD_LENGTH, note.length);
  }

  private freeSlot(index: number): number {
    for (let id = 0; id < MAX_NOTES; id++) {
      if (Atomics.load(this.view, this.offset(index, id) + WORD_LENGTH) === 0) return id;
    }
    return -1;
  }

  private offset(index: number, id: number): number {
    return index * PATTERN_WORDS + id * NOTE_WORDS;
  }

  private store(at: number, value: number): void {
    Atomics.store(this.view, at, value);
  }

  private validPattern(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < PATTERN_COUNT;
  }

  private validSlot(id: number): boolean {
    return Number.isInteger(id) && id >= 0 && id < MAX_NOTES;
  }
}
