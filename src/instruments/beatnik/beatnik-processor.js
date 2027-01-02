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

import { createMidiDrain } from "./worklet-drain.js";

// BEATNIK — nine one-shot analog-modeled drum voices, pure-JS engine. Any of
// them can play a sample in its synth's place (SampleVoice).
// Triggers land SAMPLE-ACCURATELY inside the block: frame-stamped events keep
// their in-block offset (live events play at sample 0). Other instruments
// apply events at block start (constant ≤2.9 ms quantum, see docs/dsp-audit.md)
// — drums are the case where that quantum is worth retiring, and a greenfield
// per-sample render loop gets it for free.

// Param indices — MUST match types/beatnik-params.ts. PARAM_COUNT is the
// untyped twin tsc can't see; the check:conventions script guards it.
const KICK_TUNE = 0;
const KICK_PUNCH = 1;
const KICK_DECAY = 2;
const KICK_LEVEL = 3;
const SNARE_TUNE = 4;
const SNARE_SNAP = 5;
const SNARE_DECAY = 6;
const SNARE_LEVEL = 7;
const CLAP_TONE = 8;
const CLAP_DECAY = 9;
const CLAP_LEVEL = 10;
const CH_TONE = 11; // born HAT_TONE — index baked into saved presets
const CH_DECAY = 12;
const CH_LEVEL = 13;
const OH_DECAY = 14;
const OH_LEVEL = 15;
const TOM_TUNE = 16;
const TOM_DECAY = 17;
const TOM_LEVEL = 18;
const ACCENT = 19;
const RIM_TUNE = 20;
const RIM_DECAY = 21;
const RIM_LEVEL = 22;
const RIDE_TONE = 23;
const RIDE_DECAY = 24;
const RIDE_LEVEL = 25;
const CRASH_TONE = 26;
const CRASH_DECAY = 27;
const CRASH_LEVEL = 28;
// Per-voice receive notes (raw value = the MIDI note; tom answers base ±2).
const KICK_NOTE = 29;
const SNARE_NOTE = 30;
const CLAP_NOTE = 31;
const CH_NOTE = 32;
const OH_NOTE = 33;
const TOM_NOTE = 34;
const RIM_NOTE = 35;
const RIDE_NOTE = 36;
const CRASH_NOTE = 37;
const OH_TONE = 38; // CH kept index 11 when the hats' shared TONE split
// Separate outs: 0/1 route flags, contiguous in voice order — a routed voice
// renders to its own output (1 + voice index) instead of the main sum.
const KICK_ROUTE = 39; // ..CRASH_ROUTE 47 (read as KICK_ROUTE + voice index)
const KICK_DRIVE = 48;
// Sample voices, three runs in voice order (read as base + voice index).
const KICK_SMP_TUNE = 49; // ..CRASH_SMP_TUNE 57
const KICK_SMP_DECAY = 58; // ..CRASH_SMP_DECAY 66
const KICK_SMP_LEVEL = 67; // ..CRASH_SMP_LEVEL 75
const PARAM_COUNT = 76;

const TWO_PI = 2 * Math.PI;

// Frame stamps wrap mod 2^24 (src/midi/types.ts FRAME_WRAP).
const FRAME_WRAP = 1 << 24;
const HALF_WRAP = 1 << 23;

// Raw 0..127 → [lo, hi], exponential (the engine owns the unit mapping; the
// controller always sends raw values).
const expMap = (raw, lo, hi) => lo * Math.pow(hi / lo, raw / 127);

// T60 seconds → per-sample decay multiplier (reaches −60 dB after t60).
const LN_1000 = Math.log(1000);
const decayK = (t60) => Math.exp(-LN_1000 / (t60 * sampleRate));

// xorshift32 — mirrors dsp/oscillator.h NoiseKernel (same shift triplet).
// Free-running unless its voice calls `reset()`, which replays the sequence
// from the seed.
const makeNoise = (seed) => {
  let s = seed >>> 0;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return (s / 4294967295) * 2 - 1;
  };
  next.reset = () => {
    s = seed >>> 0;
  };
  return next;
};

// Half-band 2x decimator — mirrors dsp/oversampling.h (HalfBand, its History and
// HalfBandDecimator), taps verbatim: the design recipe is there. The taps sit at
// offsets ±1, ±3, ±5 ... from the centre; every other one is zero.
const HALF_BAND_TAPS = [
  0.316525837,
  -0.0999303378,
  0.0543916031,
  -0.0326654286,
  0.0206931645,
  -0.0120864610,
  0.00730537390,
  -0.00423375073,
];
const HALF_BAND_CENTRE = 0.5;
const HALF_BAND_PAIRS = HALF_BAND_TAPS.length;
const HALF_BAND_SIZE = 2 * HALF_BAND_PAIRS;
// Frames the output lags the first of the two samples it was made from.
const HALF_BAND_DELAY = HALF_BAND_PAIRS - 1;

// The last SIZE samples of a stream, newest at age 0. Every write lands twice,
// SIZE apart, so a read never wraps and nothing is shifted.
class HalfBandHistory {
  constructor() {
    this._x = new Float64Array(2 * HALF_BAND_SIZE);
    this._head = 0;
  }

  push(sample) {
    const head = (this._head === 0 ? HALF_BAND_SIZE : this._head) - 1;
    this._x[head] = sample;
    this._x[head + HALF_BAND_SIZE] = sample;
    this._head = head;
  }

  at(age) {
    return this._x[this._head + age];
  }

  // The odd-offset taps over the whole history.
  convolve() {
    const x = this._x;
    const mid = this._head + HALF_BAND_PAIRS;
    let sum = 0;
    for (let i = 0; i < HALF_BAND_PAIRS; i++) sum += HALF_BAND_TAPS[i] * (x[mid - 1 - i] + x[mid + i]);
    return sum;
  }

  reset() {
    this._x.fill(0);
    this._head = 0;
  }
}

class HalfBandDecimator {
  constructor() {
    this._firsts = new HalfBandHistory();
    this._seconds = new HalfBandHistory();
  }

  // Takes the two 2x-rate samples of one output frame, oldest first.
  decimate(first, second) {
    this._firsts.push(first);
    this._seconds.push(second);
    return this._seconds.convolve() + HALF_BAND_CENTRE * this._firsts.at(HALF_BAND_DELAY);
  }

  reset() {
    this._firsts.reset();
    this._seconds.reset();
  }
}

// Trigger-time params SNAP (fresh-voice rule: attacks stay percussive); only
// the nine LEVELs smooth per sample (~10 ms one-pole against knob zipper).
const LVL_ALPHA = 1 - Math.exp(-1 / (0.01 * sampleRate));

// Kick: a two-stage pitch envelope (a fast knock over a slow sag), a body that
// holds before it decays, and a click that is the same burst on every hit.
// PUNCH scales both pitch depths and the click; the times are fixed by design.
const KICK_KNOCK_ST = 36; // knock: semitones above f0 at full PUNCH
const KICK_KNOCK_K = decayK(0.04); // knock T60 40 ms — the hit itself
const KICK_SAG_ST = 10; // sag: semitones above f0 at full PUNCH
const KICK_SAG_K = decayK(0.18); // sag T60 180 ms — the body settling onto f0
const KICK_HOLD_MAX = 0.03; // seconds at full level before the decay, at most
const KICK_HOLD_SHARE = 0.15; // ...and never more than this share of the T60
const KICK_BODY_GAIN = 1.8; // tanh pre-gain at DRIVE 0
const KICK_DRIVE_OCT = 3; // octaves of pre-gain DRIVE adds at full throw (x8)
const KICK_CLICK_K = decayK(0.008); // click T60 8 ms
const KICK_CLICK_SEED = 0xd1ce5eed; // the burst every hit replays
const KICK_CLICK_LP_HZ = 5000; // one-pole lowpass on the burst
const KICK_CLICK_ALPHA = 1 - Math.exp((-TWO_PI * KICK_CLICK_LP_HZ) / sampleRate);
// Seats the burst's 2-8 kHz energy, after the kick's VOICE_TRIM, on the mean of
// the free-running white burst it replaced. Rescale it if that trim moves.
const KICK_CLICK_GAIN = 1.36;

