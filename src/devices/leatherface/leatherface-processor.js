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
 * LEATHERFACE — clock-synced glitch cuts (Niun Niggung pass, item 17; blades and
 * the drawn pattern, item 32). Wet-only send effect, stereo-through. It
 * derives beats per block from the __clock anchor (the instrument-LFO idiom)
 * and finds division boundaries at exact in-block offsets. At a boundary a
 * BLADE may take the read head: it seizes audio that has just passed — copied
 * out of a 2 s history ring into a slice buffer, so continued writes can't
 * overwrite it — and plays it back its own way.
 *
 *   REPEAT   hammers the last step, once per step: gain-stepped by DECAY,
 *            rate-stepped by PITCH (a riser or a tape-drop), each window
 *            reversed with REV odds.
 *   REVERSE  plays the last block-length backwards, once, over the block.
 *   STOP     seizes nothing: the head leaves the live ring at full speed and
 *            slows to a halt, a hand on the record. BRAKE is how much of the
 *            block that takes; the rest of it is silent.
 *   STRETCH  two overlapping grains off the live ring, each at full speed, each
 *            starting a little further behind: slower, at the same pitch. On
 *            HOLD the block goes round its own first grain.
 *   SHUFFLE  the steps just before the block again, in a set ORDER: neighbours
 *            traded, or last to first. Nothing about it is rolled.
 *
 * Those CUT: there is one read head, so one of them at a time. The others
 * GRIND, sample by sample, whatever the device is playing — the voice, or the
 * input where nothing cuts — and layer, in a fixed order:
 *
 *   SAW      the level falls and snaps back FREQ times a second: a motor.
 *   CRUSH    fewer bits, a lower sample rate. The aliasing is the point.
 *   GATE     the sound on and off RATE times a step, open for DUTY of each.
 *
 * Two deciders feed one engine. CHANCE rolls each blade's own odds at every
 * boundary the read head is free (a GRIND blade's, wherever it is not already
 * holding); STEP reads the drawn pattern, its index an absolute readout of the
 * clock, never a counter. With PEAK up, CHANCE rolls
 * only right after a step that got that loud: the beat decides when, on the
 * grid, and the odds how often. The beat is the input, or any strip a
 * PeakListener hears (below). TRIG fires a blade at once,
 * off the grid, in either mode.
 *
 * Eight patterns, one playing. A switch by hand keeps the step it is on; one
 * aimed at a frame (SONG) starts the pattern from its first step, on the
 * first boundary at or past that frame. The same goes for a mute, which rests
 * both deciders and leaves TRIG to the hand. This side is the authority: it
 * says when either has happened.
 *
 * Off the transport the device rests, which sounds the same and is a flag of
 * its own: SONG lifting its mute starts nothing, and play lifts no mute. A
 * start is aimed at a frame too, and the step it lands on is step 1.
 *
 * process() is five stages, sample by sample:
 *   clock     _findBoundary  — where in this block a step begins
 *             _listen        — how loud the step gets, for PEAK
 *   resolver  _planStep      — 3 ms ahead: does the voice end there?
 *             _turnScene     — the start, pattern and mute the step begins under
 *             _resolveStep   — which CUT blade holds the step
 *             _resolveGrind  — which GRIND blades do
 *   CUT voice _cutSample     — the read head over captured audio
 *   mix       _mixSample     — SEND: the voice alone; INSERT: MIX and duck
 *   GRIND     _grindSample   — in the mix's place while a grinder is in
 *
 * INSERTED (item 30) the device is the whole signal, not a parallel loop:
 * the input passes, and a block REPLACES it by MIX —
 * out = in·(1 − mix·duck) + voice·mix, `duck` riding the voice's own 3 ms
 * edges. On a SEND loop that branch never runs: the output is the voice alone.
 * A drawn block's DEPTH scales it either way: how much dry it replaces, or how
 * loud the voice is. It is read once, as the block starts: a head rewritten
 * under a sounding block is heard the next time round.
 *
 * A grinder crossfades against its own input, y = x + a·(G(x) − x), `a` slewed
 * to its block's DEPTH over the same 3 ms. What the chain grinds is the
 * device's full-wet signal, z = in·(1 − duck) + voice, on either route:
 *   INSERT  out = in·(1 − mix) + chain(z)·mix
 *   SEND    out = chain(z) − Π(1 − a)·in·(1 − duck), the dry no grinder touched
 * With every `a` at 0 those are the lines above, and the lines above run.
 *
 * CHANCE mode with PEAK off and every blade but REPEAT at odds 0 is bit-identical to the
 * processor this grew from: neither the arithmetic nor the ORDER of the
 * random draws on that path may move.
 */

// Mirrors core/divisions.ts (append-only — keep in step by hand).
const DIV_BEATS = [16, 8, 4, 2, 1, 0.5, 0.25, 0.125, 3, 1.5, 2 / 3, 0.75, 1 / 3, 1 / 6];

// --- raw 0..127 → unit maps (the engine owns the mapping) ---

// Square taper: resolution where stutters live (5–25%).
const chanceP = (raw) => {
  const t = raw / 127;
  return t * t;
};

// Per-repeat gain, 1 (machine-gun) … 0.25 (dying fall).
const decayGain = (raw) => Math.pow(0.25, raw / 127);

// PEAK's threshold as an amplitude, −42…+6 dB; 0 = off. Mirrors peak.ts.
const peakLevel = (raw) => Math.pow(10, (((raw - 1) / 126) * 48 - 42) / 20);

// Semitone step per repeat, centre 63.5 = 0, squared taper to ±5 st.
const pitchStep = (raw) => {
  const t = (raw - 63.5) / 63.5;
  return (t < 0 ? -1 : 1) * t * t * 5;
};

const RATE_MIN = 1 / 16;
const RATE_MAX = 4;
const HALF_PI = Math.PI / 2;

// STOP's speed as it brakes, x = 0..1: 1 − x^p. p = 1 slows evenly (the
// head ends half the braking behind); at 8 it hangs on, then dives.
const stopPower = (raw) => Math.pow(2, (3 * raw) / 127);
// Below this speed the level follows it down: the stall lands on silence,
// never on a held sample.
const STALL_RATE = 0.1;

// CRUSH: both knobs are resolutions, clean at the top and coarse at the bottom
// (ui units in units.ts — keep in step by hand).
const RATE_OFF = 127;
/** Zero-order-hold frequency: 500 Hz → 44.1 kHz, log. */
const holdHz = (raw) => 500 * Math.pow(44100 / 500, raw / 127);
/** Quantizer scale from a continuous bit depth, 3 → 16. Squared: a bit is
 * 6 dB of dirt, and what is heard of it lies below 9 or so. */
const crushScale = (raw) => Math.pow(2, 3 + 13 * (raw / 127) ** 2 - 1);

/** GATE's DUTY, the open share of a pulse: 5 … 95 %. */
const dutyShare = (raw) => 0.05 + (0.9 * raw) / 127;
/** Half frames are common on real grids (1/16 at 120 is 5512.5) and the clock's
 * doubles blur them: without the nudge a pulse there wobbles by a frame. */
const HALF_FRAME = 0.5 + 1e-6;
const nearestFrame = (frames) => Math.floor(frames + HALF_FRAME);
const pulsesPerStep = (rate) => Math.max(1, Math.min(8, rate | 0));

/** SAW's FREQ: 20 → 400 Hz, log (units.ts). */
const sawHz = (raw) => 20 * Math.pow(400 / 20, raw / 127);

/** PolyBLEP residual of a −2 step at the wrap of a unit phase (the template's). */
const polyBlep = (t, dt) => {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
};

/** STRETCH's RATIO, 1..4 = ×2, ×4, ×8, HOLD: the share of the time gone by that
 * a grain starts behind. */
const slowness = (ratio) => (ratio >= 4 ? 1 : 1 - 1 / (1 << Math.max(1, ratio | 0)));
/** Grains start every half grain; this many a step, from GRAIN's index 0..5. */
const hopsPerStep = (grainDiv) => 2 << Math.max(0, Math.min(5, grainDiv | 0));

/** SHUFFLE's ORDER: which of a block's `steps` source steps, oldest first,
 * plays on step `k`. SWAP leaves an odd one out where it is. */
