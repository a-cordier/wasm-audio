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

import { SCALE_INTERVALS } from "../dischord/chords";
import { NOTE_MAX, NOTE_MIN } from "./types";

/** Position reports, and the REPLACE sweep riding them, come every 16th. */
export const REPORT_TICKS = 6;

/** Ons within this many ms of a group's FIRST on are one chord (dischord's
 * window): they step-write on the same cursor cell. */
export const STRUM_TOLERANCE_MS = 80;

/** The running clock and the grid, as the main thread understands them. */
export interface RecordClock {
  playing: boolean;
  /** Length of the pattern being recorded into, ticks. */
  patternTicks: number;
  /** One GRID cell, ticks. */
  cell: number;
  msPerTick: number;
  /** Pattern position HEARD at a performance.now() instant, 0..patternTicks. */
  tickAt(ms: number): number;
}

/** Where a take is written. A slot id outlives its note, so every later
 * touch names the note it expects to find there. */
export interface RecordSink {
  add(start: number, length: number, pitch: number, velocity: number): number;
  /** Sets the length if the slot still holds that note; returns the length
   * it ended up with, 0 when the note is gone. */
  setLength(note: WrittenNote, length: number): number;
}

export interface WrittenNote {
  id: number;
  start: number;
  pitch: number;
}

interface LiveNote extends WrittenNote {
  onMs: number;
}

/** `end` is where stretching has brought the note: it only ever grows. */
interface StepNote extends WrittenNote {
  end: number;
}

/** Nearest scale tone, ties down — within the roll's range. */
export function snapPitch(pitch: number, key: number, scale: number): number {
  const intervals = SCALE_INTERVALS[scale] ?? SCALE_INTERVALS[0];
  const inScale = (p: number) => p >= NOTE_MIN && p <= NOTE_MAX && intervals.includes((((p - key) % 12) + 12) % 12);
  for (let d = 0; d <= 12; d++) {
    if (inScale(pitch - d)) return pitch - d;
    if (inScale(pitch + d)) return pitch + d;
  }
  return pitch;
}

/**
 * Captures played notes into the roll.
 *
 * Playing -> live record: an on lands at once on the nearest GRID cell of the
 *            audible clock, one cell long; its off sets the real length — the
 *            time it was held, rounded to the grid. A hold that crosses the
 *            loop point stops at the pattern's end: a note never wraps.
 * Stopped -> step-write: a chord lands on the edit cursor, one cell long, and
 *            the cursor advances once every key is up. Striking on while keys
 *            are still down advances too and stretches the held notes along
 *            (hold = tie, the sequencers' shared idiom): a line can be
 *            stepped in under a held pad.
 *
 * Feel is applied, never recorded: no CHANCE is ever written, and swing is
 * taken out of the clock before quantizing.
 */
export class RollRecorder {
  private _cursor = 0;
  /** Keys down, by PLAYED note (SNAP may have written another pitch). */
  private live = new Map<number, LiveNote>();
  private stepHeld = new Map<number, StepNote>();
  /** What the last step-write put down — tieStep()'s target. */
  private lastGroup: StepNote[] = [];
  private groupStart = -1;
  private groupMs = 0;
  /** Notes quantized AHEAD of the playhead (slot -> start): the REPLACE
   * sweep about to reach them must let them live, once. */
  private ahead = new Map<number, number>();

  get cursor(): number {
    return this._cursor;
  }

  /** Puts the cursor on the grid cell holding `tick`, wrapped. */
  setCursor(tick: number, clock: RecordClock): void {
    const wrapped = ((tick % clock.patternTicks) + clock.patternTicks) % clock.patternTicks;
    this._cursor = Math.floor(wrapped / clock.cell) * clock.cell;
  }

  /** Walks the cursor by hand; the written group is no longer "just written". */
  moveCursor(cells: number, clock: RecordClock): void {
    this.forgetGroup();
    this.setCursor(this._cursor + cells * clock.cell, clock);
  }

  noteOn(
    note: number,
    pitch: number,
    velocity: number,
    ms: number,
    clock: RecordClock,
    sink: RecordSink,
    lastReport: number
  ): boolean {
    return clock.playing
      ? this.liveOn(note, pitch, velocity, ms, clock, sink, lastReport)
      : this.stepOn(note, pitch, velocity, ms, clock, sink);
  }

  /** Returns true when a note or the cursor changed. */
  noteOff(note: number, ms: number, clock: RecordClock, sink: RecordSink): boolean {
    const live = this.live.get(note);
    if (live) {
      this.live.delete(note);
      this.closeLive(live, ms, clock, sink);
      return true;
    }
    if (!this.stepHeld.delete(note) || this.stepHeld.size > 0) return false;
    // A straggler joining a group already stepped past must not step again.
    if (this.groupStart !== this._cursor) return false;
    this.setCursor(this._cursor + clock.cell, clock);
    return true;
  }