// Snare: two sines that bend down onto their pitch, under full-band noise that
// cracks (a short burst) and then trails off. SNAP balances the two. The tones
// ring a fixed time; DECAY shapes the noise tail only, like the 808's SNAPPY.
// Tones and tail hold at full level for a few ms, and the sum goes through a
// saturator: at the same peak the unsaturated voice measured 2 dB thinner than
// the one it replaced (the noise onset alone set the peak), and its peak
// wandered 1.9 dB from hit to hit. Saturated it carries 6 dB more body and
// every hit peaks alike.
const SNARE_PARTNER_RATIO = 1.83; // second tone over the first, inharmonic, 808-ish
const SNARE_PARTNER_GAIN = 0.8; // second tone's level against the first
const SNARE_TONE_GAIN = 0.55; // level of the tone pair
const SNARE_TONE_T60 = 0.15; // seconds the tones ring
const SNARE_TONE_K = decayK(SNARE_TONE_T60);
const SNARE_BEND_ST = 5; // semitones above pitch at the strike, both tones
const SNARE_BEND_T60 = 0.03; // seconds the bend takes to settle
const SNARE_BEND_K = decayK(SNARE_BEND_T60);
const SNARE_NOISE_HP_HZ = 1000; // highpass corner: keeps the noise off the body
const SNARE_NOISE_HP_Q = Math.SQRT1_2; // flat (Butterworth) highpass
const SNARE_NOISE_LP_HZ = 8000; // one-pole lowpass: takes the edge off the fizz
const SNARE_NOISE_ALPHA = 1 - Math.exp((-TWO_PI * SNARE_NOISE_LP_HZ) / sampleRate);
const SNARE_CRACK_GAIN = 1.0; // the crack's level against the tail's
const SNARE_CRACK_T60 = 0.02; // seconds the crack lasts
const SNARE_CRACK_K = decayK(SNARE_CRACK_T60);
const SNARE_HOLD = Math.round(0.006 * sampleRate); // samples at full level before tones and tail decay
// tanh(SNARE_SAT · x) on the tone + noise sum, ahead of velocity and LEVEL, so
// the colour is the same at every velocity. Runs at 1x like the rim's: the
// tones are low and the rest is noise, whose aliases are more noise.
const SNARE_SAT = 2;
// Makes SNAP 0 (tones alone) and SNAP 127 (noise alone) equally loud THROUGH
// the saturator: the same RMS over the first 50 ms at INIT. Refit it when any
// constant above moves.
const SNARE_NOISE_GAIN = 1.2;
// RBJ highpass; b2 === b0.
const SN_HP = (() => {
  const w0 = (TWO_PI * SNARE_NOISE_HP_HZ) / sampleRate;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * SNARE_NOISE_HP_Q);
  const a0 = 1 + alpha;
  return { b0: (1 + cw) / 2 / a0, b1: -(1 + cw) / a0, a1: (-2 * cw) / a0, a2: (1 - alpha) / a0 };
})();

// Clap: one noise source through two bandpasses at the same centre. The
// STRIKES path is chopped into hands landing one after the other; the TAIL
// path (the room) opens with the first hand and is the only one DECAY shapes.
// The sum goes through a saturator, as on the snare and for the same reason;
// the hands are cut short enough that the gaps between them stay 9 dB deep.
const CLAP_STRIKES = 3; // hands
const CLAP_SPACING = Math.round(0.011 * sampleRate); // samples between two hands
const CLAP_STRIKE_Q = 0.9; // strikes bandpass width
const CLAP_STRIKE_T60 = 0.015; // seconds, between two hands
const CLAP_STRIKE_K = decayK(CLAP_STRIKE_T60);
const CLAP_BODY_T60 = 0.12; // seconds, after the last hand
const CLAP_BODY_K = decayK(CLAP_BODY_T60);
const CLAP_TAIL_Q = 0.7; // tail bandpass width
const CLAP_TAIL_GAIN = 0.25; // the tail's level against the strikes'
const CLAP_GAIN = 1.8; // both paths, into the saturator
const CLAP_SAT = 4; // tanh(CLAP_SAT · x) on the sum, at 1x: the source is noise

// PolyBLEP residual — the house band-limiting idiom (template-processor.js /
// dsp/oscillator.h). The metal banks' squares alias audibly without it.
const polyBlep = (t, dt) => {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
};

// Metal voices (hats, ride, crash): a MetalBank each, struck from the same
// phases on every hit. A bandpassed square is a train of short pulses, so the
// peak is whichever pulses coincide in the first milliseconds: left running,
// the banks swung up to 9 dB from hit to hit.
// The *_START sets are SEARCHED, not drawn by feel (the house rule for stacked
// copies, see unisonStartPhase in dsp/constants.h): the best of 2500 random
// draws each, scored by the worst peak-over-RMS of the opening window across
// five TONE settings. Search them again if the frequencies, the filters or the
// hold move. One phase per square, in the order of the bank's frequencies.
const HAT_FREQS = [205.3, 304.4, 369.99, 522.7, 540, 800]; // Hz at scale 1: the 808-ish inharmonic six
const HAT_FREQS_B = [261.7, 333.1, 441.3, 607.9, 677.5, 911.3]; // a second inharmonic six, hats only: a denser sizzle
const HAT_BANK_FREQS = [...HAT_FREQS, ...HAT_FREQS_B]; // the hats' twelve, in HAT_START's order
const METAL_NORM = 6; // divides every bank's sum, whatever its size
const METAL_TONE_COMP = 0.45; // level ∝ scale^-this: a lower bank leaves less of each square in the fixed band

// Hats: twelve squares through a 10 kHz sizzle band and a softer 7 kHz one.
// CH and OH each own a MetalBank — retuning one never bends the other's
// ringing tail; a CH hit still chokes the OH tail through a ~3 ms fade
// (dsp-audit's two-stage-fade idiom).
const HAT_BANDS = [[10000, 1.1, 1], [7000, 1.5, 0.5]]; // parallel bandpasses: [Hz, Q, gain]
const HAT_HP_HZ = 6000; // highpass corner after the bands
const HAT_START = [0.384, 0.804, 0.504, 0.177, 0.291, 0.847, 0.504, 0.497, 0.755, 0.338, 0.388, 0.856]; // searched
// The OH's own searched set: on the CH's, a CH and an OH struck on the same
// frame were the same signal and summed to +6 dB; on this one they sum to
// +2.3 dB at worst across TONE, as two different voices should.
const OH_START = [0.218, 0.984, 0.821, 0.459, 0.058, 0.097, 0.58, 0.788, 0.617, 0.057, 0.232, 0.332]; // searched
const HAT_HOLD = Math.round(0.004 * sampleRate); // samples at full level before the decay
const HAT_CHOKE_K = decayK(0.003);
const HAT_MAKEUP = 3.0; // the hat bands keep little of a square's energy

// Rim: two parallel resonant bandpasses (f0 + 3.4·f0, Q 8) rung by a ~4 ms
// noise burst — the 808 rimshot's clicky pitched knock. The burst is reseeded
// at every trigger: over 4 ms, a different draw is a different level.
const RIM_BURST = Math.round(0.004 * sampleRate);
const RIM_MAKEUP = 10.0; // Q8 bands pass little of the burst; tanh soft-caps the onset