const BACK = 1;
const shuffled = (order, k, steps) => {
  if (order === BACK) return steps - 1 - k;
  return (k ^ 1) < steps ? k ^ 1 : k;
};

// Blades, by the row they own in the pattern (types/leatherface-state.ts BLADES).
// These are the CUT ones: one read head, so one at a time.
const NONE = -1;
const REPEAT = 0;
const REVERSE = 1;
const STOP = 2;
const STRETCH = 3;
const SHUFFLE = 4;
const CUT_BLADES = ["repeat", "reverse", "stop", "stretch", "shuffle"];
// And the GRIND ones, which layer.
const CRUSH = 5;
const GATE = 6;
const SAW = 7;

/** Frames in a render quantum: boundaries are looked for once in each. */
const QUANTUM = 128;

const CHANCE = 0;
const STEP = 1;

// Mirrors pattern-buffer.ts.
const ROW_BYTES = 64;
const ROW_SLOTS = 16;
const LENGTHS_OFFSET = 8 * ROW_SLOTS * ROW_BYTES;
const STATUS_OFFSET = LENGTHS_OFFSET + 8;
const STATUS_WORDS = 3;
const BUFFER_BYTES = STATUS_OFFSET + STATUS_WORDS * 4;
const DEFAULT_STEPS = 16;
const TIE = 0x80;
const FULL_DEPTH = 127;
/** Frame stamps are exact only mod 2^24 (SONG folds its targets). */
const FRAME_WRAP = 1 << 24;
const NEVER = -1;
// Status words, written here and read by the panel.
const STATUS_STEP = 0;
const STATUS_BLADES = 1;
const STATUS_PEAK = 2;

// Mirrors peak-listener.ts: frame stamps, then the peaks they date.
const PEAK_SLOTS = 4;

/**
 * How loud its input gets, a peak per render quantum, into shared memory.
 * Stamped, so a reader never takes an old peak for a new one.
 */
class PeakListenerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { buffer } = options.processorOptions;
    this._stamps = new Int32Array(buffer, 0, PEAK_SLOTS);
    this._peaks = new Float32Array(buffer, PEAK_SLOTS * 4, PEAK_SLOTS);
    this._slot = 0;
    this._alive = true;
    this.port.onmessage = (e) => {
      if (e.data?.type === "__dispose") this._alive = false;
    };
  }

  process(inputs) {
    if (!this._alive) return false;
    let peak = 0;
    for (const channel of inputs[0]) {
      for (let s = 0; s < channel.length; s++) {
        const level = Math.abs(channel[s]);
        if (level > peak) peak = level;
      }
    }
    this._slot = (this._slot + 1) % PEAK_SLOTS;
    this._peaks[this._slot] = peak;
    this._stamps[this._slot] = currentFrame | 0;
    return true;
  }
}

registerProcessor("peak-listener", PeakListenerProcessor);

/** Is a target (a folded frame, or NEVER) at or before this frame? */
const isDue = (target, frame) => {
  if (target === NEVER) return false;
  const past = (((frame - target) % FRAME_WRAP) + FRAME_WRAP) % FRAME_WRAP;
  return past < FRAME_WRAP / 2;
};

/**
 * One of the patterns, going round from the clock index `origin`. There are
 * two: the one playing, and the one the next step will be read from.
 */
class PatternView {
  constructor(cells, lengths, index) {
    this._cells = cells;
    this._lengths = lengths;
    this.show(index, 0);
  }

  show(index, origin) {
    this.index = index;
    this.origin = origin;
  }

  steps() {
    return this._lengths[this.index] || DEFAULT_STEPS;
  }

  cell(blade, step) {
    return this._cells[(this.index * ROW_SLOTS + blade) * ROW_BYTES + step];
  }

  /** Clock index → pattern step (indices before the origin are negative). */
  stepAt(idx) {
    const steps = this.steps();
    return (((idx - this.origin) % steps) + steps) % steps;
  }

  /** The CUT blade drawn on a step: one read head, so the top row wins. */
  cutAt(step) {
    for (let b = 0; b < CUT_BLADES.length; b++) {
      if (this.cell(b, step) !== 0) return b;
    }
    return NONE;
  }

  /** A block's DEPTH is its head's, 0..1. */
  depthAt(blade, step) {
    return (this.cell(blade, step) & FULL_DEPTH) / FULL_DEPTH;
  }

  /** Does the cell carry on the block to its left? */
  ties(blade, step) {
    return this.cutAt(step) === blade && (this.cell(blade, step) & TIE) !== 0;
  }

  /** How long the block starting here is drawn: once round the loop at most. */
  runLength(blade, step) {
    const steps = this.steps();
    let run = 1;
    while (run < steps && this.ties(blade, (step + run) % steps)) run++;
    return run;
  }
}

/** A knob's ~10 ms glide, once per render quantum; it does arrive. */
const glide = (value, target, coef) => {
  const d = target - value;
  return d > -1e-3 && d < 1e-3 ? target : value + d * coef;
};

/**
 * A GRIND blade: the block that holds it, and how far in it is. The amount
 * slews to the block's DEPTH and back to 0, so blocks that touch go straight
 * from one depth to the next, and nothing has to be known ahead.
 */
class Grinder {
  constructor(name, row) {
    this.name = name;
    this.row = row;
    /** TRIG was pressed since the last render quantum. */
    this.pressed = false;
    this.amount = 0;
    this.target = 0;
    this.holding = false;
    /** On the grid a block lasts `steps` boundaries; a TRIG one, `frames`. */
    this.onGrid = true;
    this.drawn = false;
    this.steps = 0;
    this.frames = 0;
    /** Does this blade have the next step too? Known a fade ahead of it. */
    this.goesOn = false;
    /** Frames since the press. */
    this.age = 0;
  }

  /** A block on the grid begins, or takes over from the one that ends. */
  hold(depth, steps, drawn, settings) {
    this._begin(depth, settings);
    this.onGrid = true;
    this.drawn = drawn;
    this.steps = steps;
  }

  /** A TRIG block begins, whatever was sounding. */
  fire(steps, stepFrames, settings) {
    this._begin(1, settings);
    this.onGrid = false;
    this.drawn = false;
    this.frames = Math.round(steps * stepFrames);
    this.age = -1;
  }

  /** A step of the grid begins, for a blade that goes by it. */
  onStep(_settings) {}

  release() {
    this.holding = false;
    this.target = 0;
  }

  /** One frame on. A TRIG block ends by count. */
  advance(slew) {
    if (!this.onGrid) {
      this.age++;
      if (this.holding && this.age >= this.frames) this.release();
    }
    if (this.amount < this.target) this.amount = Math.min(this.target, this.amount + slew);
    else if (this.amount > this.target) this.amount = Math.max(this.target, this.amount - slew);
  }

  /** The stereo sample `x`, ground by as much as the blade is in. */
  pass(x, grid) {
    const { l, r } = x;
    this._grind(x, grid);
    x.l = l + this.amount * (x.l - l);
    x.r = r + this.amount * (x.r - r);
  }

  /** From silence a blade starts over; under a sounding one nothing jumps. */
  _begin(depth, settings) {
    if (this.amount === 0) this._wake(settings);
    this.holding = true;
    this.target = depth;
  }
}

class Saw extends Grinder {
  constructor() {
    super("saw", SAW);
    this._freq = 0;
    this._bite = 0;
    this._depth = 0;
    this._inc = 0;
    // One phase for both channels: the image stays put.
    this._phase = 0;
  }

  _wake({ freq, depth }) {
    this._freq = freq;
    this._bite = depth;
    this._phase = 0;
    this._map();
  }

  follow({ freq, depth }, coef) {
    this._freq = glide(this._freq, freq, coef);
    this._bite = glide(this._bite, depth, coef);
    this._map();
  }

  _map() {
    this._inc = sawHz(this._freq) / sampleRate;
    this._depth = this._bite / 127;
  }

  /** From 1 down to 1 − DEPTH, and back at once — over the two samples around
   * it. The rounded corner stays inside those bounds. */
  _grind(x) {
    const fall = this._phase - 0.5 * polyBlep(this._phase, this._inc);
    const gain = 1 - this._depth * fall;
    this._phase += this._inc;
    if (this._phase >= 1) this._phase -= 1;
    x.l *= gain;
    x.r *= gain;
  }
}

