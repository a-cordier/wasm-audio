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

/**
 * U8 — the pattern fluency grammar, shared by every step grid (sequels,
 * rudiment, dischord, MOTION's step lane):
 *
 *   Shift+drag / Shift+click   select a range of steps
 *   vertical drag on a pad     velocity (Shift = fine, the U7 modifier)
 *   Alt+←/→                    rotate the pattern (polymeter lanes per lane)
 *   ↑/↓                        velocity of the selected steps (Shift = fine)
 *   Ctrl/Cmd+C / V             copy/paste — selection if one exists, else
 *                              the whole pattern; feel data travels
 *
 * This module holds the shared pieces: range math, the drag classifier
 * (click vs select vs velocity), the velocity-drag law, and the typed
 * clipboard. Grids keep their own wiring — their events and data differ.
 */

/** An inclusive step range; start <= end always (normalize on the way in). */
export interface StepRange {
  start: number;
  end: number;
}

export function normalizedRange(a: number, b: number): StepRange {
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

export function inRange(range: StepRange | null, index: number): boolean {
  return range !== null && index >= range.start && index <= range.end;
}

/** Pixels of travel before a press commits to being a drag. */
export const DRAG_SLOP = 4;

export type DragAxis = "none" | "horizontal" | "vertical";

/** First axis past the slop wins and the gesture locks to it. */
export function classifyDrag(dx: number, dy: number, slop = DRAG_SLOP): DragAxis {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < slop && ay < slop) return "none";
  return ax >= ay ? "horizontal" : "vertical";
}

/**
 * The velocity-drag law: up = louder, 1 MIDI unit per pixel, Shift = the U7
 * fine modifier (×0.1). Anchored on the gesture's start so the pad never
 * jumps under the pointer.
 */
export function dragVelocity(startVelocity: number, startY: number, y: number, fine: boolean): number {
  const delta = (startY - y) * (fine ? 0.1 : 1);
  return Math.max(1, Math.min(127, Math.round(startVelocity + delta)));
}

/**
 * One clipboard per device kind, module-scoped: it survives pattern-slot
 * switches (paste across slots is the point) and spans every mounted
 * instance of the kind. Volatile by design — never persisted.
 */
export class PatternClipboard<T> {
  private data: T | null = null;

  set(data: T): void {
    this.data = data;
  }

  get(): T | null {
    return this.data;
  }

  get has(): boolean {
    return this.data !== null;
  }
}

/** Rotate helper for pattern writers: source index for slot i after a shift
 * of `delta` steps to the right (delta < 0 shifts left), over `length`. */
export function rotatedFrom(i: number, delta: number, length: number): number {
  return (((i - delta) % length) + length) % length;
}

/** Best-effort pointer capture: the pointer may already be gone (a lifted
 * pen, a synthetic event) — the gesture still works through the grid's own
 * move/up listeners, so a failed capture is never an error. */
export function capturePointer(el: Element, e: PointerEvent): void {
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    /* no active pointer to capture */
  }
}

export function releasePointer(el: Element, e: PointerEvent): void {
  try {
    el.releasePointerCapture(e.pointerId);
  } catch {
    /* nothing was captured */
  }
}
