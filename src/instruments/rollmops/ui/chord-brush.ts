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

import { QUALITY_INTERVALS } from "../../dischord/chords";
import { NOTE_MAX, NOTE_MIN, RollNote, Voicing } from "../types";
import { ScaleContext, clampPitch, degreeOf, pitchOfDegree, snapDown } from "./scale";

/**
 * The CHORD brush: what one press stamps. Edit-time only — the result is a
 * list of plain pitches, and the pattern never remembers it was a chord.
 */
export interface ChordBrushOptions extends ScaleContext {
  snap: boolean;
  /** Index into dischord's QUALITY_NAMES; 0 = DIA, the scale's own stack. */
  quality: number;
  /** DIA stack height, 3-5. */
  voices: number;
  voicing: Voicing;
}

/** Root position on the pressed row, ascending. */
export function rootPositionChord(pitch: number, opts: ChordBrushOptions): number[] {
  const shape = QUALITY_INTERVALS[opts.quality];
  if (shape) {
    const root = opts.snap ? snapDown(pitch, opts) : clampPitch(pitch);
    return shape.map((interval) => root + interval);
  }
  // A diatonic stack only exists on a scale tone, SNAP or not.
  const degree = degreeOf(snapDown(pitch, opts), opts);
  return Array.from({ length: opts.voices }, (_, k) => pitchOfDegree(degree + 2 * k, opts));
}

/**
 * The inversion closest to `previous`: rotation k lifts the bottom k notes an
 * octave, and each candidate may also drop a whole octave. The cost is
 * dischord's `_applySmooth` — summed per-voice motion with both chords sorted
 * ascending, the first candidate winning ties — so the same progression
 * voices the same way in both devices.
 */
export function smoothVoicing(chord: readonly number[], previous: readonly number[]): number[] {
  if (previous.length === 0) return [...chord];
  const prev = [...previous].sort((a, b) => a - b);
  let best: number[] | null = null;
  let bestCost = Infinity;
  for (let k = 0; k < chord.length; k++) {
    for (const shift of [0, -12]) {
      const candidate = chord
        .map((p, i) => p + (i < k ? 12 : 0) + shift)
        .sort((a, b) => a - b);
      if (candidate[0] < NOTE_MIN || candidate[candidate.length - 1] > NOTE_MAX) continue;
      let cost = 0;
      const voices = Math.min(candidate.length, prev.length);
      for (let j = 0; j < voices; j++) cost += Math.abs(candidate[j] - prev[j]);
      if (cost < bestCost) {
        bestCost = cost;
        best = candidate;
      }
    }
  }
  return best ?? [...chord];
}

/**
 * The chord a new one at `tick` voices against: the latest group of two or
 * more notes sharing a start before it, wrapping to the pattern's last group
 * (a pattern loops, so the first chord follows the last). Empty = none.
 */
export function previousChord(notes: readonly RollNote[], tick: number): number[] {
  const groups = new Map<number, number[]>();
  for (const n of notes) {
    const group = groups.get(n.start);
    if (group) group.push(n.pitch);
    else groups.set(n.start, [n.pitch]);
  }
  let before = -1;
  let last = -1;
  for (const [start, pitches] of groups) {
    if (pitches.length < 2) continue;
    if (start < tick && start > before) before = start;
    if (start > last) last = start;
  }
  const at = before >= 0 ? before : last;
  return at >= 0 ? groups.get(at)!.sort((a, b) => a - b) : [];
}

/** The pitches one press of the CHORD brush lays down, ascending and inside
 * the roll's range (a chord that would leave it folds by whole octaves). */
export function brushChord(
  pitch: number,
  tick: number,
  notes: readonly RollNote[],
  opts: ChordBrushOptions
): number[] {
  let chord = rootPositionChord(pitch, opts);
  while (chord[chord.length - 1] > NOTE_MAX) chord = chord.map((p) => p - 12);
  while (chord[0] < NOTE_MIN) chord = chord.map((p) => p + 12);
  return opts.voicing === Voicing.SMOOTH ? smoothVoicing(chord, previousChord(notes, tick)) : chord;
}
