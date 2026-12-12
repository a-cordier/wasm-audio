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

/** Snapshot of the running clock, as the main thread understands it. */
export interface RecordClock {
  playing: boolean;
  /** Step the worklet last reported (-1 when idle). */
  currentStep: number;
  /**
   * performance.now()-comparable ms at which that step became AUDIBLE —
   * derived from the onset frame the worklet posts (mapped through
   * getOutputTimestamp), falling back to message arrival when absent.
   */
  stepOnsetMs: number;
  /** Duration of one step in ms, derived from bpm and subdivision. */
  stepMs: number;
  /** Step count of the pattern being recorded into. */
  length: number;
}

export type StepWriter = (index: number, note: number, velocity: number, slide: boolean) => void;

/** What a recorded note-on landed as. */
export interface RecordedStep {
  step: number;
  slide: boolean;
}

/**
 * Captures incoming notes into a pattern.
 *
 * Stopped  -> step record: a lone note lands on the edit cursor, which
 *             advances once all held keys are released; a note played while
 *             another is HELD takes the next step with slide on — legato
 *             writes a 303-style slide run. (The grid is mono — one note
 *             per step — so chords were never representable anyway.)
 * Playing  -> live record: each note is quantized to the nearest step of the
 *             running clock; legato overlap records the slide bit, exactly
 *             how the engine plays it back.
 */
export class PatternRecorder {
  private held = new Set<number>();
  private wrote = false;
  private _cursor = 0;
  /** Last written step — the REPLACE sweep's "just recorded" guard. */
  private lastWriteStep = -1;

  get cursor(): number {
    return this._cursor;
  }

  setCursor(index: number, length: number): void {
    if (length <= 0) return;
    this._cursor = ((index % length) + length) % length;
  }

  moveCursor(delta: number, length: number): void {
    this.setCursor(this._cursor + delta, length);
  }

  /** Drops held-key state — call when disarming or switching pattern. */
  reset(): void {
    this.held.clear();
    this.wrote = false;
    this.lastWriteStep = -1;
  }

  /**
   * REPLACE-mode guard: true (once) when `step` was just written — a note
   * quantized ahead of the playhead must survive the sweep that follows it.
   */
  consumeWrite(step: number): boolean {
    if (this.lastWriteStep !== step) return false;
    this.lastWriteStep = -1;
    return true;
  }

  /**
   * Records a note. Returns the step it landed on (with its slide flag), or
   * null when the note was rejected (note 0 is the pattern buffer's "step
   * off" marker).
   */
  noteOn(
    note: number,
    velocity: number,
    timestamp: number,
    clock: RecordClock,
    write: StepWriter
  ): RecordedStep | null {
    if (note <= 0 || velocity <= 0 || clock.length <= 0) return null;

    // Legato = some other key is still down when this one lands; it records
    // the slide bit in both modes (and, stopped, claims the NEXT step).
    const slide = this.held.size > 0;

    let target: number;
    if (clock.playing) {
      target = this.quantize(timestamp, clock);
    } else {
      if (slide) this.moveCursor(1, clock.length);
      target = this._cursor;
    }
    if (target < 0) return null;

    write(target, note, velocity, slide);
    this.held.add(note);
    this.wrote = true;
    this.lastWriteStep = target;
    return { step: target, slide };
  }

  /** Advances the edit cursor once the last held key is released. */
  noteOff(note: number, clock: RecordClock): void {
    if (!this.held.delete(note)) return;
    if (this.held.size > 0 || clock.playing || !this.wrote) return;

    this.wrote = false;
    this.moveCursor(1, clock.length);
  }

  /**
   * Rounds to the nearest step against the step's audible onset — the epoch
   * is frame-derived (see RecordClock.stepOnsetMs), so quantization follows
   * the audio clock, not port-message arrival jitter.
   */
  private quantize(timestamp: number, clock: RecordClock): number {
    // The transport can report PLAYING before the worklet's first position
    // message lands. Falling back to the edit cursor keeps the note rather
    // than dropping it on the floor.
    if (clock.currentStep < 0) return this._cursor;

    const now = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : performance.now();
    const elapsed = now - clock.stepOnsetMs;
    const ahead = elapsed > clock.stepMs / 2 ? 1 : 0;

    return (clock.currentStep + ahead) % clock.length;
  }
}
