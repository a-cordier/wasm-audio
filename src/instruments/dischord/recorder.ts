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
 * Near-simultaneous note-ons group into ONE chord: every on within this many
 * ms of the group's FIRST on joins it (and re-runs recognition over the
 * gathered notes), so a raked or sloppy chord never smears across steps.
 * Played spread/order deliberately does NOT write the STRUM knob — strum is
 * device-level feel, applied never recorded; this window merely absorbs it.
 */
export const STRUM_TOLERANCE_MS = 80;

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

/**
 * Writes the recognized chord for `notes` at `index`. Returns true when the
 * recognition was exact (bass on a scale tone, interval set in the
 * vocabulary) — false flags an approximated take for the UI to flash.
 */
export type ChordWriter = (index: number, notes: readonly number[], velocity: number) => boolean;
export type TieWriter = (index: number, tie: boolean) => void;

/** What a captured chord landed as. */
export interface RecordedChord {
  step: number;
  exact: boolean;
}

/**
 * Captures incoming notes into chord steps — sequels' PatternRecorder with a
 * recognition group in front. Ons within STRUM_TOLERANCE_MS of a group's
 * first on JOIN it and rewrite the SAME step (recognition converges as the
 * chord completes); a later on starts a new group.
 *
 * Stopped  -> step record: a group lands on the edit cursor, which advances
 *             once all held keys are released; a new group struck while the
 *             previous one is still HELD ties the previous step and takes the
 *             next — the slide/legato idiom, chorded (hold = tie).
 * Playing  -> live record: a group is quantized to the nearest step of the
 *             running clock, tying the previous step when its chord is still
 *             held into the next; a chord still held when the playhead
 *             enters the following step holds open — extendHold() ties the
 *             written step and writes the chord again on the entered one,
 *             exactly how the engine plays a sustain back.
 */
export class ChordRecorder {
  private held = new Set<number>();
  private wrote = false;
  private _cursor = 0;
  /** Last step written ahead of the playhead — the REPLACE sweep's guard. */
  private lastWriteStep = -1;
  /** The open capture group: notes gathered so far, first-on time, velocity
   * sum, and the step the group wrote (-1 = none). Survives key releases so
   * a fast staccato strum still converges on one step. */
  private group: number[] = [];
  private groupStartMs = 0;
  private groupVelSum = 0;
  private groupStep = -1;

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

  /** Drops held-key and group state — call when disarming or switching pattern. */
  reset(): void {
    this.held.clear();
    this.wrote = false;
    this.lastWriteStep = -1;
    this.group = [];
    this.groupStep = -1;
    this.groupVelSum = 0;
  }

  /**
   * REPLACE-mode guard: true (once) when `step` was just written ahead of
   * the playhead — the chord must survive the sweep that follows it.
   */
  consumeWrite(step: number): boolean {
    if (this.lastWriteStep !== step) return false;
    this.lastWriteStep = -1;
    return true;
  }

  /**
   * Records a note. Within the strum window it joins the open group and the
   * same step is re-recognized and rewritten; otherwise it opens a new group
   * on its own step. Returns where the take landed (and whether recognition
   * was exact), or null when the note was rejected.
   */
  noteOn(
    note: number,
    velocity: number,
    timestamp: number,
    clock: RecordClock,
    write: ChordWriter,
    setTie: TieWriter
  ): RecordedChord | null {
    if (note <= 0 || velocity <= 0 || clock.length <= 0) return null;
    const now = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : performance.now();

    if (this.group.length > 0 && this.groupStep >= 0 && now - this.groupStartMs <= STRUM_TOLERANCE_MS) {
      this.held.add(note);
      if (!this.group.includes(note)) {
        this.group.push(note);
        this.groupVelSum += velocity;
      }
      const exact = write(this.groupStep, this.group, this.groupVelocity());
      this.wrote = true;
      this.markWrite(this.groupStep, clock);
      return { step: this.groupStep, exact };
    }

    let target: number;
    if (clock.playing) {
      target = this.quantize(now, clock);
      // Struck ahead of the boundary while the previous chord still sounds:
      // the playhead will find the new chord there, so extendHold() has
      // nothing to extend. Late, it has already tied them.
      const next = this.groupStep >= 0 ? (this.groupStep + 1) % clock.length : -1;
      if (target >= 0 && target === next && target !== this.groupStep && this.groupSounding()) {
        setTie(this.groupStep, true);
      }
    } else {
      // Legato = previous group's keys still down when the new one lands: the
      // previous chord holds open into this one — its step gets the TIE and
      // the new chord claims the NEXT step (sequels' slide run, chorded).
      if (this.held.size > 0 && this.wrote && this.groupStep >= 0) {
        setTie(this.groupStep, true);
        this.moveCursor(1, clock.length);
      }
      target = this._cursor;
    }
    if (target < 0) return null;

    this.group = [note];
    this.groupStartMs = now;
    this.groupVelSum = velocity;
    this.groupStep = target;

    const exact = write(target, this.group, velocity);
    this.held.add(note);
    this.wrote = true;
    this.markWrite(target, clock);
    return { step: target, exact };
  }

