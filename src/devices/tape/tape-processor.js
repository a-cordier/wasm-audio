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

// TAPE — the lo-fi colour box (Niun Niggung pass, ROADMAP item 14). A
// stereo-through degrade chain, 100% wet like every send/return device:
//
//   in → sample-rate reducer (zero-order hold — the aliasing fizz is the
//        point) → bit quantizer → wow/flutter (a modulated fractional delay
//        read; wow is slewed sample-and-hold randomness, flutter a jittered
//        ~8 Hz sine; L/R share 70% of the wow so bass stays coherent while
//        the top smears wide) → asymmetric tanh saturator, 2× oversampled,
//        normalized to unity small-signal gain so SAT rides peaks instead of
//        loudness → hiss injected BEFORE the AGE lowpass so old tapes hiss
//        dark → AGE one-pole HF loss → DC blocker.
//
// Params arrive as port messages (raw 0..127) — not SharedParamBuffer, which
// is the instrument contract — and are smoothed here by ~10 ms one-poles per
// block. RATE / CRUSH / SAT at raw 0 bypass their stage entirely (clean),
// matching DRIVE's "amount of effect" knob reading.

// --- Raw 0..127 → real units (module scope: pure, shared across instances) ---

/** Wow/flutter depth maps go straight to delay-read excursion in SECONDS
 * (pow-2.5 taper — fine control low, weird wide open). The cents figures
 * they realize depend on the generators' rates: ~±115 cents max wow at
 * ~0.5 Hz (over a semitone of wander — ear-QA asked for weird on top, and
 * the earlier ±29/±58 ceilings read as shy), ~±5 at the default 40;
 * ~±40 cents max flutter at ~8 Hz (calibrated live — see the item's
 * verification). The read base rides these depths (see process), so the
 * read can never cross the write head. */
const wowExcursion = (raw) => 0.025 * Math.pow(raw / 127, 2.5);
const flutterExcursion = (raw) => 0.0004 * Math.pow(raw / 127, 2.5);
/** Zero-order-hold frequency: 44.1 kHz (clean) → 500 Hz, log. */
const holdHz = (raw) => 44100 * Math.pow(500 / 44100, raw / 127);
/** Quantizer scale from a continuous bit depth 16 → 3. */
const crushScale = (raw) => Math.pow(2, 16 - (13 * raw) / 127 - 1);
/** Saturator drive 1× → 8×, log. */
const satGain = (raw) => Math.pow(8, raw / 127);
/** AGE one-pole cutoff: 14 kHz (fresh) → 1 kHz (buried), log. */
const ageHz = (raw) => 14000 * Math.pow(1000 / 14000, raw / 127);
/** Hiss bed: −72 → −30 dBFS measured post-tilt (the gain window sits ~9 dB
 * above that to pay for the noise's own RMS and the 6 kHz tilt), 0 = off. */
const hissGain = (raw) => (raw <= 0 ? 0 : Math.pow(10, (-63 + (42 * raw) / 127) / 20));

/** No FTZ in the worklet scope — flush at every feedback-state write. */
const flush = (v) => (v > -1e-15 && v < 1e-15 ? 0 : v);

/** xorshift32 in [-1, 1] — per-instance seeds keep mounts decorrelated. */
const makeNoise = (seed) => {
  let s = seed | 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s | 0) / 2147483648) * 0.9999;
  };
};

// Half-band FIR for the saturator's 2x round trip — mirrors dsp/oversampling.h
// (HalfBand and its History), taps verbatim: the design recipe is there. The
// taps sit at offsets ±1, ±3, ±5 ... from the centre; every other one is zero.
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
}

/** Slewed sample-and-hold randomness — a new target every 0.8..2.5 s, eased
 * through two cascaded one-poles so the pitch trace has no slope steps. The
 * same algorithm is promoted to dsp/drift.h by ROADMAP item 15. */
class WowGen {
  constructor(seed) {
    this.rng = makeNoise(seed);
    this.target = this.rng();
    this.timer = 0;
    this.s1 = 0;
    this.s2 = 0;
    // ~150 ms slew per stage.
    this.k = 1 - Math.exp(-1 / (0.15 * sampleRate));
  }

