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

import { NOTE_MAX, NOTE_MIN, RollNote, TICKS_PER_BAR } from "../types";

/** Pitch rows on screen. */
export const ROLL_ROWS = 30;

/** Grab width of a note's right edge, px at SIZE 100. */
export const EDGE_PX = 5;

/** The canvas layout and the slice of the pattern it shows, in CSS px. */
export interface RollView {
  width: number;
  keyWidth: number;
  rowHeight: number;
  /** Top of the velocity lane (the rows start at y = 0). */
  velTop: number;
  velHeight: number;
  /** Size factor against SIZE 100, for handles and type. */
  scale: number;
  originTick: number;
  viewTicks: number;
  /** Pitch of the bottom row. */
  lowPitch: number;
}

export type RollZone = "keys" | "grid" | "vel" | "none";

export function rowsHeight(v: RollView): number {
  return v.rowHeight * ROLL_ROWS;
}

export function tickToX(v: RollView, tick: number): number {
  return v.keyWidth + ((tick - v.originTick) * (v.width - v.keyWidth)) / v.viewTicks;
}

/** Fractional tick under x. */
export function xToTick(v: RollView, x: number): number {
  return v.originTick + ((x - v.keyWidth) * v.viewTicks) / (v.width - v.keyWidth);
}

/** Top edge of a pitch's row. */
export function pitchToY(v: RollView, pitch: number): number {
  return (v.lowPitch + ROLL_ROWS - 1 - pitch) * v.rowHeight;
}

/** Pitch of the row under y — unclamped, so a drag may leave the window. */
export function yToPitch(v: RollView, y: number): number {
  return v.lowPitch + ROLL_ROWS - 1 - Math.floor(y / v.rowHeight);
}

export function zoneAt(v: RollView, x: number, y: number): RollZone {
  if (x < 0 || y < 0 || x > v.width) return "none";
  if (y < rowsHeight(v)) return x < v.keyWidth ? "keys" : "grid";
  if (y >= v.velTop && y <= v.velTop + v.velHeight && x >= v.keyWidth) return "vel";
  return "none";
}

export interface NoteHit {
  note: RollNote;
  part: "body" | "edge";
}

/** The note under the pointer; a later note wins, as it is drawn on top. The
 * edge handle never eats more than a third of a short note. */
export function hitNote(v: RollView, notes: readonly RollNote[], x: number, y: number): NoteHit | null {
  const pitch = yToPitch(v, y);
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    if (note.pitch !== pitch) continue;
    const x0 = tickToX(v, note.start);
    const x1 = tickToX(v, note.start + note.length);
    if (x < x0 || x >= x1) continue;
    const handle = Math.min(EDGE_PX * v.scale, (x1 - x0) / 3);
    return { note, part: x >= x1 - handle ? "edge" : "body" };
  }
  return null;
}

/** Start tick of the velocity stem nearest to x, or -1 out of reach. */
export function hitStem(v: RollView, notes: readonly RollNote[], x: number): number {
  let best = -1;
  let bestDistance = 6 * v.scale;
  for (const note of notes) {
    if (note.start < v.originTick || note.start >= v.originTick + v.viewTicks) continue;
    const distance = Math.abs(tickToX(v, note.start) - x);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = note.start;
    }
  }
  return best;
}

/** Notes touching a marquee given by two corners, in ticks and pitches. */
export function notesInMarquee(
  notes: readonly RollNote[],
  tickA: number,
  pitchA: number,
  tickB: number,
  pitchB: number
): RollNote[] {
  const t0 = Math.min(tickA, tickB);
  const t1 = Math.max(tickA, tickB);
  const p0 = Math.min(pitchA, pitchB);
  const p1 = Math.max(pitchA, pitchB);
  return notes.filter(
    (n) => n.pitch >= p0 && n.pitch <= p1 && n.start <= t1 && n.start + n.length > t0
  );
}

// --- The window onto the pattern ---

export function clampLowPitch(low: number): number {
  return Math.max(NOTE_MIN, Math.min(NOTE_MAX - ROLL_ROWS + 1, Math.round(low)));
}

/** Bottom row that centres the window on the notes, or null for none. */
export function centredLowPitch(notes: readonly RollNote[]): number | null {
  if (notes.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const n of notes) {
    min = Math.min(min, n.pitch);
    max = Math.max(max, n.pitch);
  }
  return clampLowPitch((min + max + 1 - ROLL_ROWS) / 2);
}

export function pageCount(bars: number, viewBars: number): number {
  return Math.ceil(bars / Math.min(bars, viewBars));
}

/** First bar of a page. The last page backs up to end with the pattern, so
 * three bars viewed by two page as 1-2 then 2-3 and never show dead space. */
export function pageStartBar(page: number, bars: number, viewBars: number): number {
  return Math.max(0, Math.min(page * viewBars, bars - viewBars));
}

export function pageOfTick(tick: number, bars: number, viewBars: number): number {
  const page = Math.floor(tick / TICKS_PER_BAR / Math.min(bars, viewBars));
  return Math.max(0, Math.min(pageCount(bars, viewBars) - 1, page));
}
