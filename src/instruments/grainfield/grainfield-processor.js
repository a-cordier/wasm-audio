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

// Granular sampler engine (pure JS — no build step). The sample arrives as
// transferred Float32Array channels (ctx-rate PCM, decodeAudioData already
// resampled); grains are Hann-windowed interpolated reads pitched by MIDI
// note around C4 = 60. Everything mutable lives on the instance and every
// buffer is preallocated in the constructor: process() never allocates.

// Param indices — MUST match types/grainfield-params.ts. PARAM_COUNT is the
// untyped twin tsc can't see; the check:conventions script guards the pair.
const POSITION = 0;
const SIZE = 1;
const DENSITY = 2;
const JITTER = 3;
const PITCH = 4;
const SPREAD = 5;
const REVERSE = 6;
const SCAN = 7;
const ATTACK = 8;
const DECAY = 9;
const SUSTAIN = 10;
const RELEASE = 11;
const LEVEL = 12;
const PARAM_COUNT = 13;

// Raw 0..127 → real units (the engine owns the mapping; controller sends raw).
const sizeSeconds = (raw) => 0.01 * Math.pow(50, raw / 127); // 10..500 ms exp
const densityHz = (raw) => 2 * Math.pow(40, raw / 127); // 2..80 grains/s exp
const pitchSemis = (raw) => ((raw - 63.5) / 63.5) * 12;
const scanRate = (raw) => ((raw - 63.5) / 63.5) * 2; // ±2x realtime, centre hold
const attackSeconds = (raw) => 0.002 + (raw / 127) * 1.5;
const decaySeconds = (raw) => 0.01 + (raw / 127) * 2.0;
const releaseSeconds = (raw) => 0.01 + (raw / 127) * 2.0;

// xorshift32 in [-1, 1] — per-instance seed keeps two mounts decorrelated.
const makeNoise = (seed) => {
  let s = seed | 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s | 0) / 2147483648) * 0.9999;
  };
};

const FRAME_WRAP = 1 << 24;
const HALF_WRAP = 1 << 23;
const MAX_PENDING = 64;
const VOICES = 8;
const GRAINS = 64;
const HANN_SIZE = 2048;
const ENV_FLOOR = 1e-4;
const ROOT_NOTE = 60; // C4 plays the sample at native speed

// ~10 ms one-pole for LEVEL; every other param only shapes FUTURE grains,
// which is inherently zipper-free, so nothing else needs smoothing.
const LEVEL_SMOOTH_ALPHA = 1 - Math.exp(-1 / (0.01 * sampleRate));

class GrainfieldProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._params = null;
    this._midi = null;
    this._alive = true;
    this._rng = makeNoise((Math.random() * 0xffffffff) | 0);

    // Sample (null until __sample lands). Mono files duplicate the channel.
    this._chL = null;
    this._chR = null;
    this._len = 0;

    // Shared Hann table: per-sample per-grain window reads are a lookup,
    // never a cos.
    this._hann = new Float32Array(HANN_SIZE);
    for (let i = 0; i < HANN_SIZE; i++) {
      this._hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (HANN_SIZE - 1));
    }

    // Voices: flat preallocated arrays (note -1 = free). ADSR stages:
    // 0 idle, 1 attack, 2 decay, 3 sustain, 4 release.
    this._vNote = new Int32Array(VOICES).fill(-1);
    this._vStage = new Uint8Array(VOICES);
    this._vEnv = new Float64Array(VOICES);
    this._vVel = new Float32Array(VOICES);
    this._vTimer = new Float64Array(VOICES); // samples to next grain spawn
    this._vAge = new Float64Array(VOICES); // steal-the-oldest counter
    this._voiceClock = 0;

    // Grain pool, global across voices.
    this._gActive = new Uint8Array(GRAINS);
    this._gVoice = new Int32Array(GRAINS);
    this._gPos = new Float64Array(GRAINS);
    this._gInc = new Float64Array(GRAINS);
    this._gAge = new Int32Array(GRAINS);
    this._gLen = new Int32Array(GRAINS);
    this._gAmpL = new Float32Array(GRAINS);
    this._gAmpR = new Float32Array(GRAINS);

    // Frame-stamped pending events (the drumlin idiom, but note-offs matter
    // here — they gate the ADSR).
    this._pOff = new Int32Array(MAX_PENDING);
    this._pNote = new Int32Array(MAX_PENDING);
    this._pVel = new Int32Array(MAX_PENDING);
    this._pOn = new Uint8Array(MAX_PENDING);

    this._scanPos = 0; // instrument-level playhead offset, 0..1
    this._levelSm = 0;

    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === "__init_sab") {
        this._params = new Float32Array(d.paramBuffer);
        this._midi = createMidiDrain(d.midiBuffer);
      } else if (d.type === "__sample") {
        if (d.channels && d.channels.length > 0) {
          this._chL = d.channels[0];
          this._chR = d.channels[1] ?? d.channels[0];
          this._len = this._chL.length;
        } else {
          this._chL = null;
          this._chR = null;
          this._len = 0;
        }
        // A new source invalidates in-flight read positions.
        this._gActive.fill(0);
      } else if (d.type === "__dispose") {
        this._alive = false;
      }
    };
  }

  /** Drain due events into the pending arrays, sorted by in-block offset. */
  _drain(blockLen) {
    const m = this._midi;
    const base = currentFrame % FRAME_WRAP;
    let n = 0;
    while (m.dequeueBefore(currentFrame + blockLen)) {
      const isOn = m.status === m.NOTE_ON && m.data2 > 0;
      const isOff = m.status === m.NOTE_OFF || (m.status === m.NOTE_ON && m.data2 === 0);
      if (!isOn && !isOff) continue;
      let off = 0;
      const stamp = m.frame;
      if (stamp !== 0) {
        let d = stamp - base;
        if (d > HALF_WRAP) d -= FRAME_WRAP;
        else if (d < -HALF_WRAP) d += FRAME_WRAP;
        if (d > 0) off = d >= blockLen ? blockLen - 1 : d;
      }
      if (n >= MAX_PENDING) continue;
      let k = n;
      while (k > 0 && this._pOff[k - 1] > off) {
        this._pOff[k] = this._pOff[k - 1];
        this._pNote[k] = this._pNote[k - 1];
        this._pVel[k] = this._pVel[k - 1];
        this._pOn[k] = this._pOn[k - 1];
        k--;
      }
      this._pOff[k] = off;
      this._pNote[k] = m.data1;
      this._pVel[k] = m.data2;
      this._pOn[k] = isOn ? 1 : 0;
      n++;
    }
    return n;
  }

  _noteOn(note, vel) {
    // Same note retriggers its voice (envelope restarts from its CURRENT
    // level — the house retrigger rule); else a free voice; else steal the
    // oldest.
    let v = -1;
    for (let i = 0; i < VOICES; i++) if (this._vNote[i] === note) { v = i; break; }
    if (v < 0) for (let i = 0; i < VOICES; i++) if (this._vNote[i] < 0) { v = i; break; }
    if (v < 0) {
      let oldest = 0;
      for (let i = 1; i < VOICES; i++) if (this._vAge[i] < this._vAge[oldest]) oldest = i;
      v = oldest;
    }
    this._vNote[v] = note;
    this._vStage[v] = 1; // attack, from current env level
    // Perceptual velocity (house convention).
    this._vVel[v] = Math.pow(vel / 127, 0.6);
    this._vTimer[v] = 0; // first grain fires immediately
    this._vAge[v] = ++this._voiceClock;
  }

  _noteOff(note) {
    for (let i = 0; i < VOICES; i++) {
      if (this._vNote[i] === note && this._vStage[i] !== 0 && this._vStage[i] !== 4) {
        this._vStage[i] = 4; // release
      }
    }
  }

  _spawnGrain(v, lenFrames, inc, position, jitter, spread, reverseChance, overlapNorm) {
    let g = -1;
    for (let i = 0; i < GRAINS; i++) if (!this._gActive[i]) { g = i; break; }
    if (g < 0) return; // pool full: drop, never allocate

    const rng = this._rng;
    // Position spray: JITTER sprays the start around the playhead by up to
    // half the sample either way at full throw.
    let p = position + this._scanPos + jitter * rng() * 0.5;
    p -= Math.floor(p); // wrap 0..1

    const reversed = (rng() + 1) * 0.5 < reverseChance;
    this._gActive[g] = 1;
    this._gVoice[g] = v;
    this._gPos[g] = p * (this._len - 1);
    this._gInc[g] = reversed ? -inc : inc;
    this._gAge[g] = 0;
    this._gLen[g] = lenFrames;
    // Equal-power random pan inside ±SPREAD.
    const pan = spread * rng(); // -spread..spread
    const theta = ((pan + 1) * Math.PI) / 4;
    const amp = this._vVel[v] * overlapNorm;
    this._gAmpL[g] = Math.cos(theta) * amp;
    this._gAmpR[g] = Math.sin(theta) * amp;
  }

  process(_inputs, outputs) {
    if (!this._alive) return false;
    const out = outputs[0];
    if (!this._params || !this._midi || !out) return true;

    const ch0 = out[0];
    const ch1 = out[1] ?? ch0;
    const blockLen = ch0.length;
    const pn = this._drain(blockLen);

    const p = this._params;
    const haveSample = this._len > 1;

    // Per-block derived values (params shape FUTURE grains only).
    const sizeSec = sizeSeconds(p[SIZE]);
    const lenFrames = Math.max(32, Math.round(sizeSec * sampleRate));
    const density = densityHz(p[DENSITY]);
    const interval = sampleRate / density;
    const jitter = p[JITTER] / 127;
    const spread = p[SPREAD] / 127;
    const reverseChance = p[REVERSE] / 127;
    const position = p[POSITION] / 127;
    const pitch = pitchSemis(p[PITCH]);
    const level = p[LEVEL] / 127;
    // Average overlap = density·size; normalise by its square root so the
    // bed stays at roughly constant loudness across DENSITY/SIZE throws.
    const overlapNorm = 1 / Math.sqrt(Math.max(1, density * sizeSec));
    const aRate = 1 / Math.max(1, attackSeconds(p[ATTACK]) * sampleRate);
    const dRate = 1 / Math.max(1, decaySeconds(p[DECAY]) * sampleRate);
    const rRate = 1 / Math.max(1, releaseSeconds(p[RELEASE]) * sampleRate);
    const sustain = p[SUSTAIN] / 127;

    // SCAN: one instrument-level playhead drift, advanced per block.
    if (haveSample) {
      this._scanPos += (scanRate(p[SCAN]) * blockLen) / this._len;
      this._scanPos -= Math.floor(this._scanPos);
    }

    // Idle early-out: nothing pending, no sounding voice, no live grain.
    if (pn === 0) {
      let anyVoice = false;
      for (let i = 0; i < VOICES; i++) if (this._vStage[i] !== 0) { anyVoice = true; break; }
      let anyGrain = false;
      if (!anyVoice) for (let i = 0; i < GRAINS; i++) if (this._gActive[i]) { anyGrain = true; break; }
      if (!anyVoice && !anyGrain) return true; // outputs are pre-zeroed
    }

    const chL = this._chL;
    const chR = this._chR;
    const len = this._len;
    const hann = this._hann;
    const hannScale = (HANN_SIZE - 1);

    let pi = 0;
    for (let i = 0; i < blockLen; i++) {
      while (pi < pn && this._pOff[pi] <= i) {
        if (this._pOn[pi]) this._noteOn(this._pNote[pi], this._pVel[pi]);
        else this._noteOff(this._pNote[pi]);
        pi++;
      }

      // Voices: ADSR + grain spawning.
      for (let v = 0; v < VOICES; v++) {
        const stage = this._vStage[v];
        if (stage === 0) continue;
        if (stage === 1) {
          this._vEnv[v] += aRate;
          if (this._vEnv[v] >= 1) { this._vEnv[v] = 1; this._vStage[v] = 2; }
        } else if (stage === 2) {
          this._vEnv[v] -= dRate;
          if (this._vEnv[v] <= sustain) { this._vEnv[v] = sustain; this._vStage[v] = 3; }
        } else if (stage === 3) {
          this._vEnv[v] = sustain;
        } else {
          this._vEnv[v] -= rRate;
          if (this._vEnv[v] <= ENV_FLOOR) {
            this._vEnv[v] = 0;
            this._vStage[v] = 0;
            this._vNote[v] = -1;
            continue;
          }
        }
        if (haveSample) {
          this._vTimer[v] -= 1;
          if (this._vTimer[v] <= 0) {
            const inc = Math.pow(2, (this._vNote[v] - ROOT_NOTE + pitch) / 12);
            this._spawnGrain(v, lenFrames, inc, position, jitter, spread, reverseChance, overlapNorm);
            // Timing jitter: up to ±75% of the interval at full throw.
            this._vTimer[v] += interval * (1 + jitter * this._rng() * 0.75);
          }
        }
      }

      // Grains: windowed interpolated reads, wrapped at the sample edges.
      let sumL = 0;
      let sumR = 0;
      for (let g = 0; g < GRAINS; g++) {
        if (!this._gActive[g]) continue;
        const age = this._gAge[g];
        const glen = this._gLen[g];
        if (age >= glen) { this._gActive[g] = 0; continue; }
        let pos = this._gPos[g];
        // Wrap reads so edge grains loop seamlessly instead of clicking.
        pos -= Math.floor(pos / len) * len;
        const i0 = pos | 0;
        const i1 = i0 + 1 === len ? 0 : i0 + 1;
        const frac = pos - i0;
        const w = hann[((age / glen) * hannScale) | 0] * this._vEnv[this._gVoice[g]];
        sumL += (chL[i0] + (chL[i1] - chL[i0]) * frac) * w * this._gAmpL[g];
        sumR += (chR[i0] + (chR[i1] - chR[i0]) * frac) * w * this._gAmpR[g];
        this._gPos[g] = this._gPos[g] + this._gInc[g];
        this._gAge[g] = age + 1;
      }

      this._levelSm += LEVEL_SMOOTH_ALPHA * (level - this._levelSm);
      ch0[i] = sumL * this._levelSm;
      ch1[i] = sumR * this._levelSm;
    }

    return true;
  }
}

// Keep the reference so a bundler/linter never trims the alignment constant.
void PARAM_COUNT;

registerProcessor("grainfield", GrainfieldProcessor);
