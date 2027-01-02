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
 * Rollmops (piano roll) AudioWorklet processor.
 *
 * Produces no pattern audio — its job is to advance a sample-accurate tick
 * clock and emit frame-stamped MIDI into a SharedArrayBuffer ring buffer.
 * The only audio out is the metronome click.
 *
 * A pattern is a list of notes, each with its own length, so a note-off can
 * lie bars in the future. The output ring is strict FIFO and a future-stamped
 * head blocks everything behind it, so an off can NOT be written next to its
 * on (the step sequencers' idiom). Events wait in a sorted queue in here
 * instead, and reach the ring only when they are about to fall due.
 *
 * THE RING DISCIPLINE — why write order is frame-monotonic by construction:
 *   1. each block FLUSHES the queue, in stamp order, up to
 *        flushFrontier = block end + LOOKAHEAD_FRAMES;
 *   2. each block GENERATES every tick whose frame is at or before
 *        genFrontier = flushFrontier + GEN_MARGIN,  GEN_MARGIN = HUMAN cap + 256;
 *   3. so a tick generated in this block lay beyond the PREVIOUS block's
 *      genFrontier, and the earliest stamp it can produce is its own frame
 *      minus the HUMAN cap (swing and strum only ever add) — still at least
 *      256 frames past everything flushed so far. Sorting the queue is then
 *      enough: nothing can be generated behind the ring's tail.
 *   4. One thing bends (3): a tempo RISE pulls the ungenerated ticks closer
 *      than the old tempo promised. `_lastFlushed` is the backstop — every
 *      new or pulled stamp is clamped to it, so such a note lands a few ms
 *      late rather than out of order.
 * Offs sort before ons at equal stamps, and `_offSlot` holds the off of each
 * pitch's latest note: a new on for that pitch first pulls it to one frame
 * earlier, so the stream can never read on-on-off.
 *
 * Communication:
 *   Main → Worklet (MessagePort): __init_sab, __start, __stop, __pause,
 *     __resume, __pattern_at, __pattern_cancel, __mute, __dispose
 *   Worklet → Main (MessagePort): __position, __pattern_applied, __mute_applied
 *   Main → Worklet (SAB): config (Float32Array), patterns (Uint16Array)
 *   Worklet → Main (SAB): output MIDI ring buffer
 */

const RENDER_QUANTUM_FRAMES = 128;

// Lookahead for frame-stamped emission: covers the 10 ms main-thread drain
// hop plus scheduling slack, so every event reaches the instrument ring
// BEFORE its audible frame (dischord's constant).
const LOOKAHEAD_FRAMES = Math.round(sampleRate * 0.024);

// Frame stamps wrap mod 2^24 so they survive the ring's Float32 slot exactly.
const FRAME_WRAP = 1 << 24;

// HUMAN offset ceiling (frames): ±8 ms at full throw. A quarter of a 16th
// binds instead at fast tempi.
const HUMAN_CAP_FRAMES = Math.round(sampleRate * 0.008);

// How far generation runs ahead of the flush — see the ring discipline above.
const GEN_MARGIN = HUMAN_CAP_FRAMES + 256;

// ConfigParam indices (mirrors types.ts ConfigParam enum, worklet block)
const BPM = 0;
const SWING = 1;
const HUMAN = 2;
const STRUM = 3;
const ORDER = 4;
const OUTPUT_CHANNEL = 5;
const ACTIVE_PATTERN = 6;
const SWITCH_MODE = 7;
const METRONOME = 8;

// SwitchMode / EmitOrder enum values
const SWITCH_CYCLE = 1;
const ORDER_BASS = 1;

// MIDI status nibbles — an entry's kind in the queue is its status
const NOTE_ON = 0x09;
const NOTE_OFF = 0x08;

// Time (mirrors types.ts)
const TICKS_PER_BEAT = 24;
const TICKS_PER_BAR = 96;
const TICKS_PER_16TH = 6;
const SWING_PAIR_TICKS = 12;
const MAX_BARS = 8;
const DEFAULT_PATTERN_BARS = 2;

// Pattern buffer layout (mirrors types.ts)
const PATTERN_COUNT = 40;
const MAX_NOTES = 256;
const NOTE_WORDS = 4;
const WORD_LENGTH = 1;
const WORD_PITCH_VEL = 2;
const WORD_CHANCE_FLAGS = 3;
const PATTERN_WORDS = MAX_NOTES * NOTE_WORDS;
const BARS_OFFSET_WORDS = PATTERN_COUNT * PATTERN_WORDS;

// The pending queue. The densest group is 256 notes on one tick = 512
// entries; what else can be waiting is one off per pitch (128) plus the ticks
// inside the generation horizon, so 1024 holds two worst groups. A group that
// would not fit is skipped whole. Downstream, MIDI_QUEUE_CAPACITY (1024, one
// slot unusable) covers a whole pattern in flight at once: 256 notes × (on +
// off) = 512. That stands for this device alone on an instrument; it also
// covers a full chord across the roll's 108 pitches (216) next to RUDIMENT's
// two bursts (704).
const QUEUE_CAPACITY = 1024;

// Metronome click
const CLICK_SECONDS = 0.03;
const CLICK_DECAY = 14;
const CLICK_LEVEL = 0.3;
const CLICK_HZ = 1174;
const CLICK_ACCENT_HZ = 1760;
// The horizon (~40 ms) is a fifth of a beat at 300 BPM: one click waits at a
// time, a few more when a late start or a song switch rebases the grid.
const CLICK_QUEUE_SIZE = 8;

// Ring buffer layout
const MIDI_EVENT_SIZE = 4;
const HEADER_INTS = 2;
const HEADER_BYTES = HEADER_INTS * Int32Array.BYTES_PER_ELEMENT;

class RollmopsProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this._alive = true;
    this._running = false;

    // The tick clock: fractional AUDIBLE position at the block's first frame
    // (negative while parked), the frame it refers to, and the block's rate.
    this._tickPos = 0;
    // The tick an armed start begins on.
    this._startTick = 0;
    this._blockFrame = 0;
    this._samplesPerTick = 1;
    this._lastGenTick = -1;
    this._lastReportTick = -1;

    // Armed start frame (mod 2^24); 0 = none.
    this._pendingStartFrame = 0;

    // Pattern selection. `_origin` rebases the tick grid so a pattern change
    // never restarts the clock. Generation switches a horizon before the
    // switch is heard, so position reports keep their own view of it and
    // adopt the new one when the audible clock gets to `_switchTick`.
    this._activePattern = 0;
    this._pendingPattern = -1;
    this._origin = 0;
    this._audPattern = 0;
    this._audOrigin = 0;
    this._switchTick = -1;

    // Song-mode addressing — dischord's contract: the worklet is the single
    // authority, the main thread writes ACTIVE_PATTERN only after
    // __pattern_applied comes back, and `_targetedSwitch` suppresses the
    // per-block config check until that write catches up.
    this._muted = false;
    this._pendingPatternAt = -1; // target frame (mod 2^24); -1 = none
    this._pendingPatternIndex = -1;
    this._pendingMuteAt = -1; // target frame (mod 2^24); -1 = none
    this._pendingMuteVal = false;
    this._targetedSwitch = false;

    // The pending queue: entries sit in fixed slots, `_order` lists the slots
    // by (stamp, off before on). Only `_order` shifts on an insert.
    this._order = new Uint16Array(QUEUE_CAPACITY);
    this._count = 0;
    this._free = new Uint16Array(QUEUE_CAPACITY);
    this._freeCount = QUEUE_CAPACITY;
    for (let i = 0; i < QUEUE_CAPACITY; i++) this._free[i] = QUEUE_CAPACITY - 1 - i;
    // Unwrapped frame; 0 = release now (stop/pause), ahead of everything.
    this._evStamp = new Float64Array(QUEUE_CAPACITY);
    this._evKind = new Uint8Array(QUEUE_CAPACITY);
    this._evPitch = new Uint8Array(QUEUE_CAPACITY);
    this._evVelocity = new Uint8Array(QUEUE_CAPACITY);
    // The channel travels with the entry: a long note must be released where
    // it was struck, even if OUT moved meanwhile.
    this._evChannel = new Uint8Array(QUEUE_CAPACITY);
    // On an ON: the slot of its off. On an OFF: 1 while its on still waits.
    this._evOff = new Uint16Array(QUEUE_CAPACITY);
    this._evOnWaits = new Uint8Array(QUEUE_CAPACITY);
    // On an OFF: the stamp of its on, and the absolute tick the note ends at.
    this._evOnStamp = new Float64Array(QUEUE_CAPACITY);
    this._evEndTick = new Float64Array(QUEUE_CAPACITY);
    this._evDrop = new Uint8Array(QUEUE_CAPACITY);

    // Per pitch: the slot of its pending off (-1 = none), and its last on.
    this._offSlot = new Int16Array(128).fill(-1);
    this._lastOn = new Float64Array(128).fill(-Infinity);

    // Latest real stamp written to the ring. Never reset: the context's frame
    // only grows, and a restart must queue behind what is still in flight.
    this._lastFlushed = 0;

    // Scratch: the group of notes starting on one tick.
    this._grpPitch = new Uint8Array(MAX_NOTES);
    this._grpVelocity = new Uint8Array(MAX_NOTES);
    this._grpLength = new Uint16Array(MAX_NOTES);
    this._grpEnd = new Float64Array(MAX_NOTES);

    // Per-block config, read once so a group is internally consistent.
    this._blkSwingTicks = 0;
    this._blkHuman = 0;
    this._blkStrum = 0;
    this._blkBass = false;
    this._blkChannel = 0;
    this._blkCycle = false;

    // Metronome click voice and its scheduled queue.
    this._clickLeft = 0;
    this._clickTotal = 1;
    this._clickPhase = 0;
    this._clickOmega = 0;
    this._clickQueueFrame = new Float64Array(CLICK_QUEUE_SIZE);
    this._clickQueueAccent = new Uint8Array(CLICK_QUEUE_SIZE);
    this._clickQueueRead = 0;
    this._clickQueueWrite = 0;

    // Outgoing messages, reused (postMessage clones synchronously).
    this._positionMsg = { type: "__position", tick: -1, frame: 0, bpm: 0, patternTicks: 0, pattern: 0 };
    this._patternMsg = { type: "__pattern_applied", index: 0 };
    this._muteMsg = { type: "__mute_applied", muted: false };

    // SAB views (set via __init_sab)
    this._configView = null;
    this._patternView = null;
    this._ringHeads = null;
    this._ringData = null;
    this._ringCapacity = 0;

    // Per-instance xorshift32 (the leatherface idiom) — serves the per-note
    // CHANCE roll and the HUMAN timing roll.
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
        this._patternView = new Uint16Array(msg.patternBuffer);
        this._ringHeads = new Int32Array(msg.ringBuffer, 0, HEADER_INTS);
        this._ringData = new Float32Array(msg.ringBuffer, HEADER_BYTES);
        this._ringCapacity = (msg.ringBuffer.byteLength - HEADER_BYTES) / (MIDI_EVENT_SIZE * Float32Array.BYTES_PER_ELEMENT);
        break;
      case "__start":
        // A master start can land on a device already playing: what sounds is
        // released before the timeline restarts.
        this._releaseAll();
        // Park the clock until the requested frame (0 = start immediately):
        // every synced sequencer receives the SAME frame from the master.
        this._pendingStartFrame = msg.startAtFrame > 0 ? msg.startAtFrame % FRAME_WRAP : 0;
        this._startTick = 0;
        this._lastGenTick = -1;
        this._clickQueueRead = this._clickQueueWrite;
        this._pendingPattern = -1;
        this._origin = 0;
        if (msg.join && this._configView) {
          this._joinTimeline(msg.join);
        } else {
          this._clearTargets();
          this._activePattern = this._configView ? this._requestedPattern() : 0;
        }
        this._tickPos = this._startTick;
        this._lastReportTick = this._lastGenTick;
        this._audPattern = this._activePattern;
        this._audOrigin = this._origin;
        this._switchTick = -1;
        this._running = true;
        break;
      case "__pause":
        if (!this._running) break;
        this._running = false;
        // Paused before an armed downbeat: the frame will be long gone on
        // resume, so the run then simply begins at tick 0.
        if (this._pendingStartFrame !== 0) {
          this._pendingStartFrame = 0;
          this._tickPos = this._startTick;
        }
        this._clickQueueRead = this._clickQueueWrite;
        this._releaseAll();
        break;
      case "__resume":
        if (this._running) break;
        // Generation had run ahead of the audible position and pause threw
        // that away: pick up at the next whole tick — or at a pattern switch
        // already made, whose origin the ticks before it do not fit.
        this._lastGenTick = Math.max(Math.ceil(this._tickPos), this._switchTick) - 1;
        this._running = true;
        break;
      case "__stop":
        this._running = false;
        this._pendingStartFrame = 0;
        // Targeted switches die with the timeline; the mute flag itself
        // survives — the song module owns re-applying or lifting it.
        this._clearTargets();
        // _clickLeft deliberately NOT zeroed: the burst rings out through the
        // stopped-transport path instead of truncating mid-sine (a pop).
        this._clickQueueRead = this._clickQueueWrite;
        this._releaseAll();
        this._tickPos = 0;
        this._positionMsg.tick = -1;
        this._positionMsg.frame = 0;
        this.port.postMessage(this._positionMsg);
        break;
      case "__pattern_at":
        // Frame-targeted switch (song mode): lands the new pattern's tick 0
        // on the first tick at/past the frame. Last wins.
        this._pendingPatternIndex = Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(msg.index)));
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
          this._applyMute(!!msg.muted, currentFrame);
        }
        break;
      case "__dispose":
        // Returning false from process() lets the node be garbage collected.
        this._running = false;
        this._releaseAll();
        this._alive = false;
        break;
    }
  }

  /**
   * Enters a timeline that is already running (SYNC pressed mid-play): the
   * clock stands where it would had this device started with the master, and
   * the first tick generated is the next one. A note already under way there
   * is not struck in its middle.
   */
  _joinTimeline(join) {
    const tickInc = ((Math.max(1, this._configView[BPM]) / 60) * TICKS_PER_BEAT) / sampleRate;
    this._startTick = join.beat * TICKS_PER_BEAT;
    this._origin = Math.round(join.patternBeat * TICKS_PER_BEAT);
    // A tick less than a frame back is this one, off by rounding.
    this._lastGenTick = Math.ceil(this._startTick - tickInc) - 1;

    if (this._pendingPatternAt >= 0) {
      // SONG's switch for this very bar (`patternBeat`) was still waiting.
      this._activePattern = this._pendingPatternIndex;
      this._pendingPatternAt = -1;
      this._pendingPatternIndex = -1;
      this._patternMsg.index = this._activePattern;
      this.port.postMessage(this._patternMsg);
    } else if (!this._targetedSwitch) {
      this._activePattern = this._requestedPattern();
    }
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

    if (!this._running || !this._configView || !this._patternView) {
      // Releases a full ring could not take at stop time go out from here.
      if (this._count > 0) this._flush(0);
      // A click that was sounding when the transport stopped rings out.
      if (out && this._clickLeft > 0) {
        for (let frame = 0; frame < RENDER_QUANTUM_FRAMES; frame++) {
          out[frame] = this._clickSample();
        }
      }
      return true;
    }

    const bpm = Math.max(1, this._configView[BPM]);
    // The position accumulates fractionally: a tempo change alters the RATE
    // from here on. Deriving it from absolute time would teleport the
    // sequence on any BPM nudge.
    const tickInc = ((bpm / 60) * TICKS_PER_BEAT) / sampleRate;
    this._blockFrame = currentFrame;
    this._samplesPerTick = 1 / tickInc;
    this._readConfig();

    // Parked start: the clock holds the distance to the armed frame SHORT of
    // its first tick (0, or where a running master stands), so generation
    // pre-rolls through the countdown and that tick is already in
    // flight, stamped exactly ON the start frame, when it gets there. A start
    // that arrives late joins the grid where it should already be.
    if (this._pendingStartFrame !== 0) {
      const d = this._frameDistance(this._pendingStartFrame, currentFrame);
      this._tickPos = this._startTick - d * tickInc;
      if (d <= 0) this._pendingStartFrame = 0;
    }

    // Ticks are shorter than the horizon (and than a block, at extremes):
    // walk EVERY whole tick up to it, never just the newest.
    const flushFrontier = currentFrame + RENDER_QUANTUM_FRAMES + LOOKAHEAD_FRAMES;
    const horizon = RENDER_QUANTUM_FRAMES + LOOKAHEAD_FRAMES + GEN_MARGIN;
    const lastTick = Math.floor(this._tickPos + horizon * tickInc);
    for (let t = this._lastGenTick + 1; t <= lastTick; t++) {
      this._lastGenTick = t;
      this._generateTick(t);
    }
    this._flush(flushFrontier);

    const endPos = this._tickPos + RENDER_QUANTUM_FRAMES * tickInc;
    this._reportPosition(endPos, bpm);

    for (let frame = 0; frame < RENDER_QUANTUM_FRAMES; frame++) {
      this._serviceClickQueue(currentFrame + frame);
      if (out) out[frame] = this._clickSample();
    }

    this._tickPos = endPos;
    return true;
  }

  _readConfig() {
    const config = this._configView;
    this._blkSwingTicks = (config[SWING] / 100) * 0.5 * TICKS_PER_16TH;
    this._blkHuman = config[HUMAN] / 100;
    this._blkStrum = Math.round((config[STRUM] / 1000) * sampleRate);
    this._blkBass = Math.round(config[ORDER]) === ORDER_BASS;
    this._blkChannel = Math.round(config[OUTPUT_CHANNEL]) & 0x0f;
    this._blkCycle = Math.round(config[SWITCH_MODE]) === SWITCH_CYCLE;

    // Queue a pattern change requested by the main thread; generation applies
    // it at the next bar line (or cycle end, depending on the mode).
    const requested = this._requestedPattern();
    if (this._targetedSwitch) {
      // A frame-targeted switch is in flight (or applied, awaiting the main
      // thread's config sync): the config value is stale by design, so it
      // must not queue a switch of its own. Clears once config catches up.
      if (requested === this._activePattern) this._targetedSwitch = false;
      this._pendingPattern = -1;
    } else {
      this._pendingPattern = requested !== this._activePattern ? requested : -1;
    }
  }

  _requestedPattern() {
    return Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(this._configView[ACTIVE_PATTERN])));
  }

  _patternTicks(index) {
    const bars = Atomics.load(this._patternView, BARS_OFFSET_WORDS + index);
    return (bars >= 1 && bars <= MAX_BARS ? bars : DEFAULT_PATTERN_BARS) * TICKS_PER_BAR;
  }

  /** Exact (fractional) frame of an absolute tick, at the current tempo. */
  _tickFrame(t) {
    return this._blockFrame + (t - this._tickPos) * this._samplesPerTick;
  }

  /**
   * Swing as a time WARP, in ticks: the offbeat 16th lands swing/2 of a 16th
   * late (dischord's law) and everything around it stretches to follow. Being
   * continuous and monotonic, it applies to ons and offs alike — lengths
   * stretch with the groove and nothing changes order.
   */
  _swingOffset(tick) {
    const p = tick % SWING_PAIR_TICKS;
    const d = this._blkSwingTicks;
    return p < TICKS_PER_16TH
      ? (p * d) / TICKS_PER_16TH
      : (d * (SWING_PAIR_TICKS - p)) / TICKS_PER_16TH;
  }

  /** Everything that happens on absolute tick `t`. */
  _generateTick(t) {
    const tickFrame = this._tickFrame(t);
    this._applyTargeted(t, Math.round(tickFrame));
    this._applyPendingPattern(t);

    const sincePattern = t - this._origin;
    if (sincePattern % TICKS_PER_BEAT === 0) {
      this._scheduleClick(Math.round(tickFrame), sincePattern % TICKS_PER_BAR === 0);
    }

    if (this._muted) return;
    const logical = sincePattern % this._patternTicks(this._activePattern);
    const n = this._collectGroup(logical);
    if (n > 0) this._emitGroup(t, tickFrame, logical, n);
  }

  /**
   * Gathers the notes starting on `logical` that pass their CHANCE roll,
   * sorted by pitch in emission order: LEAD bottom-up, so a mono target
   * (last-note priority) tracks the TOP voice; BASS top-down.
   */
  _collectGroup(logical) {
    const view = this._patternView;
    const base = this._activePattern * PATTERN_WORDS;
    let n = 0;
    for (let i = 0; i < MAX_NOTES; i++) {
      const at = base + i * NOTE_WORDS;
      const length = Atomics.load(view, at + WORD_LENGTH);
      if (length === 0 || Atomics.load(view, at) !== logical) continue;

      const pitchVel = Atomics.load(view, at + WORD_PITCH_VEL);
      const velocity = (pitchVel >> 8) & 0x7f;
      if (velocity === 0) continue;
      const chance = Atomics.load(view, at + WORD_CHANCE_FLAGS) & 0xff;
      if (chance !== 0 && this._rng() * 100 >= chance) continue;

      const pitch = pitchVel & 0x7f;
      let j = n++;
      while (j > 0 && (this._blkBass ? this._grpPitch[j - 1] < pitch : this._grpPitch[j - 1] > pitch)) {
        this._grpPitch[j] = this._grpPitch[j - 1];
        this._grpVelocity[j] = this._grpVelocity[j - 1];
        this._grpLength[j] = this._grpLength[j - 1];
        j--;
      }
      this._grpPitch[j] = pitch;
      this._grpVelocity[j] = velocity;
      this._grpLength[j] = length;
    }
    return n;
  }

  /** Queues one onset group: n ons and their n offs. */
  _emitGroup(t, tickFrame, logical, n) {
    // Never half a chord.
    if (this._freeCount < 2 * n) return;

    const samplesPerTick = this._samplesPerTick;

    // HUMAN: one symmetric roll for the whole group (the strum rides on top),
    // mean 0, exactly 0 with the knob at 0.
    const maxOff = this._blkHuman > 0
      ? Math.floor(this._blkHuman * Math.min(HUMAN_CAP_FRAMES, 0.25 * TICKS_PER_16TH * samplesPerTick))
      : 0;
    const h = maxOff > 0 ? Math.round((this._rng() * 2 - 1) * maxOff) : 0;
    const onset = Math.max(
      Math.round(tickFrame + this._swingOffset(logical) * samplesPerTick) + h,
      this._lastFlushed + 1
    );

    // Each note's end, warped like its start. It is stamped with the tempo of
    // NOW: a tempo change under a long note leaves its off where it was put
    // (a repeat or an abutting onset still pulls it in, below).
    let earliestOff = Infinity;
    for (let k = 0; k < n; k++) {
      const length = this._grpLength[k];
      const end = Math.round(
        this._tickFrame(t + length) + this._swingOffset(logical + length) * samplesPerTick
      );
      this._grpEnd[k] = end;
      if (end - 1 < earliestOff) earliestOff = end - 1;
    }

    // STRUM: the whole rake fits inside the group's shortest note, so a chord
    // never starts releasing before its last note has sounded.
    let strum = 0;
    if (n > 1 && this._blkStrum > 0) {
      strum = Math.max(0, Math.min(this._blkStrum, Math.floor((earliestOff - 2 - onset) / (n - 1))));
    }

    // Abutting notes retrigger: whatever ends on this very tick lets go one
    // frame before the group, even when HUMAN brings the group in early.
    // Notes ending later overlap it, and stay legato.
    for (let pitch = 0; pitch < 128; pitch++) {
      const slot = this._offSlot[pitch];
      if (slot >= 0 && this._evEndTick[slot] === t) this._pullOff(slot, onset - 1);
    }

    for (let k = 0; k < n; k++) {
      const pitch = this._grpPitch[k];
      // One pitch, one voice. A strummed or humanized-late on may still wait
      // at or past this one's stamp: leave it room for its own release.
      const stamp = Math.max(onset + k * strum, this._lastOn[pitch] + 2);
      const sounding = this._offSlot[pitch];
      if (sounding >= 0) this._pullOff(sounding, stamp - 1);
      this._pushNote(
        pitch, this._grpVelocity[k], stamp,
        Math.max(stamp + 1, this._grpEnd[k] - 1), t + this._grpLength[k]
      );
    }
  }

  // --- The pending queue ---

  _pushNote(pitch, velocity, onStamp, offStamp, endTick) {
    const on = this._free[--this._freeCount];
    const off = this._free[--this._freeCount];

    this._evStamp[on] = onStamp;
    this._evKind[on] = NOTE_ON;
    this._evPitch[on] = pitch;
    this._evVelocity[on] = velocity;
    this._evChannel[on] = this._blkChannel;
    this._evOff[on] = off;
    this._evDrop[on] = 0;

    this._evStamp[off] = offStamp;
    this._evKind[off] = NOTE_OFF;
    this._evPitch[off] = pitch;
    this._evVelocity[off] = 0;
    this._evChannel[off] = this._blkChannel;
    this._evOnWaits[off] = 1;
    this._evOnStamp[off] = onStamp;
    this._evEndTick[off] = endTick;
    this._evDrop[off] = 0;

    this._insert(on);
    this._insert(off);
    this._offSlot[pitch] = off;
    this._lastOn[pitch] = onStamp;
  }

  /** Sorted insert, scanning from the tail: equal entries keep push order. */
  _insert(slot) {
    const stamp = this._evStamp[slot];
    const isOff = this._evKind[slot] === NOTE_OFF;
    let at = this._count;
    while (at > 0) {
      const prev = this._order[at - 1];
      const prevStamp = this._evStamp[prev];
      if (prevStamp < stamp) break;
      if (prevStamp === stamp && !(isOff && this._evKind[prev] === NOTE_ON)) break;
      at--;
    }
    this._order.copyWithin(at + 1, at, this._count);
    this._order[at] = slot;
    this._count++;
  }

  /**
   * Brings a pending off forward to `stamp` if it lies later — never before
   * its own on has sounded, never behind what the ring already holds.
   */
  _pullOff(slot, stamp) {
    const target = Math.max(stamp, this._evOnStamp[slot] + 1, this._lastFlushed);
    if (target >= this._evStamp[slot]) return;
    let at = 0;
    while (this._order[at] !== slot) at++;
    this._order.copyWithin(at, at + 1, this._count);
    this._count--;
    this._evStamp[slot] = target;
    this._insert(slot);
  }

  /** Removes the entries flagged in _evDrop, keeping the order. */
  _dropFlagged() {
    let kept = 0;
    for (let i = 0; i < this._count; i++) {
      const slot = this._order[i];
      if (this._evDrop[slot] === 0) {
        this._order[kept++] = slot;
        continue;
      }
      const pitch = this._evPitch[slot];
      if (this._offSlot[pitch] === slot) this._offSlot[pitch] = -1;
      this._free[this._freeCount++] = slot;
    }
    this._count = kept;
  }

  /**
   * Writes everything due by `frontier` to the ring, in queue order. A full
   * ring only makes events wait for the next block; none is dropped.
   */
  _flush(frontier) {
    let done = 0;
    while (done < this._count) {
      const slot = this._order[done];
      const stamp = this._evStamp[slot];
      if (stamp > frontier || !this._writeRing(slot, stamp)) break;
      if (stamp > this._lastFlushed) this._lastFlushed = stamp;
      if (this._evKind[slot] === NOTE_ON) {
        this._evOnWaits[this._evOff[slot]] = 0;
      } else if (this._offSlot[this._evPitch[slot]] === slot) {
        this._offSlot[this._evPitch[slot]] = -1;
      }
      this._free[this._freeCount++] = slot;
      done++;
    }
    if (done > 0) {
      this._order.copyWithin(0, done, this._count);
      this._count -= done;
    }
  }

  /**
   * Stop, pause, dispose: notes that have not started never will, and every
   * other one is released NOW (stamp 0). Its on may still sit in the ring
   * with a future stamp — the FIFO lands the off after it either way.
   */
  _releaseAll() {
    for (let i = 0; i < this._count; i++) {
      const slot = this._order[i];
      if (this._evKind[slot] === NOTE_ON || this._evOnWaits[slot] === 1) this._evDrop[slot] = 1;
    }
    // Entries a full ring kept from an earlier release are already at 0 and
    // have no on waiting: they survive the sweep like any other.
    this._dropFlagged();
    for (let i = 0; i < this._count; i++) this._evStamp[this._order[i]] = 0;
    this._offSlot.fill(-1);
    this._lastOn.fill(-Infinity);
    this._flush(0);
  }

  // --- Pattern switches and mute ---

  /** Signed wrap-fold distance from `nowFrame` to a mod-2^24 target. */
  _frameDistance(target, nowFrame) {
    let d = (target - (nowFrame % FRAME_WRAP)) % FRAME_WRAP;
    if (d < -(1 << 23)) d += FRAME_WRAP;
    if (d > (1 << 23)) d -= FRAME_WRAP;
    return d;
  }

  /**
   * Fires frame-targeted pattern/mute changes (song mode) on the first tick
   * at or past the target frame. The grid rebases to land the new pattern's
   * tick 0 exactly there — the song's bar line — whatever the previous
   * pattern's length or phase. Notes already sounding keep their own ends.
   */
  _applyTargeted(t, frame) {
    if (this._pendingPatternAt >= 0 && this._frameDistance(this._pendingPatternAt, frame) <= 0) {
      this._switchTo(this._pendingPatternIndex, t, t);
      this._pendingPatternAt = -1;
      this._pendingPatternIndex = -1;
      this._patternMsg.index = this._activePattern;
      this.port.postMessage(this._patternMsg);
    }
    if (this._pendingMuteAt >= 0 && this._frameDistance(this._pendingMuteAt, frame) <= 0) {
      this._pendingMuteAt = -1;
      this._applyMute(this._pendingMuteVal, frame);
    }
  }

  /** The switch asked for through the config: at a bar line or a cycle end. */
  _applyPendingPattern(t) {
    if (this._pendingPattern < 0) return;
    const position = (t - this._origin) % this._patternTicks(this._activePattern);
    if (position % (this._blkCycle ? this._patternTicks(this._activePattern) : TICKS_PER_BAR) !== 0) return;

    // BAR holds the bar when the new pattern has it, else lands on its first;
    // on a cycle end `position` is 0 anyway.
    const target = position < this._patternTicks(this._pendingPattern) ? position : 0;
    this._switchTo(this._pendingPattern, t - target, t);
  }

  _switchTo(index, origin, t) {
    // A second switch inside one horizon: the first is as good as heard.
    if (this._switchTick >= 0) this._adoptSwitch();
    this._activePattern = index;
    this._origin = origin;
    this._pendingPattern = -1;
    this._switchTick = t;
  }

  _adoptSwitch() {
    this._audPattern = this._activePattern;
    this._audOrigin = this._origin;
    this._switchTick = -1;
  }

  /**
   * From `frame` on nothing starts, and whatever sounds is released there
   * (mute is volatile and owned by the song module — tails must not smear
   * into the muted scene).
   */
  _applyMute(muted, frame) {
    this._muted = muted;
    if (muted) {
      for (let i = 0; i < this._count; i++) {
        const slot = this._order[i];
        if (this._evKind[slot] === NOTE_ON && this._evStamp[slot] >= frame) {
          this._evDrop[slot] = 1;
          this._evDrop[this._evOff[slot]] = 1;
        }
      }
      this._dropFlagged();
      // The whole queue, not _offSlot: an off pulled in for a repeat that was
      // just dropped is no longer tracked there. A pulled entry only moves
      // toward the head, so the walk stays valid.
      for (let i = 0; i < this._count; i++) {
        const slot = this._order[i];
        if (this._evKind[slot] === NOTE_OFF) this._pullOff(slot, frame);
      }
    }
    this._muteMsg.muted = muted;
    this.port.postMessage(this._muteMsg);
  }

  // --- Position reports ---

  /**
   * One report per 16th of the playing pattern, on the AUDIBLE clock, each
   * with the exact frame it is heard on: the recorder and the playhead both
   * work from that frame, never from message arrival.
   */
  _reportPosition(endPos, bpm) {
    for (let t = Math.max(this._lastReportTick + 1, Math.ceil(this._tickPos)); t < endPos; t++) {
      this._lastReportTick = t;
      if (this._switchTick >= 0 && t >= this._switchTick) this._adoptSwitch();
      const since = t - this._audOrigin;
      if (since % TICKS_PER_16TH !== 0) continue;
      const msg = this._positionMsg;
      msg.patternTicks = this._patternTicks(this._audPattern);
      msg.pattern = this._audPattern;
      msg.tick = since % msg.patternTicks;
      msg.frame = Math.round(this._tickFrame(t));
      msg.bpm = bpm;
      this.port.postMessage(msg);
    }
  }

  // --- Metronome ---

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

  // Generation runs ahead of the audible clock, so a beat queues its click
  // for the audible frame instead of triggering it.
  _scheduleClick(frame, accent) {
    const next = (this._clickQueueWrite + 1) % CLICK_QUEUE_SIZE;
    if (next === this._clickQueueRead) return; // full — never at musical rates
    this._clickQueueFrame[this._clickQueueWrite] = frame;
    this._clickQueueAccent[this._clickQueueWrite] = accent ? 1 : 0;
    this._clickQueueWrite = next;
  }

  _serviceClickQueue(nowFrame) {
    while (this._clickQueueRead !== this._clickQueueWrite) {
      if (nowFrame < this._clickQueueFrame[this._clickQueueRead]) return;
      this._triggerClick(this._clickQueueAccent[this._clickQueueRead] === 1);
      this._clickQueueRead = (this._clickQueueRead + 1) % CLICK_QUEUE_SIZE;
    }
  }

  // --- Output ring ---

  /** Returns false, writing nothing, when the ring is full. */
  _writeRing(slot, stamp) {
    if (!this._ringHeads || !this._ringData) return false;

    const write = Atomics.load(this._ringHeads, 1);
    const nextWrite = (write + 1) % this._ringCapacity;
    if (nextWrite === Atomics.load(this._ringHeads, 0)) return false;

    const packed = ((this._evKind[slot] & 0x0f) << 20) |
      ((this._evChannel[slot] & 0x0f) << 16) |
      ((this._evPitch[slot] & 0x7f) << 8) |
      (this._evVelocity[slot] & 0x7f);

    const offset = write * MIDI_EVENT_SIZE;
    this._ringData[offset] = packed;
    this._ringData[offset + 1] = currentTime * 1000; // ms
    this._ringData[offset + 2] = 0; // freq hint (not needed for sequencer)
    // 0 means "now" to every consumer, so a real stamp that wraps onto it
    // is nudged by one frame.
    this._ringData[offset + 3] = stamp > 0 ? stamp % FRAME_WRAP || 1 : 0;

    Atomics.store(this._ringHeads, 1, nextWrite);
    return true;
  }
}

registerProcessor("rollmops", RollmopsProcessor);
