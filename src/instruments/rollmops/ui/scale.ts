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

import { SCALE_INTERVALS } from "../../dischord/chords";
import { NOTE_MAX, NOTE_MIN } from "../types";

/**
 * Pitch arithmetic against KEY and SCALE. Every function answers inside the
 * roll's pitch range (NOTE_MIN..NOTE_MAX); the scales are the seven-tone
 * vocabulary shared with dischord, so a scale tone has a DEGREE — an integer
 * that counts scale tones — and moving "by one scale tone" is adding 1 to it.
 */
export interface ScaleContext {
  key: number;
  scale: number;
}

function intervals(ctx: ScaleContext): readonly number[] {
  return SCALE_INTERVALS[ctx.scale] ?? SCALE_INTERVALS[0];
}

export function clampPitch(pitch: number): number {
  return Math.max(NOTE_MIN, Math.min(NOTE_MAX, pitch));
}

export function isScaleTone(pitch: number, ctx: ScaleContext): boolean {
  return intervals(ctx).includes((((pitch - ctx.key) % 12) + 12) % 12);
}

export function isRoot(pitch: number, ctx: ScaleContext): boolean {
  return (((pitch - ctx.key) % 12) + 12) % 12 === 0;
}

/** The scale tone at or below `pitch` (above it only at the range's floor). */
export function snapDown(pitch: number, ctx: ScaleContext): number {
  let p = clampPitch(pitch);
  while (p >= NOTE_MIN && !isScaleTone(p, ctx)) p--;
  if (p >= NOTE_MIN) return p;
  p = NOTE_MIN;
  while (!isScaleTone(p, ctx)) p++;
  return p;
}

/** The closest scale tone; a tie goes down. */
export function snapNearest(pitch: number, ctx: ScaleContext): number {
  const p = clampPitch(pitch);
  for (let d = 0; d < 12; d++) {
    if (p - d >= NOTE_MIN && isScaleTone(p - d, ctx)) return p - d;
    if (p + d <= NOTE_MAX && isScaleTone(p + d, ctx)) return p + d;
  }
  return p;
}

/** Position on the scale's ladder. `tone` must be a scale tone. */
export function degreeOf(tone: number, ctx: ScaleContext): number {
  const rel = tone - ctx.key;
  const octave = Math.floor(rel / 12);
  return octave * 7 + intervals(ctx).indexOf(rel - octave * 12);
}

/** Inverse of degreeOf. Not range-clamped: callers check the range. */
export function pitchOfDegree(degree: number, ctx: ScaleContext): number {
  const octave = Math.floor(degree / 7);
  return ctx.key + octave * 12 + intervals(ctx)[degree - octave * 7];
}