class Crush extends Grinder {
  constructor() {
    super("crush", CRUSH);
    this._bits = 0;
    this._rate = 0;
    this._scale = 1;
    this._inc = 1;
    // One hold clock for both channels: the image stays put.
    this._phase = 1;
    this._heldL = 0;
    this._heldR = 0;
  }

  /** The knobs as they are, and the first sample held at once: the same block
   * always sounds the same. */
  _wake({ bits, rate }) {
    this._bits = bits;
    this._rate = rate;
    this._phase = 1;
    this._map();
  }

  /** Once per render quantum, while it sounds. */
  follow({ bits, rate }, coef) {
    this._bits = glide(this._bits, bits, coef);
    this._rate = glide(this._rate, rate, coef);
    this._map();
  }

  /** RATE at the top holds nothing, at any sample rate. */
  _map() {
    this._scale = crushScale(this._bits);
    this._inc = this._rate < RATE_OFF ? Math.min(1, holdHz(this._rate) / sampleRate) : 1;
  }

  _grind(x) {
    if (this._phase >= 1) {
      this._phase -= Math.floor(this._phase);
      this._heldL = x.l;
      this._heldR = x.r;
    }
    this._phase += this._inc;
    x.l = Math.round(this._heldL * this._scale) / this._scale;
    x.r = Math.round(this._heldR * this._scale) / this._scale;
  }
}

class Gate extends Grinder {
  constructor(fade) {
    super("gate", GATE);
    this._fade = fade;
    this._duty = 0;
    this._gain = 1;
    /** Pulses per step, and a TRIG block's pulse in frames. */
    this._pulses = 1;
    this._width = 0;
  }

  _wake({ duty }) {
    this._duty = duty;
    this._gain = 1; // every block starts on a pulse
  }

  follow({ duty }, coef) {
    this._duty = glide(this._duty, duty, coef);
  }

  /** RATE is read as a step begins. A TRIG block has no steps: it keeps the
   * pulse it was pressed with. */
  onStep({ rate }) {
    this._pulses = pulsesPerStep(rate);
  }

  fire(steps, stepFrames, settings) {
    super.fire(steps, stepFrames, settings);
    this._width = stepFrames / pulsesPerStep(settings.rate);
  }

  /**
   * Which pulse this is comes from the clock, never from a count: pulse k of n
   * starts on the frame nearest to boundary − step·(1 − k/n). The opening edge
   * ends there — it lives in the closed part of the pulse before — so a hit on
   * the pulse passes whole.
   *
   * So the gate opens on its block's end as well, where an insert has the dry
   * back, whole. A SEND has nothing to give back: there it opens for no pulse
   * past its block, and what is shut when the block ends stays shut.
   */
  _grind(x, grid) {
    const width = this.onGrid ? grid.step / this._pulses : this._width;
    // Everything in frames from this one.
    const origin = this.onGrid ? grid.left - grid.step : -this.age;
    const k = Math.max(0, Math.ceil((1 - HALF_FRAME - origin) / width) - 1);
    const into = -nearestFrame(origin + k * width);
    const toNext = nearestFrame(origin + (k + 1) * width);

    const open = dutyShare(this._duty) * width;
    // Half of the shorter part at most, which is never over a quarter pulse.
    const edge = Math.min(this._fade, open / 2, (width - open) / 2);
    let gain = 1;
    if (into > open) {
      const opens = !grid.send || this._holdsNext(k, toNext);
      const up = Math.max(1 - (into - open) / edge, opens ? 1 - toNext / edge : 0);
      gain = up > 0 ? 0.5 - 0.5 * Math.cos(Math.PI * up) : 0;
    }
    if (grid.send && !this.holding) gain = Math.min(gain, this._gain);
    // An edge is never steeper than its own middle. What moves the pulses
    // under a sounding gate (a tempo, a TRIG, DUTY) is held to that too.
    const steepest = Math.PI / (2 * edge);
    const d = gain - this._gain;
    this._gain = d > steepest ? this._gain + steepest : d < -steepest ? this._gain - steepest : gain;
    x.l *= this._gain;
    x.r *= this._gain;
  }

  /** Is the pulse after the `k`th still this block's? */
  _holdsNext(k, toNext) {
    if (!this.onGrid) return this.age + toNext < this.frames;
    return k < this._pulses - 1 || this.goesOn;
  }
}

class LeatherfaceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    // All mutable state per instance — module scope is shared across mounts.
    this._alive = true;

    // 2 s stereo history, always written; a capture COPIES its span out
    // (slice buffers sized like the ring), so there is no frozen region to
    // overwrite and no hole in history after a block.
    this._ringLen = Math.ceil(2 * sampleRate);
    this._ringL = new Float32Array(this._ringLen);
    this._ringR = new Float32Array(this._ringLen);
    this._sliceL = new Float32Array(this._ringLen);
    this._sliceR = new Float32Array(this._ringLen);
    this._w = 0;

    const init = options.processorOptions;

    // The patterns, shared with the controller: one byte per cell (0 = empty,
    // bits 0–6 DEPTH, bit 7 TIE), then a length per pattern, then the
    // status words.
    const shared = init.pattern ?? new SharedArrayBuffer(BUFFER_BYTES);
    const cells = new Uint8Array(shared, 0, LENGTHS_OFFSET);
    const lengths = new Uint8Array(shared, LENGTHS_OFFSET, 8);
    this._status = new Int32Array(shared, STATUS_OFFSET, STATUS_WORDS);

    // The pattern asked for: it plays from the next step on. `_playing` is the
    // one the step under way was read from, `_coming` the look ahead.
    this._selected = init.selected ?? 0;
    this._playing = new PatternView(cells, lengths, this._selected);
    this._coming = new PatternView(cells, lengths, this._selected);
    // A switch and a mute on their way, each to a folded frame.
    this._targetAt = NEVER;
    this._target = 0;
    this._muteAt = NEVER;
    this._muteTo = false;
    this._muted = false;
    // Off the transport, and the folded frame it starts from. A processor told
    // nothing runs.
    this._resting = init.resting === true;
    this._startAt = NEVER;

    // Clock snapshot, the master's or the device's own (start/stop/tempo only —
    // beats derive locally).
    this._clock = { anchorFrame: 0, bpm: 120, playing: false };
    // The grid was just traded for another one.
    this._swapped = false;
    // null = re-sync on the next block (fresh mount, DIV change).
    this._lastIdx = null;
    // Frames from this block's start to the boundary ahead.
    this._ahead = 0;
    // The same, unrounded: pulses inside a step are read from it.
    this._left = 0;
    // The step's length at the tempo as it stands, unrounded.
    this._stepFrames = 0;

    this._divRaw = init.div;
    this._mixRaw = init.mix;
    this._peakRaw = init.peak;
    this._keyed = init.keyed === true;
    // Raw settings per blade, by name, exactly as the controller holds them.
    this._blades = init.blades;

    // The decider in force, and the one asked for: a switch waits for the
    // next boundary, which `_planStep` latches in between.
    this._modeRaw = init.mode;
    this._mode = init.mode;
    this._planMode = init.mode;
    this._planIndex = this._selected;
    this._planned = false;
    this._nextHolds = false;

    // PEAK: the loudest sample of the step gone by, of the one running, and
    // of the one ahead — a hit a hair early belongs to the step it was
    // played for.
    this._heard = 0;
    this._hearing = 0;
    this._early = 0;
    // KEYED = the peaks are another strip's, off a PeakListener.
    this._keyStamps = init.key ? new Int32Array(init.key, 0, PEAK_SLOTS) : null;
    this._keyPeaks = init.key ? new Float32Array(init.key, PEAK_SLOTS * 4, PEAK_SLOTS) : null;

    // Insert mode (item 30). MIX reaches the audio path continuously, so it
    // is smoothed (~10 ms one-pole); `duck` is how far the dry is pulled
    // down under a block, ramped over the window fade.
    this._inserted = init.inserted === true;
    this._mix = this._mixRaw / 127;
    this._mixCoef = 1 - Math.exp(-1 / (0.01 * sampleRate));
    this._duck = 0;

    // Resolver: the CUT blade sounding and how hard it cuts (0..1). The voice
    // is silent when that changes; the dry may be down across the join, so it
    // follows at the duck's own pace.
    this._cut = NONE;
    this._depth = 1;
    this._dryDepth = 1;

    // The stages hand one stereo sample along, and where the duck is heading.
    this._l = 0;
    this._r = 0;
    this._duckTarget = 0;

    // The block: `reps` steps long, `win` the step it is in. On the grid its
    // steps are the boundaries themselves; a TRIG block counts frames. DRAWN
    // = the pattern started it, so its length is still being read.
    this._onGrid = false;
    this._drawn = false;
    this._reps = 1;
    this._win = 0;
    this._winPos = 0;
    this._sliceFrames = 0;
    this._blockFrames = 0;
    this._fade = Math.round(0.003 * sampleRate);
    // Frames left of an unplanned exit's fade (a re-sync), 0 = none.
    this._release = 0;
    this._pendingTrig = NONE;

    // GRIND: the chain, in its order, and what it works on, reused every
    // sample — the signal, where the grid stands, and whether the output is
    // a SEND's.
    this._grinders = [new Saw(), new Crush(), new Gate(this._fade)];
    this._glideCoef = 1 - Math.exp(-(QUANTUM / sampleRate) / 0.01);
    this._ground = { l: 0, r: 0 };
    this._grid = { left: 0, step: 0, send: true };

    // REPEAT's window. Latched at capture time — params shape FUTURE blocks
    // only.
    this._decayG = 1;
    this._stepSemis = 0;
    this._revP = 0;
    this._winGain = 1;
    this._rate = 1;
    this._rev = false;
    this._readPos = 0;
    // The blades that read the live ring: how far behind the write head, which
    // never leaves `_reach`, and how many steps the block was started with.
    this._lag = 0;
    this._reach = this._ringLen - 4;
    this._blockSteps = 1;
    // STOP: how far through its braking (0..1), and BRAKE's share of the block.
    this._phase = 0;
    this._power = 1;
    this._brake = 1;
    // STRETCH: the hop it is in (a grain starts on each), how far through it
    // (`_phase`), and the lag of the grain on its way out; `_lag` is the one
    // coming in.
    this._hop = 0;
    this._hops = 1;
    this._slowness = 0;
    this._lastLag = 0;
    // SHUFFLE: its ORDER, and how long the step it is in lasts under TRIG.
    this._order = 0;
    this._winFrames = 0;
    // The window over those two.
    this._level = 0;
    // The step a TRIG block counts in, as it was at the press.
    this._trigStep = 0;

    // `seed` makes the rolls repeatable (offline renders); a mount passes
    // none. The draw ORDER is a contract: REPEAT's roll at every boundary the
    // read head is free, then one REV draw per window — even at odds 0 or 127;
    // the GRIND blades' rolls come after all of that, in the chain's order.
    let s = (typeof init.seed === "number" ? init.seed | 0 : (Math.random() * 0xffffffff) | 0) || 0x9e3779b9;
    this._rng = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };

    this.port.onmessage = (e) => {
      if (!e.data) return;
      if (e.data.type === "params") {
        if (e.data.div !== this._divRaw) {
          this._lastIdx = null; // re-sync
          this._playing.origin = 0;
        }
        this._modeRaw = e.data.mode;
        this._divRaw = e.data.div;
        this._mixRaw = e.data.mix;
        this._peakRaw = e.data.peak;
        this._keyed = e.data.keyed === true;
        this._blades = e.data.blades;
      } else if (e.data.type === "inserted") {
        // Flipped while the device is off every audible path — snap.
        this._inserted = e.data.on === true;
        this._mix = this._mixRaw / 127;
        this._duck = 0;
      } else if (e.data.type === "trig") {
        const grinder = this._grinders.find((g) => g.name === e.data.blade);
        if (grinder) grinder.pressed = true;
        else this._pendingTrig = CUT_BLADES.indexOf(e.data.blade);
      } else if (e.data.type === "__pattern") {
        // By hand, or a switch called off: this one, and nothing on its way.
        this._selected = e.data.index;
        this._targetAt = NEVER;
      } else if (e.data.type === "__pattern_at") {
        this._target = e.data.index;
        this._targetAt = this._target === this._selected ? NEVER : e.data.frame % FRAME_WRAP;
      } else if (e.data.type === "__mute") {
        if (e.data.frame > 0) {
          this._muteTo = e.data.muted;
          this._muteAt = e.data.frame % FRAME_WRAP;
        } else {
          this._muteAt = NEVER;
          if (e.data.muted && !this._muted) this._letGo(true);
          this._mute(e.data.muted);
        }
      } else if (e.data.type === "__run") {
        this._run(e.data.on, e.data.frame);
      } else if (e.data.type === "__clock") {
        if (e.data.playing !== this._clock.playing) {
          // Targets are frames of the run they were aimed in.
          this._targetAt = NEVER;
          this._muteAt = NEVER;
        }
        // A master start is a new downbeat, wherever the old index stood.
        if (e.data.playing && !this._clock.playing) {
          this._playing.origin = 0;
          if (this._mode === STEP) this._lastIdx = null;
        }
        if (e.data.swapped) this._swapGrid();
        // A start is on its clock's anchor: a tempo that moves one moves both.
        if (this._startAt !== NEVER && this._startAt === this._clock.anchorFrame % FRAME_WRAP) {
          this._startAt = e.data.anchorFrame % FRAME_WRAP;
        }
        this._clock = { anchorFrame: e.data.anchorFrame, bpm: e.data.bpm, playing: e.data.playing };
      } else if (e.data.type === "__dispose") {
        this._alive = false;
        this._ringL = null;
        this._ringR = null;
        this._sliceL = null;
        this._sliceR = null;
      }
    };
  }

  // --- clock ---

  /**
   * The offset in this block where a step begins, or -1. Beats are an
   * absolute readout of the shared anchor (doubles on one timeline); a
   * stopped master keeps the stale anchor counting, so the grid free-wheels
   * at tempo. Any index jump ≠ +1 (tempo change while stopped keeps the OLD
   * anchor — beats leaps; the playing re-anchor can step back) is a re-sync:
   * adopt the index, begin nothing. framesPerDiv ≫ 128 at every musical
   * tempo, so at most one boundary lands in a block.
   */
  _findBoundary(spb, n) {
    const divB = DIV_BEATS[this._divRaw | 0] || 1;
    const beats0 = (currentFrame - this._clock.anchorFrame) / sampleRate / spb;
    const idx0 = Math.floor(beats0 / divB);
    if (this._lastIdx === null || idx0 < this._lastIdx || idx0 > this._lastIdx + 1) {
      if (!this._steppedBack(idx0, beats0 / divB, divB * spb)) {
        this._lastIdx = idx0;
        this._left = ((idx0 + 1) * divB - beats0) * spb * sampleRate;
        this._ahead = Math.round(this._left);
        this._leaveGrid();
        return -1;
      }
    } else if (idx0 === this._lastIdx + 1) {
      this._lastIdx = idx0;
      this._left = (idx0 * divB - beats0) * spb * sampleRate;
      return 0; // crossed at (or re-anchored just past) the block edge
    }
    this._left = ((this._lastIdx + 1) * divB - beats0) * spb * sampleRate;
    const o = Math.round(this._left);
    this._ahead = o;
    if (o < n) {
      this._lastIdx += 1;
      return o < 0 ? 0 : o;
    }
    return -1;
  }

  /**
   * The frame step `idx` begins on, by the clock as it stands. Asked the way
   * _findBoundary asks it, from the quantum that holds it, so it rounds to the
   * same frame, half frames included.
   */
  _boundaryFrame(idx) {
    const spb = 60 / this._clock.bpm;
    const quantum = currentFrame + Math.floor(this._framesTo(idx, currentFrame, spb) / QUANTUM) * QUANTUM;
    return quantum + Math.round(this._framesTo(idx, quantum, spb));
  }

  /** The same distance unrounded, from any frame. */
  _framesTo(idx, frame, spb) {
    const divB = DIV_BEATS[this._divRaw | 0] || 1;
    const beats = (frame - this._clock.anchorFrame) / sampleRate / spb;
    return (idx * divB - beats) * spb * sampleRate;
  }

  /**
   * A tempo drop while playing re-anchors in the main thread's past, so the
   * readout can land a hair BEFORE a boundary already played. In STEP mode
   * that is still the same step — taking it for a re-sync would begin it
   * twice. (A master start never gets here: it clears the index.)
   */
  _steppedBack(idx0, position, stepSeconds) {
    return (
      this._mode === STEP && this._lastIdx !== null && idx0 === this._lastIdx - 1 &&
      (this._lastIdx - position) * stepSeconds < 0.02
    );
  }

  /** The grid jumped under a drawn block: its next boundary is not the one it
   * was heading for, so it fades out here and the pattern starts afresh. One
   * read head can't begin a block inside that fade: a boundary this close
   * counts as passed. (Grinders need no such care: they slew.) STRETCH and
   * SHUFFLE read the grid as they play, so a rolled one ends here as well, and
   * on another clock's grid every block does. */
  _leaveGrid() {
    const swapped = this._swapped;
    this._swapped = false;
    this._planned = false;
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) if (grinders[i].holding && grinders[i].drawn) grinders[i].release();
    const byGrid = this._onGrid && (swapped || this._cut === STRETCH || this._cut === SHUFFLE);
    if (this._cut === NONE || !(this._drawn || byGrid)) return;
    if (this._release === 0) this._release = this._fade;
    this._reps = this._win + 1;
    if (this._ahead < this._fade) {
      this._lastIdx += 1;
      this._ahead += this._stepFrames;
      this._left += this._stepFrames;
    }
  }

  /** SYNC took another clock: its position from its own downbeat, and nothing
   * rolled on the old grid goes on over it. */
  _swapGrid() {
    this._letGo(false);
    this._swapped = true;
    this._lastIdx = null;
    this._playing.origin = 0;
  }

  /** What the listener heard in the quantum before this one — before, because
   * nothing says which of the two runs first within one. */
  _keyPeak(n) {
    if (!this._keyStamps) return 0;
    const slot = this._keyStamps.indexOf((currentFrame - n) | 0);
    return slot < 0 ? 0 : this._keyPeaks[slot];
  }

  /** The level, step by step. `ahead`: frames to the boundary. The
   * last 10 ms (HUMAN pulls hits up to 8 early) count for the step ahead. */
  _listen(level, ahead) {
    if (ahead > Math.min(0.01 * sampleRate, this._stepFrames / 4)) {
      if (level > this._hearing) this._hearing = level;
    } else if (level > this._early) this._early = level;
  }

  /** A step ends: what it was is what the next one is decided on. */
  _turnStep() {
    this._heard = this._hearing;
    this._hearing = this._early;
    this._early = 0;
  }

  /** PEAK off lets every step through. */
  _loudEnough(level) {
    return !(this._peakRaw > 0) || level >= peakLevel(this._peakRaw);
  }

  // --- resolver ---

  /**
   * The step ahead belongs to the pattern asked for — or, where a switch is due
   * on it, to that one, from its first step. A start is a first step as well.
   * Every look ahead goes through here, or a scene change tears the fades it
   * falls on.
   */
  _lookAhead(idx, frame) {
    this._planIndex = this._selected;
    if (isDue(this._targetAt, frame)) this._coming.show(this._target, idx);
    else this._coming.show(this._planIndex, isDue(this._startAt, frame) ? idx : this._playing.origin);
  }

  /** Will the deciders be quiet on the step that begins on `frame`? */
  _quietAt(frame) {
    const muted = isDue(this._muteAt, frame) ? this._muteTo : this._muted;
    return muted || (this._resting && !isDue(this._startAt, frame));
  }

  /**
   * A step begins on `frame`: under which pattern, and muted or not? What was
   * aimed at it lands here and is announced. A switch by hand waits for the
   * step it was planned for, as the mode does.
   */
  _turnScene(frame) {
    if (isDue(this._startAt, frame)) {
      this._startAt = NEVER;
      this._resting = false;
      this._playing.origin = this._lastIdx;
    }
    const was = this._playing.index;
    if (isDue(this._targetAt, frame)) {
      this._targetAt = NEVER;
      this._selected = this._target;
      this._playing.show(this._target, this._lastIdx);
      this.port.postMessage({ type: "__pattern_applied", index: this._target });
    } else {
      this._playing.index = this._planIndex;
    }
    if (this._playing.index !== was) this._recount();
    if (isDue(this._muteAt, frame)) {
      this._muteAt = NEVER;
      if (this._muteTo && !this._muted) this._letGo(false);
      this._mute(this._muteTo);
    }
  }

  /** A block going on into another pattern goes round that loop once at most,
   * from here: it was counting the old one's steps. */
  _recount() {
    const steps = this._playing.steps();
    const open = this._cut === REPEAT || this._cut === STRETCH;
    if (open && this._onGrid && this._drawn && this._reps > this._win + 1) this._reps = this._win + 1 + steps;
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) if (grinders[i].drawn && grinders[i].onGrid) grinders[i].steps = steps + 1;
  }

  _mute(muted) {
    this._muted = muted;
    this.port.postMessage({ type: "__mute_applied", muted });
  }

  /**
   * The transport. A start rests the device up to its frame; without one, the
   * device joins the clock where it stands, from the next step on. A stop is a
   * mute at once, TRIG blocks included.
   */
  _run(on, frame) {
    const joins = on && !(frame > 0);
    this._startAt = on && !joins ? frame % FRAME_WRAP : NEVER;
    if (!joins && !this._resting) this._letGo(true);
    this._resting = !joins;
  }

  /** Muted by SONG, or off the transport: the deciders start nothing. */
  _isQuiet() {
    return this._muted || this._resting;
  }

  /**
   * A mute: what the deciders started ends — here, where nothing said so in
   * time, over the fade of an unplanned exit. `everything`: a TRIG block too.
   * Blades that close at every step get no next one (REPEAT's would roll); the
   * others keep their count, for their closing edge is drawn from it.
   */
  _letGo(everything) {
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) {
      if (grinders[i].holding && (everything || grinders[i].onGrid)) grinders[i].release();
    }
    if (this._cut === NONE || !(everything || this._onGrid)) return;
    if (this._release === 0) this._release = this._fade;
    if (!this._onGrid || this._cut === REPEAT || this._cut === SHUFFLE) this._reps = this._win + 1;
  }

  /**
   * Joins fade to zero, so an exit must be known a fade ahead. Read once,
   * just before the closing 3 ms, and acted on at the boundary: whatever
   * changes in between — a cell, the mode — waits for the next step instead
   * of tearing the fade.
   */
  _planStep(idx, frame) {
    this._planned = true;
    this._planMode = this._modeRaw;
    this._lookAhead(idx, frame);
    const coming = this._coming;
    const quiet = this._quietAt(frame);
    const stepping = this._planMode === STEP;
    const step = coming.stepAt(idx);
    this._nextHolds = !quiet && stepping && coming.cutAt(step) !== NONE;
    this._planGrind(stepping, step, quiet);
    if (this._cut === NONE || !this._onGrid) return;
    const switching = this._planMode !== this._mode;
    if (quiet || switching || (stepping && !coming.ties(this._cut, step))) this._reps = this._win + 1;
  }

  /**
   * A step begins: who holds it? A block on the grid advances (or ends) here,
   * sample-exactly, then a new one may start in the same breath. Nobody is
   * asked while the read head is taken, and a TRIG block (off-grid) ignores
   * boundaries entirely.
   */
  _resolveStep(spb) {
    if (this._cut !== NONE && this._onGrid) this._nextStep();
    this._mode = this._planMode;
    if (this._cut !== NONE || this._isQuiet()) return;
    if (this._mode === STEP) {
      const playing = this._playing;
      const step = playing.stepAt(this._lastIdx);
      const blade = playing.cutAt(step);
      if (blade === NONE) return;
      // REVERSE, STOP and SHUFFLE need their length up front (what to seize,
      // when to be still, what goes where); REPEAT and STRETCH find out at each
      // boundary, and go round the loop once at most.
      const open = blade === REPEAT || blade === STRETCH;
      const len = open ? playing.steps() : playing.runLength(blade, step);
      this._startBlock(blade, len, spb, true, playing.depthAt(blade, step));
      this._drawn = true;
    } else if (this._loudEnough(this._heard)) {
      const blade = this._roll();
      if (blade !== NONE) this._startBlock(blade, this._len(CUT_BLADES[blade]), spb, true);
    }
  }

  /** Every blade rolls its own odds; if several hit, one is drawn evenly. A
   * blade at 0 costs no draw — except REPEAT, whose roll always happened. */
  _roll() {
    let blade = NONE;
    let hits = 0;
    for (let b = 0; b < CUT_BLADES.length; b++) {
      const raw = this._blades[CUT_BLADES[b]].chance;
      if (b !== REPEAT && raw === 0) continue;
      if (this._rng() < chanceP(raw)) {
        hits++;
        if (hits === 1 || this._rng() * hits < 1) blade = b;
      }
    }
    return blade;
  }

  /**
   * The same step, for the GRIND blades. Each answers for itself, whoever has
   * the read head: a block on the grid goes on or ends here, and where none
   * does another may start. A TRIG block ignores boundaries.
   */
  _resolveGrind() {
    const stepping = this._planMode === STEP;
    const playing = this._playing;
    const step = playing.stepAt(this._lastIdx);
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) {
      const g = grinders[i];
      if (g.holding && !g.onGrid) continue;
      const settings = this._blades[g.name];
      const cell = stepping ? playing.cell(g.row, step) : 0;
      if (g.holding) {
        g.steps--;
        // The other mode's block ends with it.
        if (g.steps <= 0 || g.drawn !== stepping || (stepping && (cell & TIE) === 0)) g.release();
      }
      if (!g.holding && !this._isQuiet()) {
        if (stepping) {
          if (cell !== 0) g.hold(playing.depthAt(g.row, step), playing.steps(), true, settings);
        } else if (this._loudEnough(this._heard) && settings.chance > 0 && this._rng() < chanceP(settings.chance)) {
          g.hold(1, this._len(g.name), false, settings);
        }
      }
      if (g.onGrid) g.onStep(settings);
    }
  }

  /** Which GRIND blades have the step ahead, as far as anyone can tell: a roll
   * that hits right there is news, and the gate opens late for it. */
  _planGrind(stepping, step, quiet) {
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) {
      const g = grinders[i];
      g.goesOn = !quiet && (stepping ? this._coming.cell(g.row, step) !== 0 : !g.drawn && g.steps > 1);
    }
  }

  /** TRIG on a GRIND blade: now, for its LEN, over whatever sounds. */
  _fireGrind(grinder) {
    grinder.pressed = false;
    grinder.fire(this._len(grinder.name), this._stepFrames, this._blades[grinder.name]);
  }

  _len(name) {
    return Math.max(1, Math.min(16, this._blades[name].len | 0));
  }

  /** `blade` takes the read head, or NONE gives it back (at the depth it had:
   * the dry may still be on its way up). */
  _hold(blade, depth = this._depth) {
    this._cut = blade;
    this._depth = depth;
    this._release = 0;
  }

  // --- CUT voice ---

  /**
   * Seize the audio a blade works on and start (or restart) its block.
   * `onGrid` blocks move from step to step AT the grid boundaries — the joins
   * are the boundaries themselves, so no frame-count can drift off the grid
   * (round(divFrames) × steps vs the true grid accumulates up to steps/2
   * samples on fractional grids like 1/16 at 120 = 5512.5, which silently
   * dropped a division). TRIG blocks are deliberately off-grid: they run
   * frame-counted from the press.
   */
  _startBlock(blade, len, spb, onGrid, depth = 1) {
    const divB = DIV_BEATS[this._divRaw | 0] || 1;
    this._blockFrames = Math.round(len * divB * spb * sampleRate);
    if (blade === REPEAT) this._capture(Math.round(divB * spb * sampleRate));
    else if (blade === REVERSE) this._capture(this._blockFrames);
    this._reps = len;
    this._win = 0;
    this._winPos = 0;
    this._onGrid = onGrid;
    this._drawn = false;
    this._blockSteps = len;
    this._trigStep = this._stepFrames;
    if (blade === REPEAT) {
      const { decay, pitch, rev } = this._blades.repeat;
      this._decayG = decayGain(decay);
      this._stepSemis = pitchStep(pitch);
      this._revP = rev / 127;
      this._beginWindow();
    } else if (blade === STOP) {
      this._phase = 0;
      this._lag = 0;
      const { brake, curve } = this._blades.stop;
      this._brake = Math.max(1, Math.min(8, brake | 0)) / 8;
      // The head ends braking / (p + 1) behind. Braking too long for the ring
      // hangs on longer instead, and still comes to rest on time.
      const longest = this._reach - this._fade;
      this._power = Math.max(stopPower(curve), (this._brake * this._blockFrames) / longest - 1);
    } else if (blade === STRETCH) {
      const { ratio, grainDiv } = this._blades.stretch;
      this._slowness = slowness(ratio);
      this._hops = hopsPerStep(grainDiv);
      this._hop = 0;
      this._phase = 0;
      this._lag = 0;
      this._lastLag = 0;
      this._level = 0;
    } else if (blade === SHUFFLE) {
      this._order = this._blades.shuffle.order;
      this._level = 0;
      this._beginShuffled();
    }
    this._hold(blade, depth);
  }

  /** Copy the `frames` ending at the write head into the slice (two spans
   * across the wrap). Event-rate, not per-block: a ≤2 s memcpy per block. */
  _capture(frames) {
    let sf = frames;
    if (sf > this._ringLen) sf = this._ringLen;
    if (sf < 64) sf = 64;
    this._sliceFrames = sf;
    let src = this._w - sf;
    if (src < 0) src += this._ringLen;
    const tail = Math.min(sf, this._ringLen - src);
    this._sliceL.set(this._ringL.subarray(src, src + tail), 0);
    this._sliceR.set(this._ringR.subarray(src, src + tail), 0);
    if (tail < sf) {
      this._sliceL.set(this._ringL.subarray(0, sf - tail), tail);
      this._sliceR.set(this._ringR.subarray(0, sf - tail), tail);
    }
  }

  /** REPEAT's next pass over its slice. */
  _beginWindow() {
    // n=0 plays at rate 1 — the first repeat is a clean echo of the slice.
    let rate = Math.pow(2, (this._win * this._stepSemis) / 12);
    if (rate > RATE_MAX) rate = RATE_MAX;
    else if (rate < RATE_MIN) rate = RATE_MIN;
    this._rate = rate;
    this._winGain = Math.pow(this._decayG, this._win);
    this._rev = this._rng() < this._revP;
    this._winPos = 0;
    this._readPos = this._rev ? this._sliceFrames - 1 : 0;
  }

  /** The block's next step, or its end. REVERSE and STOP run straight
   * through. */
  _nextStep() {
    this._win++;
    if (this._win >= this._reps) this._hold(NONE);
    else if (this._cut === REPEAT) this._beginWindow();
    else if (this._cut === SHUFFLE) this._beginShuffled();
  }

  /** SHUFFLE's next step, and how many steps ago what it plays began. */
  _beginShuffled() {
    this._winPos = 0;
    const steps = this._blockSteps;
    this._lag = this._lagOfSteps(steps + this._win - shuffled(this._order, this._win, steps));
    this._winFrames = nearestFrame((this._win + 1) * this._trigStep) - nearestFrame(this._win * this._trigStep);
  }

  /** From the step beginning now back to the one `steps` before it, boundary to
   * boundary. Past the ring's end: as many whole steps as it still holds, or
   * all it holds. */
  _lagOfSteps(steps) {
    let n = Math.min(steps, Math.ceil(this._reach / this._stepFrames));
    for (; n > 0; n--) {
      const lag = this._onGrid
        ? this._boundaryFrame(this._lastIdx) - this._boundaryFrame(this._lastIdx - n)
        : nearestFrame(this._win * this._trigStep) - nearestFrame((this._win - n) * this._trigStep);
      if (lag <= this._reach) return lag;
    }
    return this._reach;
  }

  /** One sample of the sounding blade into _l/_r (silence when none).
   * `ahead`: frames left after this one before the next boundary. */
  _cutSample(ahead) {
    this._l = 0;
    this._r = 0;
    // Inserted: the dry stays down for the whole block (gaps included —
    // the gate IS the effect) and comes back under its closing fade, unless
    // the pattern goes straight on to another.
    this._duckTarget = 0;
    if (this._cut === NONE) return;
    this._duckTarget = 1;
    if (this._cut === REPEAT) this._repeatSample(ahead);
    else if (this._cut === REVERSE) this._reverseSample(ahead);
    else if (this._cut === STOP) this._stopSample(ahead);
    else if (this._cut === STRETCH) this._stretchSample(ahead);
    else this._shuffleSample(ahead);
    if (this._release > 0) {
      const g = this._release / this._fade;
      this._l *= g;
      this._r *= g;
      this._duckTarget = 0;
      if (--this._release === 0) this._hold(NONE);
    }
  }

  /** The block's last step is closing: hand the dry back? */
  _handBack() {
    if (this._win >= this._reps - 1 && !(this._onGrid && this._nextHolds)) this._duckTarget = 0;
  }

  _repeatSample(ahead) {
    const sf = this._sliceFrames;
    const f = this._fade;
    const pos = this._winPos;
    // Window envelope: equal-power edge fades by timeline position
    // (declicks window joins and rate<1 truncation) plus a linear
    // read-end fade (declicks a rate>1 early finish into its gated
    // tail). At rate 1 the tail fades coincide — a hair deeper, fine.
    let env = this._winGain;
    if (pos < f) env *= Math.sin((pos / f) * HALF_PI);
    let tTail = sf - 1 - pos;
    // A drawn window ends where the grid says, even if the tempo moved it.
    if (this._drawn && ahead < tTail) tTail = ahead;
    if (tTail < f) {
      env *= Math.sin((tTail / f) * HALF_PI);
      this._handBack();
    }
    const rp = this._readPos;
    if (rp >= 0 && rp <= sf - 1) {
      const i0 = rp | 0;
      let i1 = i0 + 1;
      if (i1 > sf - 1) i1 = sf - 1;
      const fr = rp - i0;
      const remain = this._rev ? rp : sf - 1 - rp;
      if (remain < f) env *= remain / f;
      this._l = (this._sliceL[i0] + (this._sliceL[i1] - this._sliceL[i0]) * fr) * env;
      this._r = (this._sliceR[i0] + (this._sliceR[i1] - this._sliceR[i0]) * fr) * env;
    }
    this._readPos += this._rev ? -this._rate : this._rate;
    this._winPos++;
    // TRIG blocks advance by frame count; on the grid the joins come from
    // the resolver — a rolled block's frame check is only a failsafe (a
    // resync or deep tempo drop mid-burst stalls the old grid, so the
    // window gates silent and moves on at 2× nominal rather than hang).
    if (!this._drawn && this._winPos >= (this._onGrid ? 2 * sf : sf)) this._nextStep();
  }

  /** The slice from its newest sample back, under ONE envelope: the steps
   * inside the block are not joins. */
  _reverseSample(ahead) {
    const f = this._fade;
    const pos = this._winPos;
    // What is left to read, and what is left of the block — a block longer
    // than the ring runs out early and holds its silence to the end.
    const left = this._sliceFrames - 1 - pos;
    const last = this._win >= this._reps - 1;
    const tail = !this._onGrid ? left : last ? ahead : Infinity;
    if (tail < f) this._handBack();
    if (left >= 0) {
      let env = pos < f ? Math.sin((pos / f) * HALF_PI) : 1;
      const close = tail < left ? tail : left;
      if (close < f) env *= Math.sin((close / f) * HALF_PI);
      this._l = this._sliceL[left] * env;
      this._r = this._sliceR[left] * env;
    }
    this._winPos++;
    // The same two ends as REPEAT's: a TRIG block by count, and a failsafe.
    if (this._winPos >= (this._onGrid ? 2 * this._blockFrames : this._sliceFrames)) this._hold(NONE);
  }

  /**
   * The live ring, read ever later: the head starts on the newest sample and
   * loses 1 − speed a frame. The phase aims at the braking's end from wherever
   * it stands — a point of the block, so of the clock: steps are not joins,
   * and a moved tempo bends the slowdown instead of breaking it.
   */
  _stopSample(ahead) {
    const f = this._fade;
    // The block as the tempo has it now, and what is left of it, this sample
    // included; the same of its braking.
    const block = this._onGrid ? this._blockSteps * this._stepFrames : this._blockFrames;
    const remaining = this._onGrid
      ? Math.max(0, ahead) + 1 + (this._blockSteps - 1 - this._win) * this._stepFrames
      : block - this._winPos;
    const braking = remaining - (1 - this._brake) * block;
    const tail = !this._onGrid ? remaining - 1 : this._win >= this._reps - 1 ? Math.max(0, ahead) : Infinity;
    if (tail < f && !(this._onGrid && this._nextHolds)) this._duckTarget = 0;

    // The lowest of: the way in, the way out, the stall — and the ring's end,
    // which only a tempo dropped mid-block can bring near. All straight lines:
    // inserted, the way in is the duck's mirror and the dry just goes on.
    const slip = Math.pow(this._phase, this._power);
    const out = Math.min(tail, braking - 1) / f;
    const env = Math.min(1, (this._winPos + 1) / f, out, (1 - slip) / STALL_RATE, (this._reach - this._lag) / f);
    if (env > 0) {
      // Split the lag, not the position: whole frames index, the rest is < 1.
      const whole = Math.ceil(this._lag);
      let i = this._w - 1 - whole;
      if (i < 0) i += this._ringLen;
      this._l = this._hermite(this._ringL, i, whole - this._lag, whole < 2) * env;
      this._r = this._hermite(this._ringR, i, whole - this._lag, whole < 2) * env;
    }
    this._lag = Math.min(this._reach, this._lag + slip);
    this._phase = braking > 1 ? this._phase + (1 - this._phase) / braking : 1;
    this._winPos++;
    if (!this._onGrid && remaining <= 1) this._hold(NONE);
  }

  /** 4-point Hermite in the ring, `t` past frame `i`. On the newest pair
   * (`edge`) the 4th point is still to come: the line goes on through it. */
  _hermite(ring, i, t, edge) {
    const n = this._ringLen;
    const a = ring[i === 0 ? n - 1 : i - 1];
    const b = ring[i];
    const c = ring[i + 1 >= n ? i + 1 - n : i + 1];
    const d = edge ? 2 * c - b : ring[i + 2 >= n ? i + 2 - n : i + 2];
    const slope = (c - a) * 0.5;
    const bend = b - c;
    const twist = slope + bend;
    const pull = twist + bend + (d - b) * 0.5;
    return ((pull * t - (twist + pull)) * t + slope) * t + b;
  }

  /**
   * Two grains, a hop apart: the one coming in rises as the other falls, off
   * one phase, so the two weights are always 1 together. Where a hop ends is
   * read from the clock, and on a step's boundary it is that boundary; the
   * phase aims there from wherever it stands (as STOP's does), so a moved tempo
   * bends a hop instead of tearing it.
   *
   * The way in is STOP's straight line, the duck's mirror. The first grain is
   * the input itself, so inserted the dry just goes on.
   */
  _stretchSample(ahead) {
    const onGrid = this._onGrid;
    const width = (onGrid ? this._stepFrames : this._trigStep) / this._hops;
    if (this._phase >= 1) {
      this._hop++;
      this._phase = 0;
      this._lastLag = this._lag;
      this._lag = nearestFrame(this._hop * width * this._slowness);
    }

    const left = onGrid ? Math.max(0, ahead) : this._blockFrames - 1 - this._winPos;
    const last = !onGrid || this._win >= this._reps - 1;
    const env = this._window(last ? left : Infinity, Math.min(1, (this._winPos + 1) / this._fade));

    const rise = 0.5 - 0.5 * Math.cos(Math.PI * this._phase);
    const from = this._ringAt(this._lastLag);
    const to = this._ringAt(this._lag);
    const l = from < 0 ? 0 : this._ringL[from];
    const r = from < 0 ? 0 : this._ringR[from];
    this._l = (l + rise * ((to < 0 ? 0 : this._ringL[to]) - l)) * env;
    this._r = (r + rise * ((to < 0 ? 0 : this._ringR[to]) - r)) * env;

    // The next grain's start: hops into this step, then frames from here.
    const next = this._hop + 1 - (onGrid ? this._win * this._hops : 0);
    const origin = onGrid ? this._grid.left - this._grid.step : -this._winPos;
    const toNext = onGrid && next >= this._hops ? left + 1 : nearestFrame(origin + next * width);
    // Never over twice its pace: a hop the clock has left behind catches up.
    this._phase += Math.min((1 - this._phase) / Math.max(1, toNext), 2 / width);
    this._winPos++;
    if (!onGrid && left <= 0) this._hold(NONE);
  }

  /** One step of the past, sample for sample, between REPEAT's edges. */
  _shuffleSample(ahead) {
    const left = this._onGrid ? Math.max(0, ahead) : this._winFrames - 1 - this._winPos;
    const pos = this._winPos;
    const open = pos < this._fade ? Math.sin((pos / this._fade) * HALF_PI) : 1;
    const env = this._window(left, open);
    const i = this._ringAt(this._lag);
    this._l = this._ringL[i] * env;
    this._r = this._ringR[i] * env;
    this._winPos++;
    if (!this._onGrid && left <= 0) this._nextStep();
  }

  /** The level `open`, closing over the last 3 ms of the `left` frames still to
   * come. Never steeper than such an edge is at its steepest, wherever a jump of
   * the grid puts its end. */
  _window(left, open = 1) {
    let level = open;
    if (left < this._fade) {
      level *= Math.sin((left / this._fade) * HALF_PI);
      this._handBack();
    }
    const steepest = HALF_PI / this._fade;
    const d = level - this._level;
    this._level = d > steepest ? this._level + steepest : d < -steepest ? this._level - steepest : level;
    return this._level;
  }

  /** Where the ring holds the sample `lag` frames old, -1 = no longer. */
  _ringAt(lag) {
    if (lag > this._reach) return -1;
    const i = this._w - 1 - lag;
    return i < 0 ? i + this._ringLen : i;
  }

  // --- mix ---

  /** SEND passes the voice alone. INSERTED, the voice replaces the dry:
   * in·(1 − m·duck) + voice·m, with m = MIX × depth. */
  _mixSample(dryL, dryR, mixTarget, duckStep) {
    this._moveDuck(duckStep);
    if (this._inserted) {
      const dm = mixTarget - this._mix;
      // Snap the last hair: a one-pole never arrives, and its tail would
      // crawl into denormals at MIX 0.
      this._mix = dm > -1e-5 && dm < 1e-5 ? mixTarget : this._mix + dm * this._mixCoef;
    }
    if (this._grinding()) {
      this._grindSample(dryL, dryR);
      return;
    }
    const depth = this._depth;
    if (!this._inserted) {
      this._l *= depth;
      this._r *= depth;
      return;
    }
    const m = this._mix * depth;
    const keep = 1 - this._mix * this._dryDepth * this._duck;
    this._l = dryL * keep + this._l * m;
    this._r = dryR * keep + this._r * m;
  }

  /** The dry's way down under a block, and back. Between two blocks that touch
   * it stays down, so there its depth ramps from one to the other. A SEND has
   * no dry of its own, but its grinders work on what an insert would hear. */
  _moveDuck(duckStep) {
    const depth = this._depth;
    const dd = depth - this._dryDepth;
    if (this._duck === 0 || (dd <= duckStep && dd >= -duckStep)) this._dryDepth = depth;
    else this._dryDepth += dd > 0 ? duckStep : -duckStep;
    const duckTarget = this._duckTarget;
    if (this._duck < duckTarget) {
      this._duck += duckStep;
      if (this._duck > 1) this._duck = 1;
    } else if (this._duck > duckTarget) {
      this._duck -= duckStep;
      if (this._duck < 0) this._duck = 0;
    }
  }

  // --- GRIND ---

  _grinding() {
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) if (grinders[i].amount > 0) return true;
    return false;
  }

  /** The device's full-wet signal through the chain, then to its route: an
   * insert blends it by MIX, a SEND takes back the dry no grinder touched. */
  _grindSample(dryL, dryR) {
    const x = this._ground;
    const through = 1 - this._dryDepth * this._duck;
    x.l = dryL * through + this._l * this._depth;
    x.r = dryR * through + this._r * this._depth;
    let untouched = 1;
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) {
      const g = grinders[i];
      if (g.amount === 0) continue;
      g.pass(x, this._grid);
      untouched *= 1 - g.amount;
    }
    if (this._inserted) {
      this._l = dryL * (1 - this._mix) + x.l * this._mix;
      this._r = dryR * (1 - this._mix) + x.r * this._mix;
    } else {
      this._l = x.l - untouched * through * dryL;
      this._r = x.r - untouched * through * dryR;
    }
  }

  /** What the panel draws: the step playing (-1 = none, at rest too), a bit per
   * sounding blade, and whether the running step has reached PEAK. */
  _publishStatus() {
    const stepping = this._modeRaw === STEP && !this._resting && this._lastIdx >= 0;
    const step = stepping ? this._playing.stepAt(this._lastIdx) : -1;
    let blades = this._cut === NONE ? 0 : 1 << this._cut;
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) if (grinders[i].holding) blades |= 1 << grinders[i].row;
    if (this._status[STATUS_STEP] !== step) Atomics.store(this._status, STATUS_STEP, step);
    if (this._status[STATUS_BLADES] !== blades) Atomics.store(this._status, STATUS_BLADES, blades);
    const loud = this._modeRaw === CHANCE && this._peakRaw > 0 && this._loudEnough(this._hearing) ? 1 : 0;
    if (this._status[STATUS_PEAK] !== loud) Atomics.store(this._status, STATUS_PEAK, loud);
  }

  process(inputs, outputs) {
    if (!this._alive) return false;
    const outL = outputs[0][0];
    const outR = outputs[0][1] ?? outL;
    const n = outL.length;
    const inBus = inputs[0] ?? [];
    const inL = inBus[0];
    const inR = inBus[1] ?? inL;

    const spb = 60 / this._clock.bpm;
    this._stepFrames = (DIV_BEATS[this._divRaw | 0] || 1) * spb * sampleRate;
    const boundary = this._findBoundary(spb, n);
    // Block-relative offset of the boundary ahead.
    let next = boundary < 0 ? this._ahead : boundary;
    this._grid.step = this._stepFrames;
    this._grid.left = this._left;
    this._grid.send = !this._inserted;
    if (!this._planned && next - this._fade < n) {
      if (boundary < 0) this._planStep(this._lastIdx + 1, this._boundaryFrame(this._lastIdx + 1));
      else this._planStep(this._lastIdx, currentFrame + boundary);
    }
    const keyed = this._keyed;
    if (keyed) this._listen(this._keyPeak(n), next);
    const trig = this._pendingTrig;
    this._pendingTrig = NONE;
    const mixTarget = this._mixRaw / 127;
    const duckStep = 1 / this._fade;
    // Indexed loops throughout: a for-of in here would make an iterator a pass.
    const grinders = this._grinders;
    for (let i = 0; i < grinders.length; i++) {
      const g = grinders[i];
      if (g.amount > 0) g.follow(this._blades[g.name], this._glideCoef);
      if (g.pressed) this._fireGrind(g);
    }

    for (let s = 0; s < n; s++) {
      const dryL = inL ? inL[s] : 0;
      const dryR = inL ? inR[s] : 0;
      // History first, so a capture at this offset includes this sample.
      this._ringL[this._w] = dryL;
      this._ringR[this._w] = dryR;
      this._w = this._w + 1 === this._ringLen ? 0 : this._w + 1;

      if (s === boundary) {
        next += this._stepFrames;
        this._grid.left += this._stepFrames;
        this._planned = false;
        this._turnStep();
        this._turnScene(currentFrame + s);
      }
      if (!keyed) this._listen(Math.max(Math.abs(dryL), Math.abs(dryR)), next - s);
      // TRIG is immediate, retrigger included, and outranks a boundary on
      // the block's first sample.
      if (trig !== NONE && s === 0) this._startBlock(trig, this._len(CUT_BLADES[trig]), spb, false);
      else if (s === boundary) this._resolveStep(spb);
      if (s === boundary) this._resolveGrind();

      this._cutSample(next - 1 - s);
      for (let i = 0; i < grinders.length; i++) grinders[i].advance(duckStep);
      this._mixSample(dryL, dryR, mixTarget, duckStep);
      this._grid.left--;
      outL[s] = this._l;
      outR[s] = this._r;
    }
    this._publishStatus();
    return true;
  }
}

registerProcessor("leatherface", LeatherfaceProcessor);