// Cymbals: each voice OWNS a metallic bank (retuning one never bends another
// voice's ringing tail) with a fast transient env over the main tail. Six
// squares are dense enough this low; both use HAT_FREQS.
const RIDE_BANDS = [[6500, 1.0, 1]]; // [Hz, Q, gain]
const RIDE_HP_HZ = 4000; // highpass corner after the band
const RIDE_START = [0.242, 0.527, 0.496, 0.799, 0.41, 0.998]; // searched
const CRASH_BANDS = [[4500, 0.7, 1]]; // [Hz, Q, gain]
const CRASH_HP_HZ = 3000; // highpass corner after the band
const CRASH_START = [0.107, 0.011, 0.87, 0.636, 0.141, 0.677]; // searched
const RIDE_PING_K = decayK(0.08);
const CRASH_BLOOM_K = decayK(0.15);
const CYM_MAKEUP = 2.5;

// Tom: mild fixed pitch envelope (~4 st over ~80 ms) + a lowpassed noise skin
// transient (~50 ms) over the tunable sine body.
const TOM_PITCH_K = decayK(0.08);
const TOM_NOISE_K = decayK(0.05);
const TOM_NOISE_ALPHA = 1 - Math.exp((-TWO_PI * 2000) / sampleRate);

// Feedback-state denormal flush (the VERB idiom — JS has no FTZ either).
const flush = (v) => (v > -1e-15 && v < 1e-15 ? 0 : v);

// Dead-voice floor: −80 dB. Exponential tails then deactivate instead of
// rendering forever in subnormal territory (JS has no FTZ either).
const ENV_FLOOR = 1e-4;

// The kick and the tom restart their sine on the spot. Struck while it rings,
// the new hit starts at once, its attack untouched; what was sounding is held
// where it stood and ramps to zero under it, in place of stepping there. A
// straight line has the smallest step any 3 ms fade can have, and a hit inside
// a fade carries the whole sum on, so nothing is ever cut. (A second body
// ringing out costs a render and cuts again on the third hit.) The snare holds
// its tones the same way, but ahead of its saturator (_triggerSnare).
const CUT_TAIL = Math.round(0.003 * sampleRate); // frames a cut-off hit takes to fade
class CutTail {
  constructor() {
    this._out = 0; // the last sample that went through over()
    this._from = 0; // where the hit before this one was cut off
    this._left = 0; // frames its fade still has to run
  }

  // A new hit, on a voice that is `ringing` or silent. Returns what it cuts off.
  strike(ringing) {
    this.hold(ringing ? this._out : 0);
    return this._out;
  }

  // Ramps to zero from here.
  hold(from) {
    this._out = from;
    this._from = from;
    this._left = from === 0 ? 0 : CUT_TAIL;
  }

  // One frame of the voice, with what is left of the hit it cut off.
  over(hit) {
    if (this._left > 0) hit += (this._from * this._left--) / (CUT_TAIL + 1);
    this._out = hit;
    return hit;
  }
}

// One metallic bank: polyBLEP squares summed through parallel bandpasses, then
// one highpass. `strike()` restarts it from its start phases with silent
// filters, so every hit at one TONE is the same hit. Instantiated per VOICE —
// CH, OH, ride, crash (constructor only — process() stays allocation-free).
class MetalBank {
  // freqs: Hz at scale 1 · bands: [Hz, Q, gain] each · startPhases: 0..1, one per square
  constructor(freqs, bands, hpHz, startPhases) {
    this._freqs = Float64Array.from(freqs);
    this._start = Float64Array.from(startPhases);
    this._phases = Float64Array.from(startPhases);
    this._inc = new Float64Array(freqs.length); // set by strike()
    this._comp = 1;
    const n = bands.length;
    this._bpB0 = new Float64Array(n); // b1 = 0, b2 = -b0 for an RBJ bandpass
    this._bpA1 = new Float64Array(n);
    this._bpA2 = new Float64Array(n);
    this._bpGain = new Float64Array(n);
    this._bpZ1 = new Float64Array(n);
    this._bpZ2 = new Float64Array(n);
    for (let b = 0; b < n; b++) {
      const [hz, q, gain] = bands[b];
      const w0 = (TWO_PI * hz) / sampleRate;
      const alpha = Math.sin(w0) / (2 * q);
      const a0 = 1 + alpha;
      this._bpB0[b] = alpha / a0;
      this._bpA1[b] = (-2 * Math.cos(w0)) / a0;
      this._bpA2[b] = (1 - alpha) / a0;
      this._bpGain[b] = gain;
    }
    const w1 = (TWO_PI * hpHz) / sampleRate;
    const cw = Math.cos(w1);
    const al = Math.sin(w1) / (2 * Math.SQRT1_2);
    const h0 = 1 + al;
    this._hpB0 = (1 + cw) / 2 / h0; // b2 === b0 for an RBJ highpass
    this._hpB1 = -(1 + cw) / h0;
    this._hpA1 = (-2 * cw) / h0;
    this._hpA2 = (1 - al) / h0;
    this._hpZ1 = 0;
    this._hpZ2 = 0;
  }

  // Start a hit at `scale` (TONE, as a frequency ratio).
  strike(scale) {
    for (let k = 0; k < this._inc.length; k++) this._inc[k] = (this._freqs[k] * scale) / sampleRate;
    this._phases.set(this._start);
    this._bpZ1.fill(0);
    this._bpZ2.fill(0);
    this._hpZ1 = 0;
    this._hpZ2 = 0;
    this._comp = Math.pow(scale, -METAL_TONE_COMP);
  }

  render() {
    const phases = this._phases;
    const incs = this._inc;
    let metal = 0;
    for (let k = 0; k < phases.length; k++) {
      const inc = incs[k];
      let t = phases[k];
      let s = t < 0.5 ? 1 : -1;
      s += polyBlep(t, inc); // rising edge at 0
      let t2 = t - 0.5;
      if (t2 < 0) t2 += 1;
      s -= polyBlep(t2, inc); // falling edge at 0.5
      metal += s;
      t += inc;
      if (t >= 1) t -= 1;
      phases[k] = t;
    }
    metal /= METAL_NORM;
    let yb = 0;
    for (let b = 0; b < this._bpB0.length; b++) {
      const b0 = this._bpB0[b];
      const y = b0 * metal + this._bpZ1[b];
      this._bpZ1[b] = flush(-this._bpA1[b] * y + this._bpZ2[b]);
      this._bpZ2[b] = flush(-b0 * metal - this._bpA2[b] * y);
      yb += this._bpGain[b] * y;
    }
    const yh = this._hpB0 * yb + this._hpZ1;
    this._hpZ1 = flush(this._hpB1 * yb - this._hpA1 * yh + this._hpZ2);
    this._hpZ2 = flush(this._hpB0 * yb - this._hpA2 * yh);
    return yh * this._comp;
  }
}

const MAX_PENDING = 64;

// Per-voice trims, in `_mix` index order. Every voice is tuned at the INIT
// state, velocity 127, to the MEDIAN peak over 32 hits on the main output
// (dBFS, ±0.3):
//   kick −4 · snare −5 · clap −6 · tom −5 · rim −7
//   CH −10 · OH −10 · ride −10 · crash −7
// The metal voices have a level to tune to because every hit starts from the
// same phases: their max peak is their median.
// Check: npm run measure:beatnik -- --targets
const VOICE_TRIM = [
  1.05, // kick
  1.02, // snare
  0.91, // clap
  0.94, // CH
  0.91, // OH
  1.14, // tom
  1.56, // rim
  1.27, // ride
  1.15, // crash
];
const OUT_GAIN = 0.7; // seats the kit — the mixer strip owns the rest

// Voice indices: worklet output − 1, VOICE_TRIM order, every per-voice param run.
const KICK = 0;
const SNARE = 1;
const CLAP = 2;
const CH = 3;
const OH = 4;
const TOM = 5;
const RIM = 6;
const RIDE = 7;
const CRASH = 8;
const VOICE_COUNT = 9;

