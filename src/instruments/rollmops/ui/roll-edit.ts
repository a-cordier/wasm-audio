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

import { NOTE_MAX, NOTE_MIN, NoteInput, RollNote } from "../types";
import {
  ScaleContext,
  clampPitch,
  degreeOf,
  isScaleTone,
  pitchOfDegree,
  snapDown,
  snapNearest,
} from "./scale";

/**
 * Edits on groups of notes, as pure functions: each returns the edited notes
 * (ids kept) and leaves its input alone. A group that meets an edge stops as
 * a whole, so its shape survives the gesture.
 */

/** Cell start at or before a tick. */
export function floorToGrid(tick: number, grid: number): number {
  return Math.floor(tick / grid) * grid;
}

/** Shift in time, held inside the pattern. */
export function shiftNotes(notes: readonly RollNote[], ticks: number, patternTicks: number): RollNote[] {
  if (notes.length === 0) return [];
  const first = Math.min(...notes.map((n) => n.start));
  const last = Math.max(...notes.map((n) => n.start + n.length));
  const by = Math.max(-first, Math.min(patternTicks - last, ticks));
  return notes.map((n) => ({ ...n, start: n.start + by }));
}

/** Chromatic transposition, held inside the pitch range. */
export function transposeNotes(notes: readonly RollNote[], semitones: number): RollNote[] {
  if (notes.length === 0) return [];
  const low = Math.min(...notes.map((n) => n.pitch));
  const high = Math.max(...notes.map((n) => n.pitch));
  const by = Math.max(NOTE_MIN - low, Math.min(NOTE_MAX - high, semitones));
  return notes.map((n) => ({ ...n, pitch: n.pitch + by }));
}

/** One scale tone up or down (↑/↓ under SNAP). A note between tones moves to
 * the next one in that direction. The group holds still at the range's edge. */
export function stepInScale(notes: readonly RollNote[], direction: 1 | -1, ctx: ScaleContext): RollNote[] {
  const moved = notes.map((n) => {
    let pitch = n.pitch + direction;
    while (!isScaleTone(pitch, ctx)) pitch += direction;
    return { ...n, pitch };
  });
  return moved.every((n) => n.pitch >= NOTE_MIN && n.pitch <= NOTE_MAX) ? moved : notes.map((n) => ({ ...n }));
}

/**
 * The pitch half of a body drag. Without SNAP the group transposes by rows.
 * With it, the grabbed note lands on the scale tone nearest the pointer and
 * the others follow by the same number of scale tones, so a dragged chord
 * stays in key. A drag back to the row it started on restores every pitch.
 */
export function dragPitches(
  notes: readonly RollNote[],
  grabbedId: number,
  rows: number,
  snap: boolean,
  ctx: ScaleContext
): RollNote[] {
  if (rows === 0) return notes.map((n) => ({ ...n }));
  const grabbed = notes.find((n) => n.id === grabbedId);
  if (!snap || !grabbed) return transposeNotes(notes, rows);

  const target = snapNearest(clampPitch(grabbed.pitch + rows), ctx);
  let steps = degreeOf(target, ctx) - degreeOf(snapDown(grabbed.pitch, ctx), ctx);
  const others = notes.filter((n) => n.id !== grabbedId);
  const land = (n: RollNote, by: number) => pitchOfDegree(degreeOf(snapDown(n.pitch, ctx), ctx) + by, ctx);
  let held = false;
  while (steps !== 0 && others.some((n) => land(n, steps) < NOTE_MIN || land(n, steps) > NOTE_MAX)) {
    steps -= Math.sign(steps);
    held = true;
  }
  return notes.map((n) => {
    if (n.id === grabbedId) return { ...n, pitch: held ? (steps === 0 ? n.pitch : land(n, steps)) : target };
    return { ...n, pitch: steps === 0 ? n.pitch : land(n, steps) };
  });
}

/**
 * Right-edge drag. The grabbed note's end lands on the grid line nearest
 * `endTick` and the others change length by the same amount. No note gets
 * shorter than one cell (or than it already was), passes the pattern's end,
 * or runs over the next note of the group on its own pitch.
 */
export function resizeNotes(
  notes: readonly RollNote[],
  grabbedId: number,
  endTick: number,
  grid: number,
  patternTicks: number
): RollNote[] {
  const grabbed = notes.find((n) => n.id === grabbedId);
  if (!grabbed) return notes.map((n) => ({ ...n }));
  const end = Math.round(endTick / grid) * grid;
  const by = Math.max(end - grabbed.start, Math.min(grid, grabbed.length)) - grabbed.length;
  return notes.map((n) => {
    let limit = patternTicks;
    for (const other of notes) {
      if (other.pitch === n.pitch && other.start > n.start) limit = Math.min(limit, other.start);
    }
    const length = Math.max(n.length + by, Math.min(grid, n.length));
    return { ...n, length: Math.min(length, limit - n.start) };
  });
}

/** Clip content relative to its earliest note. */
export function toClip(notes: readonly RollNote[]): NoteInput[] {
  if (notes.length === 0) return [];
  const first = Math.min(...notes.map((n) => n.start));
  return notes.map(({ start, length, pitch, velocity, chance }) => ({
    start: start - first,
    length,
    pitch,
    velocity,
    chance,
  }));
}

/** Clip placed with its earliest note at `at`; what starts past the pattern's
 * end is dropped, what crosses it is clipped. */
export function placeClip(clip: readonly NoteInput[], at: number, patternTicks: number): NoteInput[] {
  return clip
    .map((n) => ({ ...n, start: n.start + at }))
    .filter((n) => n.start < patternTicks)
    .map((n) => ({ ...n, length: Math.min(n.length, patternTicks - n.start) }));
}