  /** Recording or the transport ends (or the pattern changes) under held
   * keys: their notes get the length they had reached. */
  close(ms: number, clock: RecordClock, sink: RecordSink): boolean {
    const changed = this.live.size > 0;
    for (const held of this.live.values()) this.closeLive(held, ms, clock, sink);
    this.live.clear();
    this.stepHeld.clear();
    this.ahead.clear();
    this.forgetGroup();
    return changed;
  }

  /** Step-write: stretch the last group (and any key still down) by a cell
   * and advance. */
  tie(clock: RecordClock, sink: RecordSink): boolean {
    if (!this.stretch([...this.lastGroup, ...this.stepHeld.values()], this.tieEnd(clock), sink)) return false;
    // With keys still down the group now owns the next cell as well.
    if (this.groupStart === this._cursor) this.groupStart = this._cursor + clock.cell;
    this.setCursor(this._cursor + clock.cell, clock);
    return true;
  }

  /**
   * REPLACE guard: should the sweep spare this note? Yes while its key is
   * down, and once for a note written ahead of the playhead.
   */
  spares(id: number, start: number): boolean {
    if (this.ahead.get(id) === start) {
      this.ahead.delete(id);
      return true;
    }
    for (const held of this.live.values()) if (held.id === id && held.start === start) return true;
    return false;
  }

  // --- Live record ---

  private liveOn(
    note: number,
    pitch: number,
    velocity: number,
    ms: number,
    clock: RecordClock,
    sink: RecordSink,
    lastReport: number
  ): boolean {
    const again = this.live.get(note);
    if (again) this.closeLive(again, ms, clock, sink);
    this.live.delete(note);

    const start = (Math.round(clock.tickAt(ms) / clock.cell) * clock.cell) % clock.patternTicks;
    const id = sink.add(start, clock.cell, pitch, velocity);
    if (id < 0) return false;
    this.live.set(note, { id, start, pitch, onMs: ms });

    // The sweep that rode the last report covered [report, report + 16th);
    // anything further on is still in front of it.
    const distance = (start - lastReport + clock.patternTicks) % clock.patternTicks;
    if (lastReport < 0 || (distance >= REPORT_TICKS && distance < clock.patternTicks / 2)) {
      this.ahead.set(id, start);
    } else {
      this.ahead.delete(id);
    }
    return true;
  }

  private closeLive(held: LiveNote, ms: number, clock: RecordClock, sink: RecordSink): void {
    const ticks = Math.max(0, ms - held.onMs) / clock.msPerTick;
    const length = Math.max(clock.cell, Math.round(ticks / clock.cell) * clock.cell);
    sink.setLength(held, Math.min(length, clock.patternTicks - held.start));
  }

  // --- Step-write ---

  private stepOn(
    note: number,
    pitch: number,
    velocity: number,
    ms: number,
    clock: RecordClock,
    sink: RecordSink
  ): boolean {
    const joins = this.groupStart >= 0 && this.lastGroup.length > 0 && ms - this.groupMs <= STRUM_TOLERANCE_MS;
    if (!joins) {
      if (this.stepHeld.size > 0) {
        this.setCursor(this._cursor + clock.cell, clock);
        this.stretch([...this.stepHeld.values()], this._cursor + clock.cell, sink);
      }
      this.lastGroup = [];
      this.groupStart = this._cursor;
      this.groupMs = ms;
    }

    const start = joins ? this.lastGroup[0].start : this._cursor;
    const id = sink.add(start, clock.cell, pitch, velocity);
    if (id < 0) return false;
    const written = { id, start, pitch, end: start + clock.cell };
    this.stepHeld.set(note, written);
    this.lastGroup = [...this.lastGroup.filter((n) => n.pitch !== pitch), written];
    return true;
  }

  /** Where the last group ends after one more cell: past the cursor cell. */
  private tieEnd(clock: RecordClock): number {
    // Keys up, the cursor already stands on the cell to fill; keys down, it
    // still stands on the group's own last cell.
    const cell = this.groupStart === this._cursor ? this._cursor + clock.cell : this._cursor;
    return cell + clock.cell;
  }

  /** Extends notes to end at `end`; false when none of them could grow — the
   * cursor has wrapped past the loop, there is nothing left to hold into. */
  private stretch(notes: readonly StepNote[], end: number, sink: RecordSink): boolean {
    let grew = false;
    for (const note of notes) {
      if (end <= note.end || sink.setLength(note, end - note.start) !== end - note.start) continue;
      note.end = end;
      grew = true;
    }
    return grew;
  }

  private forgetGroup(): void {
    this.lastGroup = [];
    this.groupStart = -1;
  }
}