// Sample voices: any voice can hold a sample, and its triggers then play that
// instead of the synth. Their level contract is the recording itself — no
// VOICE_TRIM, no OUT_GAIN: at TUNE 64, DECAY 127, LEVEL 127 and velocity 127 the
// output is the buffer, bit for bit, up to its closing fade.
const SMP_FADE = Math.round(0.003 * sampleRate); // frames a released head, or the end of a buffer, takes to reach zero
const SMP_HOLD = Math.round(0.005 * sampleRate); // frames at full level before the decay
const SMP_RAW_PER_ST = 5; // TUNE: raw steps per semitone around 64...
const SMP_ST_MAX = 12; // ...and its reach, either way
const SMP_DECAY_OFF = 127; // raw DECAY that means the whole sample
const MAX_RETIRED = 32; // replaced samples waiting for their last head to fade

// One read head over a buffer. It holds its own references, so a head fading
// out keeps reading the sample it started on after its voice holds another.
class SampleHead {
  constructor() {
    this.active = false;
    this.left = 0; // the frame last rendered
    this.right = 0;
    this._bufL = null;
    this._bufR = null;
    this._frames = 0;
    this._pos = 0;
    this._rate = 1;
    this._tail = 1; // frames of the closing fade
    this._hold = 0;
    this._env = 1;
    this._envK = 1;
    this._gain = 0;
    this._fadeLeft = 0; // frames left of a release; 0 = not released
  }

  // Whether it has rendered anything since `start`.
  get started() {
    return this._pos > 0;
  }

  get fadeLeft() {
    return this._fadeLeft;
  }

  reads(sample) {
    return this.active && this._bufL === sample.left;
  }

  start(sample, rate, envK, gain) {
    this._bufL = sample.left;
    this._bufR = sample.right;
    this._frames = sample.frames;
    this._tail = Math.min(SMP_FADE, sample.frames);
    this._pos = 0;
    this._rate = rate;
    this._hold = SMP_HOLD;
    this._env = 1;
    this._envK = envK;
    this._gain = gain;
    this._fadeLeft = 0;
    this.active = sample.frames > 0;
  }

  release() {
    this._fadeLeft = SMP_FADE;
  }

  stop() {
    this.active = false;
    this._bufL = null;
    this._bufR = null;
  }

  render() {
    let g = this._gain * this._env;
    const left = this._frames - this._pos;
    if (left < this._tail) g *= left / this._tail;
    if (this._fadeLeft > 0) {
      this._fadeLeft--;
      g *= this._fadeLeft / SMP_FADE;
      if (this._fadeLeft === 0) {
        this.left = 0;
        this.right = 0;
        this.stop();
        return;
      }
    }
    if (this._rate === 1) {
      this.left = this._bufL[this._pos] * g;
      this.right = this._bufR[this._pos] * g;
    } else {
      // 4-point, 3rd-order Hermite (Catmull-Rom); the ends repeat their sample.
      const i1 = Math.floor(this._pos);
      const t = this._pos - i1;
      const last = this._frames - 1;
      const i0 = i1 > 0 ? i1 - 1 : 0;
      const i2 = i1 < last ? i1 + 1 : last;
      const i3 = i2 < last ? i2 + 1 : last;
      const w0 = ((2 - t) * t - 1) * t * 0.5;
      const w1 = ((3 * t - 5) * t * t + 2) * 0.5;
      const w2 = ((4 - 3 * t) * t + 1) * t * 0.5;
      const w3 = (t - 1) * t * t * 0.5;
      const l = this._bufL;
      const r = this._bufR;
      this.left = (w0 * l[i0] + w1 * l[i1] + w2 * l[i2] + w3 * l[i3]) * g;
      this.right = (w0 * r[i0] + w1 * r[i1] + w2 * r[i2] + w3 * r[i3]) * g;
    }
    if (this._hold > 0) this._hold--;
    else this._env *= this._envK;
    this._pos += this._rate;
    if (this._pos >= this._frames || this._env < ENV_FLOOR) this.stop();
  }
}

// A voice's sample side: the sample it holds, one head playing, two fading out —
// a third trigger inside a fade must not cut the head still fading.
class SampleVoice {
  constructor() {
    this.sample = null; // { left, right, frames }; null = the voice plays its synth
    this.level = 0; // smoothed LEVEL
    this.left = 0; // the frame last rendered
    this.right = 0;
    this._playing = new SampleHead();
    this._fading = [new SampleHead(), new SampleHead()];
  }

  get sounding() {
    return this._playing.active || this._fading[0].active || this._fading[1].active;
  }

  // Whether a head still sounding reads this sample.
  reads(sample) {
    return this._playing.reads(sample) || this._fading[0].reads(sample) || this._fading[1].reads(sample);
  }

  // Swap what the next trigger plays. What sounds now fades out on its own buffer.
  hold(sample) {
    this.release();
    this.sample = sample;
  }

  start(rate, envK, gain) {
    // Two triggers on one frame are one hit: the first has made no sound to fade.
    if (this._playing.started) this.release();
    this._playing.start(this.sample, rate, envK, gain);
  }

  release() {
    if (!this._playing.active) return;
    // The idle fading head takes over, else the one nearest silence.
    const a = this._fading[0];
    const b = this._fading[1];
    const k = !a.active || (b.active && a.fadeLeft <= b.fadeLeft) ? 0 : 1;
    const head = this._playing;
    this._playing = this._fading[k];
    this._fading[k] = head;
    this._playing.stop();
    head.release();
  }

  drop() {
    this.sample = null;
    this._playing.stop();
    this._fading[0].stop();
    this._fading[1].stop();
  }

  render(levelTarget) {
    this.level += LVL_ALPHA * (levelTarget - this.level);
    this.left = 0;
    this.right = 0;
    if (this._playing.active) this._add(this._playing);
    if (this._fading[0].active) this._add(this._fading[0]);
    if (this._fading[1].active) this._add(this._fading[1]);
  }

  _add(head) {
    head.render();
    this.left += head.left * this.level;
    this.right += head.right * this.level;
  }
}

class BeatnikProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._params = null;
    this._midi = null;
    this._alive = true;

    // Pending triggers for the current block (offset-sorted, preallocated).
    this._pOff = new Int32Array(MAX_PENDING);
    this._pNote = new Int32Array(MAX_PENDING);
    this._pVel = new Int32Array(MAX_PENDING);

    // KICK
    this._kActive = false;
    this._kEnv = 0;
    this._kHold = 0; // samples left at full level before the decay
    this._kKnock = 0; // pitch stages, in semitones above f0
    this._kSag = 0;
    this._kClick = 0;
    this._kClickLp = 0;
    this._kClickWait = 0; // frames until the click starts
    this._kPhase = 0;
    this._kF0 = 50;
    this._kDrive = KICK_BODY_GAIN;
    this._kAmpK = 0;
    this._kGain = 0;
    this._kNoise = makeNoise(KICK_CLICK_SEED);
    this._kDecim = new HalfBandDecimator();
    this._kCut = new CutTail();

    // SNARE — two bending sines + full-band noise, SNAP balances them.
    this._sActive = false;
    this._sTEnv = 0;
    this._sBend = 0; // semitones above pitch, both tones
    this._sNEnv = 0;
    this._sCrack = 0;
    this._sHold = 0;
    this._sP1 = 0;
    this._sP2 = 0;
    this._sF1 = 180;
    this._sF2 = 330;
    this._sToneShare = Math.SQRT1_2;
    this._sNoiseShare = Math.SQRT1_2;
    this._sAmpK = 0;
    this._sGain = 0;
    this._sZ1 = 0; // noise highpass
    this._sZ2 = 0;
    this._sLp = 0; // noise lowpass
    this._sNoise = makeNoise(0x5ead00d5);
    this._sCut = new CutTail(); // the tones, ahead of the saturator
    this._sRest = new CutTail(); // what of them a softer hit has no room for, after it

    // CLAP — one noise, two bandpasses: chopped strikes (s) + a parallel tail (t).
    this._cActive = false;
    this._cEnv = 0; // strikes
    this._cK = 0;
    this._cStrikesLeft = 0;
    this._cT = 0; // samples since the last strike
    this._cTailEnv = 0;
    this._cTailK = 0;
    this._cGain = 0;
    this._cB0s = 0;
    this._cA1s = 0;
    this._cA2s = 0;
    this._cZ1s = 0;
    this._cZ2s = 0;
    this._cB0t = 0;
    this._cA1t = 0;
    this._cA2t = 0;
    this._cZ1t = 0;
    this._cZ2t = 0;
    this._cNoise = makeNoise(0xc1a9c1a9);

    // Biquad coefficient scratch (bandpass; preallocated, written at trigger).
    this._bq = new Float32Array(3);

    // HATS — a MetalBank per hat (struck from the same phases every hit).
    this._chBank = new MetalBank(HAT_BANK_FREQS, HAT_BANDS, HAT_HP_HZ, HAT_START);
    this._ohBank = new MetalBank(HAT_BANK_FREQS, HAT_BANDS, HAT_HP_HZ, OH_START);
    this._chActive = false;
    this._chEnv = 0;
    this._chHold = 0; // samples left at full level before the decay
    this._chK = 0;
    this._chGain = 0;
    this._ohActive = false;
    this._ohEnv = 0;
    this._ohHold = 0;
    this._ohK = 0;
    this._ohGain = 0;

    // TOM — one mono voice, three pitches by note (a retrigger takes it over).
    this._tActive = false;
    this._tEnv = 0;
    this._tPEnv = 0;
    this._tNEnv = 0;
    this._tPhase = 0;
    this._tF0 = 120;
    this._tAmpK = 0;
    this._tGain = 0;
    this._tCut = new CutTail();
    this._tNz = 0;
    this._tNoise = makeNoise(0x70a070a1);

    // RIM — two parallel resonant bandpasses rung by a short noise burst.
    this._rimActive = false;
    this._rimEnv = 0;
    this._rimK = 0;
    this._rimGain = 0;
    this._rimBurst = 0;
    this._rimB0a = 0;
    this._rimA1a = 0;
    this._rimA2a = 0;
    this._rimZ1a = 0;
    this._rimZ2a = 0;
    this._rimB0b = 0;
    this._rimA1b = 0;
    this._rimA2b = 0;
    this._rimZ1b = 0;
    this._rimZ2b = 0;
    this._rimNoise = makeNoise(0x21b50ff5);

    // RIDE / CRASH — each owns a metallic bank.
    this._rideBank = new MetalBank(HAT_FREQS, RIDE_BANDS, RIDE_HP_HZ, RIDE_START);
    this._rdActive = false;
    this._rdEnv = 0;
    this._rdK = 0;
    this._rdPing = 0;
    this._rdGain = 0;
    this._crashBank = new MetalBank(HAT_FREQS, CRASH_BANDS, CRASH_HP_HZ, CRASH_START);
    this._crActive = false;
    this._crEnv = 0;
    this._crK = 0;
    this._crBloom = 0;
    this._crGain = 0;

    // Separate-out crossfades: per-voice main-mix share, one-pole smoothed
    // toward its target (1 = main sum, 0 = own output) so route flips never
    // click. Aux share is the complement.
    this._mainMix = new Float32Array(VOICE_COUNT).fill(1);
    this._mainTgt = new Float32Array(VOICE_COUNT).fill(1);
    // The in-block frame each crossfade last moved on: a voice's synth tail and
    // its sample can share a frame, and the crossfade steps once.
    this._mixedAt = new Int32Array(VOICE_COUNT).fill(-1);

    // Sample voices, in voice order.
    this._samples = Array.from({ length: VOICE_COUNT }, () => new SampleVoice());
    this._smpTgt = new Float64Array(VOICE_COUNT); // LEVEL targets
    // Replaced samples, and the voice whose heads may still read each one.
    this._retired = new Array(MAX_RETIRED).fill(null);
    this._retiredVoice = new Int32Array(MAX_RETIRED);
    this._retiredCount = 0;

    // Smoothed per-voice levels.
    this._lvlKick = 0;
    this._lvlSnare = 0;
    this._lvlClap = 0;
    this._lvlCh = 0;
    this._lvlOh = 0;
    this._lvlTom = 0;
    this._lvlRim = 0;
    this._lvlRide = 0;
    this._lvlCrash = 0;

    this.port.onmessage = (e) => {
      if (e.data && e.data.type === "__init_sab") {
        this._params = new Float32Array(e.data.paramBuffer);
        this._midi = createMidiDrain(e.data.midiBuffer);
      } else if (e.data && e.data.type === "__sample") {
        const { voice, left, right, frames } = e.data;
        this._swapSample(voice, { left, right, frames });
      } else if (e.data && e.data.type === "__sample_clear") {
        this._swapSample(e.data.voice, null);
      } else if (e.data && e.data.type === "__dispose") {
        // Returning false from process() lets the node be garbage collected.
        this._alive = false;
        for (const voice of this._samples) voice.drop();
      }
    };
  }

  _swapSample(v, sample) {
    const old = this._samples[v].sample;
    this._samples[v].hold(sample);
    // A full list leaves the sample to this thread's garbage collector.
    if (old === null || this._retiredCount === MAX_RETIRED) return;
    this._retired[this._retiredCount] = old;
    this._retiredVoice[this._retiredCount++] = v;
  }

  // Hand replaced samples back to the main thread, so that this one never
  // collects them. Transferring detaches the arrays: not while a head reads them.
  _returnRetired() {
    for (let k = this._retiredCount - 1; k >= 0; k--) {
      const { left, right } = this._retired[k];
      if (this._samples[this._retiredVoice[k]].reads(this._retired[k])) continue;
      const last = --this._retiredCount;
      this._retired[k] = this._retired[last];
      this._retiredVoice[k] = this._retiredVoice[last];
      this._retired[last] = null;
      this.port.postMessage({ type: "__sample_released", left, right }, [left.buffer, right.buffer]);
    }
  }

  // Drain note-ons due within this block into the pending list, keeping each
  // event's in-block sample offset (stamp 0 = live = play at sample 0).
  // Insertion-sorted by offset: events from mixed sources aren't ordered.
  _drain(blockLen) {
    const m = this._midi;
    const base = currentFrame % FRAME_WRAP;
    let n = 0;
    while (m.dequeueBefore(currentFrame + blockLen)) {
      const on = m.status === m.NOTE_ON && m.data2 > 0;
      if (!on) continue; // one-shot voices: note-offs carry no meaning
      let off = 0;
      const stamp = m.frame;
      if (stamp !== 0) {
        let d = stamp - base;
        if (d > HALF_WRAP) d -= FRAME_WRAP;
        else if (d < -HALF_WRAP) d += FRAME_WRAP;
        if (d > 0) off = d >= blockLen ? blockLen - 1 : d;
      }
      if (n >= MAX_PENDING) continue; // burst beyond 64 note-ons: drop extras
      const note = m.data1;
      const vel = m.data2;
      let j = n;
      while (j > 0 && this._pOff[j - 1] > off) {
        this._pOff[j] = this._pOff[j - 1];
        this._pNote[j] = this._pNote[j - 1];
        this._pVel[j] = this._pVel[j - 1];
        j--;
      }
      this._pOff[j] = off;
      this._pNote[j] = note;
      this._pVel[j] = vel;
      n++;
    }
    return n;
  }

  // Per-voice receive notes (params 29–37, edited by the panel steppers).
  // Every matching voice fires — two voices on one note layer deliberately;
  // unmapped notes are silent by design. Tom answers base ±2 at ∓/±5 st.
  _trigger(note, vel) {
    const p = this._params;
    // Velocity response: perceptual curve, depth set by ACCENT
    // (a=0: every hit equal; a=1: full pow-0.6 dynamics).
    const a = p[ACCENT] / 127;
    const gain = 1 - a + a * Math.pow(vel / 127, 0.6);
    if (note === (p[KICK_NOTE] | 0) && !this._playSample(KICK, p, gain, 0)) this._triggerKick(p, gain);
    if (note === (p[SNARE_NOTE] | 0) && !this._playSample(SNARE, p, gain, 0)) this._triggerSnare(p, gain);
    if (note === (p[CLAP_NOTE] | 0) && !this._playSample(CLAP, p, gain, 0)) this._triggerClap(p, gain);
    if (note === (p[CH_NOTE] | 0)) {
      this._chokeOpenHat();
      if (!this._playSample(CH, p, gain, 0)) this._triggerHat(p, gain, true);
    }
    if (note === (p[OH_NOTE] | 0) && !this._playSample(OH, p, gain, 0)) this._triggerHat(p, gain, false);
    const tomBase = p[TOM_NOTE] | 0;
    if (note === tomBase - 2) this._hitTom(p, gain, -5);
    else if (note === tomBase) this._hitTom(p, gain, 0);
    else if (note === tomBase + 2) this._hitTom(p, gain, 5);
    if (note === (p[RIM_NOTE] | 0) && !this._playSample(RIM, p, gain, 0)) this._triggerRim(p, gain);
    if (note === (p[RIDE_NOTE] | 0) && !this._playSample(RIDE, p, gain, 0)) this._triggerRide(p, gain);
    if (note === (p[CRASH_NOTE] | 0) && !this._playSample(CRASH, p, gain, 0)) this._triggerCrash(p, gain);
  }

  _hitTom(p, gain, semis) {
    if (!this._playSample(TOM, p, gain, semis)) this._triggerTom(p, gain, semis);
  }

  // Start the voice's sample, `semis` off its TUNE. False when it holds none:
  // the hit is then the synth's.
  _playSample(idx, p, gain, semis) {
    const voice = this._samples[idx];
    if (voice.sample === null) return false;
    const tune = (p[KICK_SMP_TUNE + idx] - 64) / SMP_RAW_PER_ST;
    const st = Math.max(-SMP_ST_MAX, Math.min(SMP_ST_MAX, tune)) + semis;
    const decay = p[KICK_SMP_DECAY + idx];
    // T60 30 ms at raw 0, 4 s at raw 126.
    const envK = decay >= SMP_DECAY_OFF ? 1 : decayK(expMap((decay * 127) / 126, 0.03, 4));
    voice.start(Math.pow(2, st / 12), envK, gain);
    return true;
  }

  // A closed hat, synth or sample, closes the open one, synth or sample: a
  // ~3 ms fade, never a hard cut (the two-stage-fade idiom). It starts at once,
  // even inside the OH's hold.
  _chokeOpenHat() {
    this._samples[OH].release();
    if (this._ohActive) {
      this._ohK = HAT_CHOKE_K;
      this._ohHold = 0;
    }
  }

  // Trim one voice's sample, then split it between the main sum and its own
  // output along the smoothed route crossfade. Returns the main-sum share.
  _mix(idx, sample, outputs, i) {
    const v = sample * VOICE_TRIM[idx];
    const mm = (this._mainMix[idx] += LVL_ALPHA * (this._mainTgt[idx] - this._mainMix[idx]));
    this._mixedAt[idx] = i;
    const am = 1 - mm;
    if (am > 1e-4) {
      const o = outputs[idx + 1];
      if (o && o[0]) {
        const y = v * am * OUT_GAIN;
        o[0][i] = y;
        if (o[1]) o[1][i] = y;
      }
    }
    return v * mm;
  }

  // Split one sample voice's frame along the same crossfade, adding to whatever
  // its synth tail has put in the voice's own output. Runs after every synth
  // voice of the frame. Returns the main-sum share, a factor for both channels.
  _mixSample(idx, voice, outputs, i) {
    if (this._mixedAt[idx] !== i) this._mainMix[idx] += LVL_ALPHA * (this._mainTgt[idx] - this._mainMix[idx]);
    const mm = this._mainMix[idx];
    const am = 1 - mm;
    if (am > 1e-4) {
      const o = outputs[idx + 1];
      if (o && o[0]) {
        o[0][i] += voice.left * am;
        if (o[1]) o[1][i] += voice.right * am;
      }
    }
    return mm;
  }

  // RBJ bandpass (constant 0 dB peak gain): b0 = alpha, b1 = 0, b2 = -b0.
  _bandpass(f, q) {
    const w0 = (TWO_PI * f) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this._bq[0] = alpha / a0;
    this._bq[1] = (-2 * Math.cos(w0)) / a0;
    this._bq[2] = (1 - alpha) / a0;
  }

  _triggerSnare(p, gain) {
    const f1 = expMap(p[SNARE_TUNE], 160, 260);
    this._sF1 = f1;
    this._sF2 = f1 * SNARE_PARTNER_RATIO;
    // Tone and noise are uncorrelated: an equal-power blend, so mid-SNAP
    // doesn't sag. The tone's cos(snap·π/2) is written as a sine, which lands
    // on exactly 0 at full SNAP.
    const snap = p[SNARE_SNAP] / 127;
    this._sToneShare = Math.sin((1 - snap) * 0.5 * Math.PI);
    this._sNoiseShare = Math.sin(snap * 0.5 * Math.PI);
    // The tones cut off fade inside the saturator, so a roll stays under its
    // ceiling (behind it, INIT's peaked 3 to 6 dB higher). The noise runs on
    // through a hit: nothing of it is cut. Velocity comes after the saturator,
    // so the tones are held where they come out as loud as they were; what a
    // softer hit's ceiling has no room for fades beside them.
    const cut = this._sCut.strike(this._sActive);
    const was = this._sGain * Math.tanh(SNARE_SAT * cut) + this._sRest.strike(this._sActive);
    const fits = Math.abs(was) < 0.999 * gain;
    if (fits) this._sCut.hold(Math.atanh(was / gain) / SNARE_SAT);
    this._sRest.hold(fits ? 0 : was - gain * Math.tanh(SNARE_SAT * cut));
    this._sAmpK = decayK(expMap(p[SNARE_DECAY], 0.06, 0.5));
    this._sP1 = 0;
    this._sP2 = 0;
    this._sTEnv = 1;
    this._sBend = SNARE_BEND_ST;
    this._sNEnv = 1;
    this._sCrack = SNARE_CRACK_GAIN;
    this._sHold = SNARE_HOLD;
    this._sGain = gain;
    this._sActive = true;
  }

  _triggerClap(p, gain) {
    const fc = expMap(p[CLAP_TONE], 600, 2000);
    this._bandpass(fc, CLAP_STRIKE_Q);
    this._cB0s = this._bq[0];
    this._cA1s = this._bq[1];
    this._cA2s = this._bq[2];
    this._bandpass(fc, CLAP_TAIL_Q);
    this._cB0t = this._bq[0];
    this._cA1t = this._bq[1];
    this._cA2t = this._bq[2];
    this._cStrikesLeft = CLAP_STRIKES - 1; // this trigger is the first
    this._cK = this._cStrikesLeft > 0 ? CLAP_STRIKE_K : CLAP_BODY_K;
    this._cT = 0;
    this._cEnv = 1;
    this._cTailK = decayK(expMap(p[CLAP_DECAY], 0.05, 0.6));
    this._cTailEnv = 1;
    this._cGain = gain;
    this._cActive = true;
  }

  _triggerRim(p, gain) {
    const f0 = expMap(p[RIM_TUNE], 300, 900);
    this._bandpass(f0, 8);
    this._rimB0a = this._bq[0];
    this._rimA1a = this._bq[1];
    this._rimA2a = this._bq[2];
    this._bandpass(f0 * 3.4, 8); // ≤ 3.06 kHz — far from Nyquist
    this._rimB0b = this._bq[0];
    this._rimA1b = this._bq[1];
    this._rimA2b = this._bq[2];
    this._rimK = decayK(expMap(p[RIM_DECAY], 0.025, 0.12));
    this._rimEnv = 1;
    this._rimBurst = RIM_BURST;
    this._rimNoise.reset(); // the same burst on every hit
    this._rimGain = gain;
    this._rimActive = true;
  }

  _triggerRide(p, gain) {
    this._rideBank.strike(expMap(p[RIDE_TONE], 0.6, 2.0));
    this._rdK = decayK(expMap(p[RIDE_DECAY], 0.4, 3.0));
    this._rdEnv = 1;
    this._rdPing = 1;
    this._rdGain = gain;
    this._rdActive = true;
  }

  _triggerCrash(p, gain) {
    // ×1.13 seats the crash bank apart from a same-TONE ride.
    this._crashBank.strike(expMap(p[CRASH_TONE], 0.6, 2.0) * 1.13);
    this._crK = decayK(expMap(p[CRASH_DECAY], 0.8, 4.0));
    this._crEnv = 1;
    this._crBloom = 1;
    this._crGain = gain;
    this._crActive = true;
  }

  _triggerHat(p, gain, closed) {
    // Each hat strikes ITS bank from its own TONE (×0.5 .. ×2, unity center).
    if (closed) {
      this._chBank.strike(expMap(p[CH_TONE], 0.5, 2.0));
      this._chK = decayK(expMap(p[CH_DECAY], 0.025, 0.2));
      this._chEnv = 1;
      this._chHold = HAT_HOLD;
      this._chGain = gain;
      this._chActive = true;
    } else {
      this._ohBank.strike(expMap(p[OH_TONE], 0.5, 2.0));
      this._ohK = decayK(expMap(p[OH_DECAY], 0.15, 1.2));
      this._ohEnv = 1;
      this._ohHold = HAT_HOLD;
      this._ohGain = gain;
      this._ohActive = true;
    }
  }

  _triggerTom(p, gain, semis) {
    this._tCut.strike(this._tActive);
    this._tF0 = expMap(p[TOM_TUNE], 70, 240) * Math.pow(2, semis / 12);
    this._tAmpK = decayK(expMap(p[TOM_DECAY], 0.08, 0.9));
    this._tPhase = 0; // sine restarts at a zero crossing
    this._tEnv = 1;
    this._tPEnv = 1;
    this._tNEnv = 1;
    this._tGain = gain;
    this._tActive = true;
  }

  _triggerKick(p, gain) {
    this._kCut.strike(this._kActive);
    this._kF0 = expMap(p[KICK_TUNE], 35, 90);
    const punch = p[KICK_PUNCH] / 127;
    this._kKnock = punch * KICK_KNOCK_ST;
    this._kSag = punch * KICK_SAG_ST;
    const t60 = expMap(p[KICK_DECAY], 0.05, 1.5);
    this._kAmpK = decayK(t60);
    this._kHold = Math.round(Math.min(KICK_HOLD_MAX, KICK_HOLD_SHARE * t60) * sampleRate);
    this._kDrive = KICK_BODY_GAIN * Math.pow(2, KICK_DRIVE_OCT * (p[KICK_DRIVE] / 127));
    this._kPhase = 0; // sine restarts at a zero crossing
    this._kDecim.reset();
    this._kEnv = 1;
    this._kClick = punch * KICK_CLICK_GAIN; // PUNCH also mixes the click transient
    this._kClickLp = 0;
    this._kClickWait = HALF_BAND_DELAY; // the body leaves its decimator that late
    this._kNoise.reset(); // the same burst on every hit
    this._kGain = gain;
    this._kActive = true;
  }

  process(_inputs, outputs) {
    if (!this._alive) return false;
    if (this._retiredCount > 0) this._returnRetired();

    const out = outputs[0];
    if (!this._params || !this._midi || !out) return true;

    const ch0 = out[0];
    const ch1 = out[1];
    const blockLen = ch0.length;
    const p = this._params;

    const pn = this._drain(blockLen);

    // Level targets, read once per block (smoothed per sample below).
    const tKick = p[KICK_LEVEL] / 127;
    const tSnare = p[SNARE_LEVEL] / 127;
    const tClap = p[CLAP_LEVEL] / 127;
    const tCh = p[CH_LEVEL] / 127;
    const tOh = p[OH_LEVEL] / 127;
    const tTom = p[TOM_LEVEL] / 127;
    const tRim = p[RIM_LEVEL] / 127;
    const tRide = p[RIDE_LEVEL] / 127;
    const tCrash = p[CRASH_LEVEL] / 127;
    let sampling = false;
    for (let v = 0; v < VOICE_COUNT; v++) {
      this._mainTgt[v] = p[KICK_ROUTE + v] >= 0.5 ? 0 : 1;
      this._smpTgt[v] = p[KICK_SMP_LEVEL + v] / 127;
      const voice = this._samples[v];
      if (voice.sounding) sampling = true;
      else voice.level = this._smpTgt[v]; // a silent voice has nothing to smooth
    }

    if (
      pn === 0 &&
      !sampling &&
      !this._kActive &&
      !this._sActive &&
      !this._cActive &&
      !this._chActive &&
      !this._ohActive &&
      !this._tActive &&
      !this._rimActive &&
      !this._rdActive &&
      !this._crActive
    ) {
      // Nothing ringing, nothing due: output buffers are already zero.
      this._lvlKick = tKick; // keep smoothers current for the next hit
      this._lvlSnare = tSnare;
      this._lvlClap = tClap;
      this._lvlCh = tCh;
      this._lvlOh = tOh;
      this._lvlTom = tTom;
      this._lvlRim = tRim;
      this._lvlRide = tRide;
      this._lvlCrash = tCrash;
      this._mainMix.set(this._mainTgt); // snap crossfades while silent
      return true;
    }

    this._mixedAt.fill(-1);
    let pi = 0;
    for (let i = 0; i < blockLen; i++) {
      while (pi < pn && this._pOff[pi] <= i) {
        this._trigger(this._pNote[pi], this._pVel[pi]);
        pi++;
      }

      this._lvlKick += LVL_ALPHA * (tKick - this._lvlKick);
      this._lvlSnare += LVL_ALPHA * (tSnare - this._lvlSnare);
      this._lvlClap += LVL_ALPHA * (tClap - this._lvlClap);
      this._lvlCh += LVL_ALPHA * (tCh - this._lvlCh);
      this._lvlOh += LVL_ALPHA * (tOh - this._lvlOh);
      this._lvlTom += LVL_ALPHA * (tTom - this._lvlTom);
      this._lvlRim += LVL_ALPHA * (tRim - this._lvlRim);
      this._lvlRide += LVL_ALPHA * (tRide - this._lvlRide);
      this._lvlCrash += LVL_ALPHA * (tCrash - this._lvlCrash);

      let sum = 0;

      if (this._kActive) {
        this._kKnock *= KICK_KNOCK_K;
        this._kSag *= KICK_SAG_K;
        if (this._kHold > 0) this._kHold--;
        else this._kEnv *= this._kAmpK;
        // Exponential pitch modulation (semitones). The sine is synthesized,
        // so the shaper's 2x points are exact: this phase, and half an
        // increment on.
        const inc = (this._kF0 * Math.pow(2, (this._kKnock + this._kSag) / 12)) / sampleRate;
        const body = this._kDecim.decimate(
          Math.tanh(this._kDrive * Math.sin(TWO_PI * this._kPhase)),
          Math.tanh(this._kDrive * Math.sin(TWO_PI * (this._kPhase + 0.5 * inc)))
        );
        this._kPhase += inc;
        if (this._kPhase >= 1) this._kPhase -= 1;
        // The click joins after the shaper, so DRIVE never chews it, and starts
        // on the frame the body's first sample comes out of the decimator.
        if (this._kClickWait > 0) this._kClickWait--;
        else {
          // Flushed: 8 ms T60 under a tail of up to 2 s would sit in subnormals.
          this._kClick = flush(this._kClick * KICK_CLICK_K);
          this._kClickLp += KICK_CLICK_ALPHA * (this._kNoise() - this._kClickLp);
        }
        const hit = this._kCut.over((body + this._kClick * this._kClickLp) * this._kEnv * this._kGain);
        sum += this._mix(0, hit * this._lvlKick, outputs, i);
        if (this._kEnv < ENV_FLOOR) this._kActive = false;
      }

      if (this._sActive) {
        if (this._sHold > 0) this._sHold--;
        else {
          this._sTEnv *= SNARE_TONE_K;
          this._sNEnv *= this._sAmpK;
        }
        // Flushed: both are short under a tail of up to 0.7 s.
        this._sBend = flush(this._sBend * SNARE_BEND_K);
        this._sCrack = flush(this._sCrack * SNARE_CRACK_K);
        const bend = Math.pow(2, this._sBend / 12) / sampleRate;
        this._sP1 += this._sF1 * bend;
        if (this._sP1 >= 1) this._sP1 -= 1;
        this._sP2 += this._sF2 * bend;
        if (this._sP2 >= 1) this._sP2 -= 1;
        const tone = SNARE_TONE_GAIN * (Math.sin(TWO_PI * this._sP1) + SNARE_PARTNER_GAIN * Math.sin(TWO_PI * this._sP2));
        const x = this._sNoise();
        const y = SN_HP.b0 * x + this._sZ1;
        this._sZ1 = flush(SN_HP.b1 * x - SN_HP.a1 * y + this._sZ2);
        this._sZ2 = flush(SN_HP.b0 * x - SN_HP.a2 * y);
        this._sLp = flush(this._sLp + SNARE_NOISE_ALPHA * (y - this._sLp));
        const noise = SNARE_NOISE_GAIN * this._sLp * (this._sNEnv + this._sCrack);
        const body = this._sCut.over(tone * this._sToneShare * this._sTEnv);
        const snr = Math.tanh(SNARE_SAT * (body + noise * this._sNoiseShare));
        sum += this._mix(1, (snr * this._sGain + this._sRest.over(0)) * this._lvlSnare, outputs, i);
        if (this._sTEnv < ENV_FLOOR && this._sNEnv < ENV_FLOOR) this._sActive = false;
      }

      if (this._cActive) {
        this._cEnv *= this._cK;
        this._cTailEnv *= this._cTailK;
        if (this._cStrikesLeft > 0 && ++this._cT >= CLAP_SPACING) {
          this._cT = 0;
          this._cEnv = 1; // the next hand
          if (--this._cStrikesLeft === 0) this._cK = CLAP_BODY_K;
        }
        const x = this._cNoise();
        const ys = this._cB0s * x + this._cZ1s;
        this._cZ1s = flush(-this._cA1s * ys + this._cZ2s);
        this._cZ2s = flush(-this._cB0s * x - this._cA2s * ys);
        const yt = this._cB0t * x + this._cZ1t;
        this._cZ1t = flush(-this._cA1t * yt + this._cZ2t);
        this._cZ2t = flush(-this._cB0t * x - this._cA2t * yt);
        const clap = Math.tanh(CLAP_SAT * CLAP_GAIN * (ys * this._cEnv + CLAP_TAIL_GAIN * yt * this._cTailEnv));
        sum += this._mix(2, clap * this._cGain * this._lvlClap, outputs, i);
        if (this._cStrikesLeft === 0 && this._cEnv < ENV_FLOOR && this._cTailEnv < ENV_FLOOR) this._cActive = false;
      }

      if (this._chActive) {
        if (this._chHold > 0) this._chHold--;
        else this._chEnv *= this._chK;
        sum += this._mix(3, HAT_MAKEUP * this._chBank.render() * this._chEnv * this._chGain * this._lvlCh, outputs, i);
        if (this._chEnv < ENV_FLOOR) this._chActive = false;
      }

      if (this._ohActive) {
        if (this._ohHold > 0) this._ohHold--;
        else this._ohEnv *= this._ohK;
        sum += this._mix(4, HAT_MAKEUP * this._ohBank.render() * this._ohEnv * this._ohGain * this._lvlOh, outputs, i);
        if (this._ohEnv < ENV_FLOOR) this._ohActive = false;
      }

      if (this._tActive) {
        this._tPEnv *= TOM_PITCH_K;
        this._tNEnv *= TOM_NOISE_K;
        this._tEnv *= this._tAmpK;
        // Mild exponential pitch envelope (4 st). At ≤ ~405 Hz and a pre-gain
        // of 1.2 the shaped harmonics die out far below Nyquist, so this
        // waveshaper runs at 1x (the kick's DRIVE is the one that needs 2x).
        const f = this._tF0 * Math.pow(2, (4 * this._tPEnv) / 12);
        this._tPhase += f / sampleRate;
        if (this._tPhase >= 1) this._tPhase -= 1;
        const body = Math.tanh(1.2 * Math.sin(TWO_PI * this._tPhase));
        this._tNz += TOM_NOISE_ALPHA * (this._tNoise() - this._tNz); // skin noise, lowpassed
        const hit = this._tCut.over((body + 0.5 * this._tNz * this._tNEnv) * this._tEnv * this._tGain);
        sum += this._mix(5, hit * this._lvlTom, outputs, i);
        if (this._tEnv < ENV_FLOOR) this._tActive = false;
      }

      if (this._rimActive) {
        this._rimEnv *= this._rimK;
        let x = 0;
        if (this._rimBurst > 0) {
          x = this._rimNoise();
          this._rimBurst--;
        }
        const y1 = this._rimB0a * x + this._rimZ1a;
        this._rimZ1a = flush(-this._rimA1a * y1 + this._rimZ2a);
        this._rimZ2a = flush(-this._rimB0a * x - this._rimA2a * y1);
        const y2 = this._rimB0b * x + this._rimZ1b;
        this._rimZ1b = flush(-this._rimA1b * y2 + this._rimZ2b);
        this._rimZ2b = flush(-this._rimB0b * x - this._rimA2b * y2);
        const knock = Math.tanh(RIM_MAKEUP * (y1 + 0.7 * y2));
        sum += this._mix(6, knock * this._rimEnv * this._rimGain * this._lvlRim, outputs, i);
        if (this._rimEnv < ENV_FLOOR) this._rimActive = false;
      }

      if (this._rdActive) {
        this._rdEnv *= this._rdK;
        this._rdPing *= RIDE_PING_K;
        const m = this._rideBank.render();
        sum += this._mix(7, CYM_MAKEUP * m * (this._rdEnv + 0.5 * this._rdPing) * this._rdGain * this._lvlRide, outputs, i);
        if (this._rdEnv < ENV_FLOOR) this._rdActive = false;
      }

      if (this._crActive) {
        this._crEnv *= this._crK;
        this._crBloom *= CRASH_BLOOM_K;
        const m = this._crashBank.render();
        sum += this._mix(8, CYM_MAKEUP * m * (this._crEnv + 0.6 * this._crBloom) * this._crGain * this._lvlCrash, outputs, i);
        if (this._crEnv < ENV_FLOOR) this._crActive = false;
      }

      const y = sum * OUT_GAIN;
      let left = y;
      let right = y;
      for (let v = 0; v < VOICE_COUNT; v++) {
        const voice = this._samples[v];
        if (!voice.sounding) continue;
        voice.render(this._smpTgt[v]);
        const share = this._mixSample(v, voice, outputs, i);
        left += voice.left * share;
        right += voice.right * share;
      }
      ch0[i] = left;
      if (ch1) ch1[i] = right;
    }

    return true;
  }
}

// Keep the reference so a bundler/linter never trims the alignment constant.
void PARAM_COUNT;

registerProcessor("beatnik", BeatnikProcessor);