  next() {
    if (--this.timer <= 0) {
      this.target = this.rng();
      this.timer = ((0.8 + 0.85 * (this.rng() + 1)) * sampleRate) | 0;
    }
    this.s1 = flush(this.s1 + this.k * (this.target - this.s1));
    this.s2 = flush(this.s2 + this.k * (this.s1 - this.s2));
    return this.s2;
  }
}

/** ~8 Hz sine whose per-cycle phase increment jitters ±30%. */
class FlutterGen {
  constructor(seed) {
    this.rng = makeNoise(seed);
    this.phase = this.rng() * 0.5 + 0.5;
    this.inc = 8 / sampleRate;
  }

  next() {
    this.phase += this.inc;
    if (this.phase >= 1) {
      this.phase -= 1;
      this.inc = ((8 * (1 + 0.3 * this.rng())) / sampleRate);
    }
    return Math.sin(2 * Math.PI * this.phase);
  }
}

/** One stereo half of the chain whose state can't be shared: wobble delay,
 * saturator oversampling histories, hiss/AGE/DC one-poles. */
class ChannelState {
  constructor(delayLen, seed) {
    this.buf = new Float32Array(delayLen);
    this.w = 0;
    this.wowOwn = new WowGen(seed);
    this.flutter = new FlutterGen(seed ^ 0x5bd1e995);
    this.hissRng = makeNoise(seed ^ 0x27d4eb2f);
    this.held = 0; // SRR zero-order hold
    this.up = new HalfBandHistory(); // saturator input
    this.downFirst = new HalfBandHistory(); // shaped, on the input samples
    this.downSecond = new HalfBandHistory(); // shaped, halfway between them
    this.hissLp = 0;
    this.ageLp = 0;
    this.dcX1 = 0;
    this.dcY1 = 0;
  }
}

class TapeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    // All mutable state per instance — module scope is shared across mounts.
    this._alive = true;

    // Room for the floating read base (2 ms + wow + flutter depths) plus a
    // full negative wobble swing: 2 + 2·(25 + 0.4) ms < 60 ms.
    const delayLen = Math.ceil(0.06 * sampleRate);
    this._delayLen = delayLen;
    // The read base RIDES the depths — base = 2 ms + wowExc + flutExc — so
    // a full negative swing still reads ≥ 2 ms behind the write head (the
    // first calibration's fixed base let a deep wow read PAST it: out of
    // bounds, NaN, and the one-poles latched silent). Subtle settings keep
    // a tight ~3 ms wet path; full weird pays ~27 ms. The base follows the
    // block-smoothed depths, so turning WOW glides pitch — the tape bend.
    this._minBase = 0.002 * sampleRate;
    const seed = (Math.random() * 0xffffffff) | 0;
    this._l = new ChannelState(delayLen, seed);
    this._r = new ChannelState(delayLen, seed ^ 0x85ebca6b);
    this._wowShared = new WowGen(seed ^ 0xc2b2ae35);
    this._srrPhase = 0; // one hold clock for both channels — keeps the image
    // Fixed ~6 kHz tilt on the hiss, then AGE darkens it with the signal.
    this._hissK = 1 - Math.exp((-2 * Math.PI * 6000) / sampleRate);
    this._dcR = 1 - (2 * Math.PI * 5) / sampleRate;

    // Targets land raw over the port; smoothing happens here, in real units.
    const init = options?.processorOptions ?? {};
    this._wowRaw = init.wow ?? 40;
    this._flutterRaw = init.flutter ?? 30;
    this._rateRaw = init.rate ?? 0;
    this._crushRaw = init.crush ?? 0;
    this._satRaw = init.sat ?? 30;
    this._ageRaw = init.age ?? 40;
    this._hissRaw = init.hiss ?? 10;

    // Snap the smoothed values to the initial targets — a fresh mount must
    // not sweep in from an arbitrary default.
    this._wowExc = wowExcursion(this._wowRaw) * sampleRate;
    this._flutExc = flutterExcursion(this._flutterRaw) * sampleRate;
    this._effBase = this._minBase + this._wowExc + this._flutExc;
    this._holdInc = holdHz(this._rateRaw) / sampleRate;
    this._crushS = crushScale(this._crushRaw);
    this._setSat(satGain(this._satRaw));
    this._ageA = 1 - Math.exp((-2 * Math.PI * ageHz(this._ageRaw)) / sampleRate);
    this._hissG = hissGain(this._hissRaw);

    // The saturator's way in and out as SAT crosses 0 (_stepSat).
    this._satBlend = this._satRaw > 0 ? 1 : 0;
    this._satFilled = this._satRaw > 0 ? HALF_BAND_SIZE : 0;
    this._satAlpha = 1 - Math.exp(-1 / (0.005 * sampleRate));
    this._satAmountAlpha = 1 - Math.exp(-1 / (0.01 * sampleRate));

    this._blockAlpha = 1 - Math.exp(-(128 / sampleRate) / 0.01);

    this.port.onmessage = (e) => {
      if (!e.data) return;
      if (e.data.type === "params") {
        this._wowRaw = e.data.wow;
        this._flutterRaw = e.data.flutter;
        this._rateRaw = e.data.rate;
        this._crushRaw = e.data.crush;
        this._satRaw = e.data.sat;
        this._ageRaw = e.data.age;
        this._hissRaw = e.data.hiss;
      } else if (e.data.type === "__dispose") {
        // Returning false from process() lets the node be garbage collected.
        this._alive = false;
        this._l = null;
        this._r = null;
      }
    };
  }

  /** The saturator's gain, and what follows from it: the bias grows with drive
   * for even harmonics, and the norm keeps the small-signal gain at unity. */
  _setSat(g) {
    this._satG = g;
    this._satB = 0.2 * (g - 1);
    this._satTanhB = Math.tanh(this._satB);
    this._satNorm = 1 / (g * (1 - this._satTanhB * this._satTanhB));
  }

  /** One frame of the saturator's crossfade, for both channels — mirrors
   * dsp/oversampling.h (OversamplerFade). Returns whether the saturator runs.
   * Switched on, its decimator still holds what it last saw, or nothing: the
   * fade waits the frames it takes to fill. The amount follows SAT per sample;
   * it lands on it while the stage is silent, and stays put on the way out,
   * where its colour goes with the fade. */
  _stepSat(on, target) {
    if (this._satG !== target) {
      if (this._satBlend === 0) this._setSat(target);
      else if (on) {
        const next = this._satG + this._satAmountAlpha * (target - this._satG);
        this._setSat(Math.abs(target - next) < 1e-4 ? target : next);
      }
    }
    if (!on && this._satBlend < 1e-4) {
      this._satBlend = 0;
      this._satFilled = 0;
      return false;
    }
    if (this._satFilled < HALF_BAND_SIZE) this._satFilled++;
    else this._satBlend += this._satAlpha * ((on ? 1 : 0) - this._satBlend);
    return true;
  }

  /** Degrade one channel's sample through every stage but the shared-clock
   * SRR (held values are latched by process() on the shared clock). */
  _channel(ch, x, wowShared, satRuns) {
    // Bit quantizer (CRUSH) — raw 0 bypasses exactly.
    if (this._crushOn) x = Math.round(x * this._crushS) / this._crushS;

    // Wobble: write, then read behind the write head at a modulated offset.
    const buf = ch.buf;
    buf[ch.w] = x;
    const wob =
      this._wowExc * (0.7 * wowShared + 0.3 * ch.wowOwn.next()) +
      this._flutExc * ch.flutter.next();
    let rp = ch.w - this._effBase - wob;
    while (rp < 0) rp += this._delayLen;
    while (rp >= this._delayLen) rp -= this._delayLen;
    const i0 = rp | 0;
    let i1 = i0 + 1;
    if (i1 >= this._delayLen) i1 = 0;
    x = buf[i0] + (buf[i1] - buf[i0]) * (rp - i0);
    ch.w = ch.w + 1 === this._delayLen ? 0 : ch.w + 1;

    // Asymmetric saturator, 2× oversampled (house rule: oversample
    // waveshapers). Polyphase half-band up, shape twice, half-band down —
    // mirrors dsp/oversampling.h (Oversampler2x), HALF_BAND_SIZE - 1 samples
    // late. Normalized to unity small-signal gain so SAT grabs peaks instead
    // of pumping loudness. SAT at 0 skips it, but the signal still waits as
    // long — the interpolator's history is that delay — and the two cross
    // over on the shared blend (_stepSat).
    ch.up.push(x);
    const dry = ch.up.at(HALF_BAND_SIZE - 1);
    if (satRuns) {
      const g = this._satG;
      const b = this._satB;
      const tanhB = this._satTanhB;
      const satNorm = this._satNorm;
      const onSample = ch.up.at(HALF_BAND_PAIRS);
      const halfway = 2 * ch.up.convolve();
      ch.downFirst.push((Math.tanh(g * onSample + b) - tanhB) * satNorm);
      ch.downSecond.push((Math.tanh(g * halfway + b) - tanhB) * satNorm);
      x = ch.downSecond.convolve() + HALF_BAND_CENTRE * ch.downFirst.at(HALF_BAND_PAIRS - 1);
      if (this._satBlend !== 1) x = dry + this._satBlend * (x - dry);
    } else {
      x = dry;
    }

    // Hiss before AGE, so AGE darkens the bed along with the signal.
    if (this._hissG > 0) {
      ch.hissLp = flush(ch.hissLp + this._hissK * (ch.hissRng() - ch.hissLp));
      x += ch.hissLp * this._hissG;
    }

    // AGE — the one-pole HF loss that gives the record its dark tilt.
    ch.ageLp = flush(ch.ageLp + this._ageA * (x - ch.ageLp));
    x = ch.ageLp;

    // DC blocker (asymmetric saturation leaves a bias).
    const y = x - ch.dcX1 + this._dcR * ch.dcY1;
    ch.dcX1 = x;
    ch.dcY1 = flush(y);
    return y;
  }

  process(inputs, outputs) {
    if (!this._alive) return false;
    const outL = outputs[0][0];
    const outR = outputs[0][1] ?? outL;
    const n = outL.length;
    const inBus = inputs[0] ?? [];
    const inL = inBus[0];
    const inR = inBus[1] ?? inL;

    // Per-block param smoothing toward the raw targets.
    const a = this._blockAlpha;
    this._wowExc += a * (wowExcursion(this._wowRaw) * sampleRate - this._wowExc);
    this._flutExc += a * (flutterExcursion(this._flutterRaw) * sampleRate - this._flutExc);
    this._holdInc += a * (holdHz(this._rateRaw) / sampleRate - this._holdInc);
    this._crushS += a * (crushScale(this._crushRaw) - this._crushS);
    const ageTarget = 1 - Math.exp((-2 * Math.PI * ageHz(this._ageRaw)) / sampleRate);
    this._ageA += a * (ageTarget - this._ageA);
    this._hissG += a * (hissGain(this._hissRaw) - this._hissG);
    // Read base follows the smoothed depths — never crossed by a full swing.
    this._effBase = this._minBase + this._wowExc + this._flutExc;

    const srrOn = this._rateRaw > 0;
    this._crushOn = this._crushRaw > 0;
    const satOn = this._satRaw > 0;
    const satTarget = satGain(this._satRaw);

    const l = this._l;
    const r = this._r;

    for (let s = 0; s < n; s++) {
      let xL = inL ? inL[s] : 0;
      let xR = inL ? inR[s] : 0;

      // SRR on one shared hold clock (stereo image stays put).
      if (srrOn) {
        this._srrPhase += this._holdInc;
        if (this._srrPhase >= 1) {
          this._srrPhase -= Math.floor(this._srrPhase);
          l.held = xL;
          r.held = xR;
        }
        xL = l.held;
        xR = r.held;
      }

      const wowShared = this._wowShared.next();
      const satRuns = this._stepSat(satOn, satTarget);
      outL[s] = this._channel(l, xL, wowShared, satRuns);
      outR[s] = this._channel(r, xR, wowShared, satRuns);
    }
    return true;
  }
}

registerProcessor("tape", TapeProcessor);
