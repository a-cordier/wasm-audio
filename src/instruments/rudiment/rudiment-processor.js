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
 * RUDIMENT (drum sequencer) AudioWorklet processor — the DISCHORD scheduler
 * with LANES instead of chords: every step boundary reads one velocity byte
 * per lane and fires every lane that has a hit, so a snare and a clap (or
 * the whole kit) land on the same frame.
 *
 * Produces no pattern audio — it advances a sample-accurate clock and emits
 * frame-stamped MIDI into a SharedArrayBuffer ring when step boundaries are
 * crossed. The only audio out is the metronome click.
 *
 * Polymeter: the scheduler counts a GRID index g (steps since the pattern's
 * origin); lane k plays step g mod its own length (0 = the pattern's STEPS).
 * A pattern switch rebases g, so every lane lands on its step 0 together.
 *
 * THE RING DISCIPLINE (a step is a burst of events, the ring is strict FIFO
 * and a future-stamped head blocks everything behind it):
 *   1. reserve room for the WHOLE burst before writing any of it — a
 *      half-written step is a stuck note on gated targets;
 *   2. stamps non-decreasing in write order, always;
 *   3. at EQUAL stamps, ons before offs — but only across DIFFERENT notes
 *      (the slide/legato idiom): a note's off must land strictly before that
 *      same note's next on, or a gated target kills the note just started.
 * With ratchets and per-lane HUMAN offsets the step's events interleave, so
 * the emission builds a sorted event list (stamp asc, on-before-off) and
 * writes it in order; per lane, a sub-hit's off is clamped strictly before
 * the lane's next sub-on, and dedupe keeps cross-lane notes distinct, which
 * makes the sort's tiebreak safe. Everything is clamped under hardLimit
 * (next onset − next step's worst-case early HUMAN shift − 1), so steps can
 * never cross. Re-prove ALL of this after ANY edit to the emission block.
 * Nothing is ever held (no ties), so stop, pause and mute have nothing to
 * release.
 *
 * Communication:
 *   Main → Worklet (MessagePort): __init_sab, __start, __stop, __pause,
 *     __resume, __pattern_at, __pattern_cancel, __mute, __dispose
 *   Worklet → Main (MessagePort): __position, __pattern_applied,
 *     __mute_applied
 *   Main → Worklet (SAB): config (Float32Array), patterns (Uint8Array)
 *   Worklet → Main (SAB): output MIDI ring buffer
 */

const RENDER_QUANTUM_FRAMES = 128;

// Lookahead for frame-stamped emission (see dischord-processor.js).
const LOOKAHEAD_FRAMES = Math.round(sampleRate * 0.024);

// Frame stamps wrap mod 2^24 so they survive the ring's Float32 slot exactly.
const FRAME_WRAP = 1 << 24;

// HUMAN offset ceiling (frames): ±8 ms at full throw, comfortably inside the
// lookahead's slack (24 ms minus the ~10 ms drain hop). A step-fraction cap
// (0.25·samplesPerStep) binds instead at fast subdivisions.
const HUMAN_CAP_FRAMES = Math.round(sampleRate * 0.008);

// ConfigParam indices (mirrors types.ts ConfigParam enum)
const BPM = 0;
const SUBDIVISION = 1;
const SWING = 2;
const GATE = 3;
const OUTPUT_CHANNEL = 4;
const ACTIVE_PATTERN = 5;
const SWITCH_MODE = 6;
const METRONOME = 7;
const LANE_NOTE_BASE = 8;
const LANE_MUTE_BASE = 24;
const HUMAN = 40;

const SWITCH_IMMEDIATE = 0;
const SWITCH_CYCLE = 1;

// MIDI status nibbles
const NOTE_ON = 0x09;
const NOTE_OFF = 0x08;

// Pattern buffer layout (mirrors types.ts)
const LANE_COUNT = 11;
const LANE_CAPACITY = 16;
const MAX_STEPS = 64;
const PATTERN_COUNT = 40;
const LANE_BYTES = MAX_STEPS;
const PATTERN_BYTES = LANE_CAPACITY * LANE_BYTES; // 1024
const LENGTHS_OFFSET = PATTERN_COUNT * PATTERN_BYTES; // 40960
const LANE_LENGTHS_OFFSET = LENGTHS_OFFSET + PATTERN_COUNT; // 41000
const RATCHET_OFFSET = LANE_LENGTHS_OFFSET + PATTERN_COUNT * LANE_CAPACITY; // 41640
const MAX_RATCHET = 16;

// Event-list capacity: LANE_CAPACITY hits × MAX_RATCHET sub-hits × (on+off).
// The rings downstream are sized for the same worst case — see
// MIDI_QUEUE_CAPACITY in midi/transport/ring-buffer.ts before raising it.
const MAX_EVENTS = LANE_CAPACITY * MAX_RATCHET * 2; // 512

// Metronome click
const BEATS_PER_BAR = 4;
const CLICK_SECONDS = 0.03;
const CLICK_DECAY = 14;
const CLICK_LEVEL = 0.3;
const CLICK_HZ = 1174;
const CLICK_ACCENT_HZ = 1760;

// Ring buffer layout
const MIDI_EVENT_SIZE = 4;
const HEADER_INTS = 2;
const HEADER_BYTES = HEADER_INTS * Int32Array.BYTES_PER_ELEMENT;

function mod(a, n) {
  return ((a % n) + n) % n;
}

class RudimentProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this._alive = true;
    this._running = false;
    this._lastReportedGrid = null;

    // Pattern selection. `_stepOrigin` rebases the grid so a pattern change
    // can hold its position (or land on step 0) without restarting the clock.
    this._activePattern = 0;
    this._pendingPattern = -1;
    this._stepOrigin = 0;

    // Song-mode addressing (the DISCHORD/sequels contract): frame-targeted
    // switch, worklet as single authority, `_targetedSwitch` suppressing the
    // per-block config check until the main thread's write catches up.
    this._muted = false;
    this._pendingPatternAt = -1;
    this._pendingPatternIndex = -1;
    this._pendingMuteAt = -1;
    this._pendingMuteVal = false;
    this._targetedSwitch = false;

    // Metronome click voice
    this._clickLeft = 0;
    this._clickTotal = 1;
    this._clickPhase = 0;
    this._clickOmega = 0;

    // Fractional grid position (audible clock), advanced per sample.
    this._stepPos = 0;
    // A device that joined a running master sounds nothing before this step.
    this._firstStep = 0;
    // The latest frame written to the ring (not wrapped).
    this._lastStamp = 0;
    this._currentGrid = null;

    // The SCHEDULING clock: the same position, LOOKAHEAD_FRAMES ahead.
    this._schedLastRawStep = -1;
    this._schedCurrentGrid = null;

    // Scheduled metronome clicks (tiny ring: beat period >> lookahead).
    this._clickQueueFrame = new Float64Array(4);
    this._clickQueueAccent = new Uint8Array(4);
    this._clickQueueRead = 0;
    this._clickQueueWrite = 0;

    // Armed start frame (mod 2^24); 0 = none.
    this._pendingStartFrame = 0;

    // Per-block lane config (read once per process() call, so one step never
    // mixes two versions of the kit map).
    this._blkNotes = new Int16Array(LANE_CAPACITY);
    this._blkMutes = new Uint8Array(LANE_CAPACITY);

    // Burst scratch (preallocated — process() stays allocation-free).
    this._burstNotes = new Int16Array(LANE_CAPACITY);
    this._burstVels = new Uint8Array(LANE_CAPACITY);
    this._burstRat = new Uint8Array(LANE_CAPACITY); // sub-hit count per hit
    this._burstHum = new Int16Array(LANE_CAPACITY); // HUMAN offset per hit

    // The step's event list, insertion-sorted by (stamp, on-before-off)
    // before writing — see the ring-discipline comment at the top.
    this._evStamp = new Float64Array(MAX_EVENTS);
    this._evNote = new Int16Array(MAX_EVENTS);
    this._evVel = new Uint8Array(MAX_EVENTS);
    this._evOn = new Uint8Array(MAX_EVENTS);

    // SAB views (set via __init_sab)
    this._configView = null;
    this._hitsView = null;
    this._lengthsView = null;
    this._laneLengthsView = null;
    this._ratchetView = null;
    this._ringHeads = null;
    this._ringData = null;
    this._ringCapacity = 0;

    // Per-instance xorshift32 (the leatherface idiom) — serves the per-lane
    // HUMAN timing roll.
    let s = ((Math.random() * 0xffffffff) | 0) || 0x9e3779b9;
    this._rng = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };

    this.port.onmessage = (e) => this._onMessage(e.data);
  }

  _onMessage(msg) {
    switch (msg.type) {
      case "__init_sab":
        this._configView = new Float32Array(msg.configBuffer);
        this._hitsView = new Uint8Array(msg.patternBuffer, 0, LENGTHS_OFFSET);
        this._lengthsView = new Uint8Array(msg.patternBuffer, LENGTHS_OFFSET, PATTERN_COUNT);
        this._laneLengthsView = new Uint8Array(msg.patternBuffer, LANE_LENGTHS_OFFSET, PATTERN_COUNT * LANE_CAPACITY);
        this._ratchetView = new Uint8Array(msg.patternBuffer, RATCHET_OFFSET, PATTERN_COUNT * PATTERN_BYTES);
        this._ringHeads = new Int32Array(msg.ringBuffer, 0, HEADER_INTS);
        this._ringData = new Float32Array(msg.ringBuffer, HEADER_BYTES);
        this._ringCapacity = (msg.ringBuffer.byteLength - HEADER_BYTES) / (MIDI_EVENT_SIZE * Float32Array.BYTES_PER_ELEMENT);
        break;
      case "__start":
        // Park the clock until the requested frame (0 = start immediately):
        // every synced sequencer receives the SAME frame from the master.
        this._pendingStartFrame = msg.startAtFrame > 0 ? msg.startAtFrame % FRAME_WRAP : 0;
        this._stepPos = 0;
        this._stepOrigin = 0;
        this._currentGrid = null;
        this._lastReportedGrid = null;
        this._schedLastRawStep = -1;
        this._schedCurrentGrid = null;
        this._clickQueueRead = 0;
        this._clickQueueWrite = 0;
        this._pendingPattern = -1;
        this._firstStep = 0;
        if (msg.join && this._configView) {
          this._joinTimeline(msg.join, msg.startAtFrame);
        } else {
          this._clearTargets();
          this._activePattern = this._configView ? Math.round(this._configView[ACTIVE_PATTERN]) : 0;
        }
        this._running = true;
        break;
      case "__pause":
        // Gated note-offs are already frame-stamped in the ring.
        this._running = false;
        break;
      case "__resume":
        this._running = true;
        break;
      case "__stop":
        this._running = false;
        this._pendingStartFrame = 0;
        // Targeted switches die with the timeline; the mute flag survives —
        // the song module owns re-applying or lifting it.
        this._clearTargets();
        // _clickLeft is NOT zeroed (the burst rings out instead of popping);
        // queued, not-yet-audible clicks are dropped.
        this._clickQueueRead = this._clickQueueWrite;
        this._currentGrid = null;
        this._lastReportedGrid = null;
        this.port.postMessage({ type: "__position", step: -1, grid: -1 });
        break;
      case "__pattern_at":
        this._pendingPatternIndex = msg.index;
        this._pendingPatternAt = msg.frame % FRAME_WRAP;
        this._targetedSwitch = true;
        this._pendingPattern = -1;
        break;
      case "__pattern_cancel":
        this._pendingPatternAt = -1;
        this._pendingPatternIndex = -1;
        break;
      case "__mute":
        if (msg.frame > 0) {
          this._pendingMuteAt = msg.frame % FRAME_WRAP;
          this._pendingMuteVal = !!msg.muted;
        } else {
          this._pendingMuteAt = -1;
          this._applyMute(!!msg.muted);
        }
        break;
      case "__dispose":
        this._running = false;
        this._alive = false;
        break;
    }
  }

  /**
   * Enters a timeline that is already running (SYNC pressed mid-play): the
   * clock stands where it would had this device started with the master, and
   * the first step to sound is the next one. What the ring still holds from
   * before comes first — it is strict FIFO, so a step due earlier than the last
   * stamp written would only be heard late.
   */
  _joinTimeline(join, startFrame) {
    const subdivision = this._configView[SUBDIVISION];
    const stepInc = ((this._configView[BPM] / 60) * subdivision) / sampleRate;
    this._stepPos = join.beat * subdivision;
    this._stepOrigin = Math.round(join.patternBeat * subdivision);

    if (this._pendingPatternAt >= 0) {
      // SONG's switch for this very bar (`patternBeat`) was still waiting.
      this._activePattern = this._pendingPatternIndex;
      this._pendingPatternAt = -1;
      this._pendingPatternIndex = -1;
      this.port.postMessage({ type: "__pattern_applied", index: this._activePattern });
    } else if (!this._targetedSwitch) {
      this._activePattern = Math.round(this._configView[ACTIVE_PATTERN]);
    }

    const early = Math.ceil((this._configView[HUMAN] / 100) * HUMAN_CAP_FRAMES);
    const busy = Math.max(0, this._lastStamp + early + 3 - startFrame);
    // A boundary less than a frame back is this one, off by rounding.
    this._firstStep = Math.ceil(this._stepPos + (busy - 1) * stepInc);
  }

  _clearTargets() {
    this._pendingPatternAt = -1;
    this._pendingPatternIndex = -1;
    this._pendingMuteAt = -1;
    this._targetedSwitch = false;
  }

  process(inputs, outputs) {
    if (!this._alive) return false;

    const out = outputs[0] && outputs[0][0];

    if (!this._running || !this._configView || !this._lengthsView) {
      if (out && this._clickLeft > 0) {
        for (let frame = 0; frame < RENDER_QUANTUM_FRAMES; frame++) {
          out[frame] = this._clickSample();
        }
      }
      return true;
    }

    const bpm = this._configView[BPM];
    const subdivision = this._configView[SUBDIVISION];
    const swing = this._configView[SWING] / 100;
    const gate = this._configView[GATE] / 100;
    const human = this._configView[HUMAN] / 100;
    const channel = Math.round(this._configView[OUTPUT_CHANNEL]) & 0x0f;
    const switchMode = Math.round(this._configView[SWITCH_MODE]);

    for (let lane = 0; lane < LANE_COUNT; lane++) {
      this._blkNotes[lane] = Math.round(this._configView[LANE_NOTE_BASE + lane]) & 0x7f;
      this._blkMutes[lane] = this._configView[LANE_MUTE_BASE + lane] === 1 ? 1 : 0;
    }

    const requested = Math.round(this._configView[ACTIVE_PATTERN]);
    if (this._targetedSwitch) {
      if (requested === this._activePattern) this._targetedSwitch = false;
      this._pendingPattern = -1;
    } else if (requested !== this._activePattern) {
      this._pendingPattern = requested;
    } else {
      this._pendingPattern = -1;
    }

    const stepsPerSecond = (bpm / 60) * subdivision;
    const samplesPerStep = sampleRate / stepsPerSecond;
    const stepInc = stepsPerSecond / sampleRate;

    const beatSteps = Math.max(1, Math.round(subdivision));
    const barSteps = beatSteps * BEATS_PER_BAR;

    for (let frame = 0; frame < RENDER_QUANTUM_FRAMES; frame++) {
      // Parked start: the scheduling clock pre-rolls through the countdown,
      // so the downbeat burst is already in flight, stamped ON the start frame.
      if (this._pendingStartFrame !== 0) {
        let d = (this._pendingStartFrame - ((currentFrame + frame) % FRAME_WRAP)) % FRAME_WRAP;
        if (d < -(1 << 23)) d += FRAME_WRAP;
        if (d > (1 << 23)) d -= FRAME_WRAP;
        if (d > 0) {
          this._serviceClickQueue(currentFrame + frame);
          if (out) out[frame] = this._clickSample();
          if (d <= LOOKAHEAD_FRAMES) {
            this._runScheduler(
              this._stepPos + (LOOKAHEAD_FRAMES - d) * stepInc, currentFrame + frame + LOOKAHEAD_FRAMES,
              samplesPerStep, swing, gate, human, channel, switchMode, beatSteps, barSteps
            );
          }
          continue;
        }
        this._pendingStartFrame = 0;
        // The start message came late: the grid stays where it was due.
        if (d < 0) this._stepPos -= d * stepInc;
      }

      this._serviceClickQueue(currentFrame + frame);
      if (out) out[frame] = this._clickSample();

      // ---- The SCHEDULING clock (audible clock + LOOKAHEAD_FRAMES) ----
      this._runScheduler(
        this._stepPos + LOOKAHEAD_FRAMES * stepInc,
        currentFrame + frame + LOOKAHEAD_FRAMES,
        samplesPerStep, swing, gate, human, channel, switchMode, beatSteps, barSteps
      );

      // ---- The AUDIBLE clock: position reports only ----
      const rawStep = Math.floor(this._stepPos);
      const grid = rawStep - this._stepOrigin;
      if (grid !== this._currentGrid && grid >= 0 && rawStep >= this._firstStep) {
        const isSwungStep = (rawStep % 2) === 1;
        if (!(isSwungStep && swing > 0 && (this._stepPos - rawStep) < swing * 0.5)) {
          this._currentGrid = grid;
          if (grid !== this._lastReportedGrid) {
            this._lastReportedGrid = grid;
            const steps = this._lengthsView[this._activePattern] || 1;
            // The step's audible onset frame rides along (unwrapped — this is
            // a port message, not a ring slot): capture quantizes against it.
            this.port.postMessage({ type: "__position", step: grid % steps, grid, frame: currentFrame + frame });
          }
        }
      }

      this._stepPos += stepInc;
    }

    return true;
  }

  /**
   * One tick of the scheduling clock at grid position `schedPos`, whose
   * crossing (if any) is audible at `onsetFrame`. Shared by the running loop
   * and the parked pre-roll before an armed start frame.
   */
  _runScheduler(schedPos, onsetFrame, samplesPerStep, swing, gate, human, channel, switchMode, beatSteps, barSteps) {
    const schedRaw = Math.floor(schedPos);
    if (schedRaw < this._firstStep) return;

    // Stamp the BOUNDARY's grid time, not this tick's position time, so a
    // late-detected crossing still lands on the exact grid frame.
    const boundaryOnset = Math.round(onsetFrame - (schedPos - schedRaw) * samplesPerStep);

    if (schedRaw !== this._schedLastRawStep) {
      this._applyTargeted(schedRaw, boundaryOnset);
      this._applyPendingPattern(schedRaw, switchMode);
      if (schedRaw % beatSteps === 0) {
        this._scheduleClick(boundaryOnset, schedRaw % barSteps === 0);
      }
      this._schedLastRawStep = schedRaw;
    }

    const grid = schedRaw - this._stepOrigin;
    if (grid < 0 || grid === this._schedCurrentGrid) return;

    // Swing on the scheduling clock: odd raw steps wait swing/2 of a step.
    const isSwungStep = (schedRaw % 2) === 1;
    if (isSwungStep && swing > 0 && (schedPos - schedRaw) < swing * 0.5) return;

    this._schedCurrentGrid = grid;
    const emitOnset = isSwungStep && swing > 0
      ? boundaryOnset + Math.round(swing * 0.5 * samplesPerStep)
      : boundaryOnset;

    if (this._muted) return; // song-mode mute: no note-ons, nothing held

    this._emitStep(grid, channel, emitOnset, boundaryOnset, schedRaw, samplesPerStep, swing, gate, human);
  }

  /**
   * Fires every lane with a hit at grid index `grid`: ratchet-expanded,
   * per-lane humanized. See the ring-discipline comment at
   * the top of the file — the sort and the clamps here are load-bearing.
   */
  _emitStep(grid, channel, emitOnset, boundaryOnset, schedRaw, samplesPerStep, swing, gate, human) {
    const pattern = this._activePattern;
    const patternLength = this._lengthsView[pattern] || 1;
    const hitsBase = pattern * PATTERN_BYTES;
    const laneLengthsBase = pattern * LANE_CAPACITY;

    // HUMAN: symmetric per-LANE stamp offsets, mean 0 — limbs drift
    // independently. maxOff doubles as the next step's worst-case early
    // shift in hardLimit below.
    const maxOff = human > 0
      ? Math.floor(human * Math.min(HUMAN_CAP_FRAMES, 0.25 * samplesPerStep))
      : 0;

    // A sub-slot must be ≥ 2 frames wide: each sub-hit needs its on and an
    // off STRICTLY before the same note's next on (rule 3). At 16 subs that
    // only binds at absurd tempi, but the clamp makes it a guarantee.
    const maxReps = samplesPerStep >= 2 * MAX_RATCHET
      ? MAX_RATCHET
      : Math.max(1, Math.floor(samplesPerStep / 2));

    // Collect the burst (mute → velocity → feel). Two lanes on the
    // same note (layering, or a kit map that doubles up) fire once at the
    // louder velocity — two ons for one note would retrigger a gated voice
    // and orphan an off; the louder hit's ratchet and HUMAN roll win with it.
    let n = 0;
    for (let lane = 0; lane < LANE_COUNT; lane++) {
      if (this._blkMutes[lane] === 1) continue;
      const laneLength = this._laneLengthsView[laneLengthsBase + lane] || patternLength;
      const cell = hitsBase + lane * LANE_BYTES + mod(grid, laneLength);
      const velocity = this._hitsView[cell] & 0x7f;
      if (velocity === 0) continue;
      const ratchetByte = this._ratchetView[cell];
      const reps = ratchetByte >= 2 ? (ratchetByte > maxReps ? maxReps : ratchetByte) : 1;
      const h = maxOff > 0 ? Math.round((this._rng() * 2 - 1) * maxOff) : 0;
      const note = this._blkNotes[lane];
      let k = 0;
      while (k < n && this._burstNotes[k] !== note) k++;
      if (k < n) {
        if (velocity > this._burstVels[k]) {
          this._burstVels[k] = velocity;
          this._burstRat[k] = reps;
          this._burstHum[k] = h;
        }
      } else {
        this._burstNotes[n] = note;
        this._burstVels[n] = velocity;
        this._burstRat[n] = reps;
        this._burstHum[n] = h;
        n++;
      }
    }
    if (n === 0) return;

    // Everything this step writes stays ≤ hardLimit: strictly before the
    // next step's earliest possible on (its swung-or-not onset minus ITS
    // worst-case early HUMAN shift). Cross-step monotonicity follows:
    // max(step n) < min(step n+1), whatever both steps roll.
    // Measured from this step's grid BOUNDARY, never from the scheduler
    // tick that detected it: the next boundary is exactly one step after
    // this one, however late the crossing was seen. An immediate start
    // detects step 0 a whole lookahead late (the scheduling clock is born
    // 24 ms ahead of the downbeat it stamps), and a tick-relative limit
    // then lands that much early — it used to cut the first step's last
    // ratchet subs. The extra frame covers the two boundaries' independent
    // rounding, keeping the inequality strict.
    const nextIsSwung = ((schedRaw + 1) % 2) === 1;
    const nextOnsetIn = samplesPerStep
      + (nextIsSwung && swing > 0 ? samplesPerStep * swing * 0.5 : 0);
    const hardLimit = boundaryOnset + Math.floor(nextOnsetIn) - 2 - maxOff;

    // Build the step's event list, insertion-sorted by (stamp asc, ON before
    // OFF). The equal-stamp tiebreak is safe because dedupe keeps cross-lane
    // notes distinct, and a lane's own off is clamped strictly before its
    // next sub-on — a same-note same-frame on/off cannot exist.
    const evStamp = this._evStamp;
    const evNote = this._evNote;
    const evVel = this._evVel;
    const evOn = this._evOn;
    let m = 0;
    for (let k = 0; k < n; k++) {
      const reps = this._burstRat[k];
      const note = this._burstNotes[k];
      const vel = this._burstVels[k];
      let base = emitOnset + this._burstHum[k];
      if (base > hardLimit - 1) base = hardLimit - 1; // degenerate guard
      // Each sub-hit is gated inside its own sub-slot.
      const gateLen = Math.max(1, Math.round((samplesPerStep / reps) * gate));
      for (let j = 0; j < reps; j++) {
        const onJ = base + Math.round((j * samplesPerStep) / reps);
        if (onJ > hardLimit - 1) break; // the tail no longer fits — drop it
        const nextSubOn = j < reps - 1
          ? base + Math.round(((j + 1) * samplesPerStep) / reps)
          : hardLimit + 1; // sentinel: the last sub-hit is bounded by hardLimit alone
        let offJ = onJ + gateLen;
        if (offJ > nextSubOn - 1) offJ = nextSubOn - 1;
        if (offJ > hardLimit) offJ = hardLimit;
        if (offJ <= onJ) offJ = onJ + 1;
        // Insert the on, then its off (two sorted inserts).
        let i = m - 1;
        while (i >= 0 && (evStamp[i] > onJ || (evStamp[i] === onJ && evOn[i] === 0))) {
          evStamp[i + 1] = evStamp[i];
          evNote[i + 1] = evNote[i];
          evVel[i + 1] = evVel[i];
          evOn[i + 1] = evOn[i];
          i--;
        }
        evStamp[i + 1] = onJ;
        evNote[i + 1] = note;
        evVel[i + 1] = vel;
        evOn[i + 1] = 1;
        m++;
        i = m - 1;
        while (i >= 0 && evStamp[i] > offJ) {
          evStamp[i + 1] = evStamp[i];
          evNote[i + 1] = evNote[i];
          evVel[i + 1] = evVel[i];
          evOn[i + 1] = evOn[i];
          i--;
        }
        evStamp[i + 1] = offJ;
        evNote[i + 1] = note;
        evVel[i + 1] = 0;
        evOn[i + 1] = 0;
        m++;
      }
    }
    if (m === 0) return;

    // Reserve the whole list or skip the step entirely, then write in order.
    if (this._ringFree() < m) return;
    for (let i = 0; i < m; i++) {
      this._enqueueMidi(evOn[i] === 1 ? NOTE_ON : NOTE_OFF, channel, evNote[i], evVel[i], evStamp[i]);
    }
  }

  /** Free slots in the output ring (capacity − 1 usable, SPSC). */
  _ringFree() {
    if (!this._ringHeads) return 0;
    const read = Atomics.load(this._ringHeads, 0);
    const write = Atomics.load(this._ringHeads, 1);
    return (read - write - 1 + this._ringCapacity) % this._ringCapacity;
  }

  /**
   * Fires frame-targeted pattern/mute changes (song mode) when the scheduling
   * clock reaches the first step boundary at or past the target frame; the
   * grid rebases so every lane's step 0 lands exactly there.
   */
  _applyTargeted(schedRaw, boundaryOnset) {
    if (this._pendingPatternAt >= 0 && this._frameDue(boundaryOnset, this._pendingPatternAt)) {
      this._stepOrigin = schedRaw;
      this._activePattern = this._pendingPatternIndex;
      this._pendingPatternAt = -1;
      this._pendingPatternIndex = -1;
      this._pendingPattern = -1;
      this._currentGrid = null;
      this._schedCurrentGrid = null;
      this.port.postMessage({ type: "__pattern_applied", index: this._activePattern });
    }
    if (this._pendingMuteAt >= 0 && this._frameDue(boundaryOnset, this._pendingMuteAt)) {
      const muted = this._pendingMuteVal;
      this._pendingMuteAt = -1;
      this._applyMute(muted);
    }
  }

  /** Signed wrap-fold distance (the __start idiom): due when target <= now. */
  _frameDue(nowFrame, target) {
    let d = (target - (nowFrame % FRAME_WRAP)) % FRAME_WRAP;
    if (d < -(1 << 23)) d += FRAME_WRAP;
    if (d > (1 << 23)) d -= FRAME_WRAP;
    return d <= 0;
  }

  _applyMute(muted) {
    // Nothing is held, so a mute needs no releases: frame-stamped offs
    // already in the ring flow out on their own.
    this._muted = muted;
    this.port.postMessage({ type: "__mute_applied", muted });
  }

  /**
   * Switches to the queued pattern, rebasing the grid so the clock keeps
   * running unbroken. IMMEDIATE holds the pattern position (step 0 when the
   * new pattern is too short); CYCLE waits for the running pattern's cycle
   * end. Lanes then derive their own positions from the rebased grid.
   */
  _applyPendingPattern(rawStep, switchMode) {
    if (this._pendingPattern < 0) return;

    const currentLength = this._lengthsView[this._activePattern] || 1;
    const enteringIndex = mod(rawStep - this._stepOrigin, currentLength);
    const atCycleEnd = enteringIndex === 0;

    if (switchMode !== SWITCH_IMMEDIATE && !atCycleEnd) return;

    const newLength = this._lengthsView[this._pendingPattern] || 1;
    const target = switchMode === SWITCH_CYCLE
      ? 0
      : (enteringIndex < newLength ? enteringIndex : 0);

    this._stepOrigin = rawStep - target;
    this._activePattern = this._pendingPattern;
    this._pendingPattern = -1;
    this._currentGrid = null;
    this._schedCurrentGrid = null;
  }

  /** Short decaying sine; the accent sits a fifth or so higher. */
  _triggerClick(accent) {
    if (!this._configView || this._configView[METRONOME] !== 1) return;
    this._clickTotal = Math.max(1, Math.round(sampleRate * CLICK_SECONDS));
    this._clickLeft = this._clickTotal;
    this._clickPhase = 0;
    this._clickOmega = (2 * Math.PI * (accent ? CLICK_ACCENT_HZ : CLICK_HZ)) / sampleRate;
  }

  _clickSample() {
    if (this._clickLeft <= 0) return 0;
    const t = 1 - this._clickLeft / this._clickTotal;
    const sample = Math.sin(this._clickPhase) * Math.exp(-t * CLICK_DECAY) * CLICK_LEVEL;
    this._clickPhase += this._clickOmega;
    this._clickLeft--;
    return sample;
  }

  _scheduleClick(frame, accent) {
    const next = (this._clickQueueWrite + 1) % this._clickQueueFrame.length;
    if (next === this._clickQueueRead) return;
    this._clickQueueFrame[this._clickQueueWrite] = frame;
    this._clickQueueAccent[this._clickQueueWrite] = accent ? 1 : 0;
    this._clickQueueWrite = next;
  }

  _serviceClickQueue(nowFrame) {
    while (this._clickQueueRead !== this._clickQueueWrite) {
      if (nowFrame < this._clickQueueFrame[this._clickQueueRead]) return;
      this._triggerClick(this._clickQueueAccent[this._clickQueueRead] === 1);
      this._clickQueueRead = (this._clickQueueRead + 1) % this._clickQueueFrame.length;
    }
  }

  _enqueueMidi(status, channel, data1, data2, frame) {
    if (!this._ringHeads || !this._ringData) return;

    const write = Atomics.load(this._ringHeads, 1);
    const nextWrite = (write + 1) % this._ringCapacity;
    if (nextWrite === Atomics.load(this._ringHeads, 0)) return; // full (reserved — never here)

    const packed = ((status & 0x0f) << 20) |
      ((channel & 0x0f) << 16) |
      ((data1 & 0x7f) << 8) |
      (data2 & 0x7f);

    const offset = write * MIDI_EVENT_SIZE;
    this._ringData[offset] = packed;
    this._ringData[offset + 1] = currentTime * 1000; // ms
    this._ringData[offset + 2] = 0;
    this._ringData[offset + 3] = frame > 0 ? frame % FRAME_WRAP : 0;
    if (frame > this._lastStamp) this._lastStamp = frame;

    Atomics.store(this._ringHeads, 1, nextWrite);
  }
}

registerProcessor("rudiment", RudimentProcessor);