  /** Sets the REPLACE guard. Late, the playhead has already swept this step:
   * a mark would only be consumed by the NEXT pass, and spare the chord there
   * too. */
  private markWrite(step: number, clock: RecordClock): void {
    if (!clock.playing || step !== clock.currentStep) this.lastWriteStep = step;
  }

  /**
   * The step a TIE lands on: the cursor, holding the step before it. While a
   * key is down the cursor still sits on the step that chord wrote, so the
   * tie lands on the one after and lengthens it.
   */
  tieTarget(length: number): number {
    const onHeldStep = this.held.size > 0 && this.groupStep === this._cursor;
    return onHeldStep ? (this._cursor + 1) % length : this._cursor;
  }

  /** A TIE was written at `step`: a legato chord is tied on from there. */
  tied(step: number, length: number): void {
    this.groupStep = step;
    this.moveCursor(1, length);
  }

  /** Advances the edit cursor once the last held key is released. */
  noteOff(note: number, clock: RecordClock): void {
    if (!this.held.delete(note)) return;
    if (this.held.size > 0 || clock.playing || !this.wrote) return;

    this.wrote = false;
    this.moveCursor(1, clock.length);
  }

  /**
   * Playing, a chord still held when the playhead enters the step AFTER the
   * one it wrote is a sustain: the written step gets the TIE (held open — the
   * engine's common-tone legato) and the chord is written again on the
   * entered step, exactly how it will play back. Ride the position event,
   * BEFORE the replace sweep (the fresh write must survive it). Forward
   * motion only — under REV/RND directions ties simply don't extend, the
   * same assumption quantize makes.
   */
  extendHold(step: number, clock: RecordClock, write: ChordWriter, setTie: TieWriter): RecordedChord | null {
    if (!clock.playing || clock.length <= 0 || step < 0) return null;
    if (this.groupStep < 0 || this.group.length === 0) return null;
    if (step !== (this.groupStep + 1) % clock.length) return null;
    if (!this.groupSounding()) return null;

    setTie(this.groupStep, true);
    const exact = write(step, this.group, this.groupVelocity());
    this.groupStep = step;
    this.lastWriteStep = step;
    return { step, exact };
  }

  /** True while any of the open group's notes is still held down. */
  private groupSounding(): boolean {
    for (const note of this.group) if (this.held.has(note)) return true;
    return false;
  }

  /** One chord, one velocity: the mean of the grouped strikes. */
  private groupVelocity(): number {
    return Math.max(1, Math.min(127, Math.round(this.groupVelSum / this.group.length)));
  }

  /**
   * Rounds to the nearest step against the step's audible onset — the epoch
   * is frame-derived (see RecordClock.stepOnsetMs), so quantization follows
   * the audio clock, not port-message arrival jitter.
   */
  private quantize(timestamp: number, clock: RecordClock): number {
    // The transport can report PLAYING before the worklet's first position
    // message lands. Falling back to the edit cursor keeps the take rather
    // than dropping it on the floor.
    if (clock.currentStep < 0) return this._cursor;

    const elapsed = timestamp - clock.stepOnsetMs;
    const ahead = elapsed > clock.stepMs / 2 ? 1 : 0;

    return (clock.currentStep + ahead) % clock.length;
  }
}
