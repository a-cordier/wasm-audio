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
  /** Grid index (steps since the pattern origin) the worklet last reported
   * (-1 when idle). Unwrapped — lanes derive their own polymetric steps. */
  currentGrid: number;
  /**
   * performance.now()-comparable ms at which that grid step became AUDIBLE —
   * derived from the onset frame the worklet posts (mapped through
   * getOutputTimestamp), falling back to message arrival when absent.
   */
  stepOnsetMs: number;
  /** Duration of one step in ms, derived from bpm and subdivision. */
  stepMs: number;
  /** Step count of the pattern being recorded into (the edit cursor's cycle;
   * each lane mods the target grid by its OWN length). */
  length: number;
}

export type HitWriter = (lane: number, step: number, velocity: number) => void;

/** Where a recorded hit landed. */
export interface RecordedHit {
  lane: number;
  step: number;
}

/**
 * Captures incoming drum hits into a pattern — sequels' PatternRecorder in
 * its multi-lane form. The grid is polyphonic across lanes, so there is no
 * slide/next-step legato: every hit struck while other pads are HELD lands
 * on the SAME cursor column, and the cursor advances once every key lifts
 * (press kick+snare together = one step; lift; the next hits take the next).
 *
 * Stopped  -> step record: hits land on the edit cursor, each lane at
 *             cursor mod its own length (polymeter honored).
 * Playing  -> live record: each hit is quantized to the nearest GRID step of
 *             the running clock, then mapped per lane the same way.
 */
export class DrumRecorder {
  private held = new Set<number>();
  private wrote = false;
  private _cursor = 0;
  /** lane -> lane-step written ahead of the playhead — the REPLACE sweep's guard. */
  private lastWrites = new Map<number, number>();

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
    this.lastWrites.clear();
  }

  /**
   * REPLACE-mode guard: true (once) when `step` on `lane` was just written
   * ahead of the playhead — the hit must survive the sweep that follows it.
   */
  consumeWrite(lane: number, step: number): boolean {
    if (this.lastWrites.get(lane) !== step) return false;
    this.lastWrites.delete(lane);
    return true;
  }

  /** Tracks a note that maps to no lane: nothing is written, but the edit
   * cursor must still wait for the whole hand to lift before advancing. */
  hold(note: number): void {
    this.held.add(note);
  }

  /**
   * Records a hit on `lane`, whose own cycle is `laneLength` steps. Returns
   * the step it landed on, or null when the hit was rejected.
   */
  noteOn(
    lane: number,
    laneLength: number,
    note: number,
    velocity: number,
    timestamp: number,
    clock: RecordClock,
    write: HitWriter
  ): RecordedHit | null {
    if (lane < 0 || laneLength <= 0 || velocity <= 0 || clock.length <= 0) return null;

    const grid = clock.playing ? this.quantize(timestamp, clock) : this._cursor;
    if (grid < 0) return null;
    const step = grid % laneLength;

    write(lane, step, velocity);
    this.held.add(note);
    this.wrote = true;
    // Late, the playhead has already swept this step: a mark would only be
    // consumed by the lane's NEXT pass, and spare the hit there too.
    if (!clock.playing || grid !== clock.currentGrid) this.lastWrites.set(lane, step);
    return { lane, step };
  }

  /** Advances the edit cursor once the last held key is released. */
  noteOff(note: number, clock: RecordClock): void {
    if (!this.held.delete(note)) return;
    if (this.held.size > 0 || clock.playing || !this.wrote) return;

    this.wrote = false;
    this.moveCursor(1, clock.length);
  }

  /**
   * Rounds to the nearest GRID step against the step's audible onset — the
   * epoch is frame-derived (see RecordClock.stepOnsetMs), so quantization
   * follows the audio clock, not port-message arrival jitter. The caller
   * mods the result by each lane's own length.
   */
  private quantize(timestamp: number, clock: RecordClock): number {
    // The transport can report PLAYING before the worklet's first position
    // message lands. Falling back to the edit cursor keeps the hit rather
    // than dropping it on the floor.
    if (clock.currentGrid < 0) return this._cursor;

    const now = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : performance.now();
    const elapsed = now - clock.stepOnsetMs;
    const ahead = elapsed > clock.stepMs / 2 ? 1 : 0;

    return clock.currentGrid + ahead;
  }
}
