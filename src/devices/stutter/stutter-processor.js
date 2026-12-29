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
 * STUTTER — clock-synced beat repeat (Niun Niggung pass, item 17).
 * Wet-only send effect, stereo-through. The first effect processor on the
 * master clock: it derives beats per block from the __clock anchor (the
 * instrument-LFO idiom) and finds division-boundary crossings at exact
 * in-block offsets. At each clean boundary it may (CHANCE) seize the
 * division that just ended — copied out of a 2 s history ring into a slice
 * buffer, so continued writes can't overwrite it — and hammer it REPS
 * times: each repeat window is exactly one division long on the output
 * timeline (repeats stay on the grid), gain-stepped by DECAY, rate-stepped
 * by PITCH (a riser or a tape-drop), each window reversed with REV chance.
 * A burst advances by frame count, not beats, so an anchor jump mid-burst
 * can't tear it. TRIG captures and fires immediately (performance path,
 * unquantized); the CHANCE path stays boundary-quantized.
 *
 * INSERTED (item 30) the device is the whole signal, not a parallel loop:
 * the input passes, and a burst REPLACES it by MIX —
 * out = in·(1 − mix·duck) + burst·mix, `duck` riding the burst's own 3 ms
 * edges. On a SEND loop that branch never runs: the output is the burst
 * alone, bit-identical to the pre-insert processor.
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

// Semitone step per repeat, centre 63.5 = 0, squared taper to ±5 st.
const pitchStep = (raw) => {
  const t = (raw - 63.5) / 63.5;
  return (t < 0 ? -1 : 1) * t * t * 5;
};

const RATE_MIN = 1 / 16;
const RATE_MAX = 4;
const HALF_PI = Math.PI / 2;

class StutterProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    // All mutable state per instance — module scope is shared across mounts.
    this._alive = true;

    // 2 s stereo history, always written; a capture COPIES its last
    // division out (slice buffers sized like the ring), so there is no
    // frozen region to overwrite and no hole in history after a burst.
    this._ringLen = Math.ceil(2 * sampleRate);
    this._ringL = new Float32Array(this._ringLen);
    this._ringR = new Float32Array(this._ringLen);
    this._sliceL = new Float32Array(this._ringLen);
    this._sliceR = new Float32Array(this._ringLen);
    this._w = 0;

    // Master-clock snapshot (start/stop/tempo only — beats derive locally).
    this._clock = { anchorFrame: 0, bpm: 120, playing: false };
    // null = re-sync on the next block (fresh mount, DIV change).
    this._lastIdx = null;

    const init = options?.processorOptions ?? {};
    this._chanceRaw = init.chance ?? 45;
    this._divRaw = init.div ?? 5;
    this._repsRaw = init.reps ?? 4;
    this._decayRaw = init.decay ?? 40;
    this._pitchRaw = init.pitch ?? 63.5;
    this._revRaw = init.rev ?? 0;

    // Insert mode (item 30). MIX reaches the audio path continuously, so it
    // is smoothed (~10 ms one-pole); `duck` is how far the dry is pulled
    // down under a burst, ramped over the window fade.
    this._inserted = init.inserted === true;
    this._mixRaw = init.mix ?? 127;
    this._mix = this._mixRaw / 127;
    this._mixCoef = 1 - Math.exp(-1 / (0.01 * sampleRate));
    this._duck = 0;

    // Burst state: current window index, timeline position in the window,
    // float read position into the slice. Latched at capture time — params
    // shape FUTURE bursts only.
    this._bursting = false;
    this._gridBurst = false;
    this._sliceFrames = 0;
    this._reps = 1;
    this._decayG = 1;
    this._stepSemis = 0;
    this._revP = 0;
    this._win = 0;
    this._winPos = 0;
    this._winGain = 1;
    this._rate = 1;
    this._rev = false;
    this._readPos = 0;
    this._fade = Math.round(0.003 * sampleRate);
    this._pendingTrig = false;

    let s = ((Math.random() * 0xffffffff) | 0) || 0x9e3779b9;
    this._rng = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };

    this.port.onmessage = (e) => {
      if (!e.data) return;
      if (e.data.type === "params") {
        if (e.data.div !== this._divRaw) this._lastIdx = null; // re-sync
        this._chanceRaw = e.data.chance;
        this._divRaw = e.data.div;
        this._repsRaw = e.data.reps;
        this._decayRaw = e.data.decay;
        this._pitchRaw = e.data.pitch;
        this._revRaw = e.data.rev;
        if (typeof e.data.mix === "number") this._mixRaw = e.data.mix;
      } else if (e.data.type === "inserted") {
        // Flipped while the device is off every audible path — snap.
        this._inserted = e.data.on === true;
        this._mix = this._mixRaw / 127;
        this._duck = 0;
      } else if (e.data.type === "trig") {
        this._pendingTrig = true;
      } else if (e.data.type === "__clock") {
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

  /**
   * Seize the last division of history and start (or restart) a burst.
   * `grid` bursts (CHANCE-armed) transition their windows AT the grid
   * boundaries — the repeat joins are the boundaries themselves, so no
   * frame-count can drift off the grid (round(divFrames) × REPS vs the
   * true grid accumulates up to REPS/2 samples on fractional grids like
   * 1/16 at 120 = 5512.5, which silently dropped a division). TRIG bursts
   * are deliberately off-grid: their windows run frame-counted from the
   * press.
   */
  _startBurst(spb, grid) {
    const divB = DIV_BEATS[this._divRaw | 0] || 1;
    let sf = Math.round(divB * spb * sampleRate);
    if (sf > this._ringLen) sf = this._ringLen;
    if (sf < 64) sf = 64;
    this._sliceFrames = sf;
    // Copy the sf frames ending at the write head (two spans across the
    // wrap). Event-rate, not per-block: a ≤2 s memcpy per capture.
    let src = this._w - sf;
    if (src < 0) src += this._ringLen;
    const tail = Math.min(sf, this._ringLen - src);
    this._sliceL.set(this._ringL.subarray(src, src + tail), 0);
    this._sliceR.set(this._ringR.subarray(src, src + tail), 0);
    if (tail < sf) {
      this._sliceL.set(this._ringL.subarray(0, sf - tail), tail);
      this._sliceR.set(this._ringR.subarray(0, sf - tail), tail);
    }
    this._reps = Math.max(1, Math.min(16, this._repsRaw | 0));
    this._decayG = decayGain(this._decayRaw);
    this._stepSemis = pitchStep(this._pitchRaw);
    this._revP = this._revRaw / 127;
    this._win = 0;
    this._gridBurst = grid;
    const was = this._bursting;
    this._bursting = true;
    this._beginWindow();
    if (!was) this.port.postMessage({ type: "burst", on: true });
  }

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

  process(inputs, outputs) {
    if (!this._alive) return false;
    const outL = outputs[0][0];
    const outR = outputs[0][1] ?? outL;
    const n = outL.length;
    const inBus = inputs[0] ?? [];
    const inL = inBus[0];
    const inR = inBus[1] ?? inL;

    // Boundary bookkeeping, block level. beats is an absolute readout of
    // the shared anchor (doubles on one timeline); a stopped master keeps
    // the stale anchor counting, so the grid free-wheels at tempo. Any
    // index jump ≠ +1 (tempo change while stopped keeps the OLD anchor —
    // beats leaps; the playing re-anchor can step back) is a re-sync:
    // adopt the index, roll nothing. framesPerDiv ≫ 128 at every musical
    // tempo, so at most one boundary lands in a block.
    const c = this._clock;
    const spb = 60 / c.bpm;
    const divB = DIV_BEATS[this._divRaw | 0] || 1;
    const beats0 = (currentFrame - c.anchorFrame) / sampleRate / spb;
    const idx0 = Math.floor(beats0 / divB);
    let boundary = -1;
    if (this._lastIdx === null || idx0 < this._lastIdx || idx0 > this._lastIdx + 1) {
      this._lastIdx = idx0;
    } else if (idx0 === this._lastIdx + 1) {
      boundary = 0; // crossed at (or re-anchored just past) the block edge
      this._lastIdx = idx0;
    } else {
      const o = Math.round(((this._lastIdx + 1) * divB - beats0) * spb * sampleRate);
      if (o < n) {
        boundary = o < 0 ? 0 : o;
        this._lastIdx += 1;
      }
    }

    const trig = this._pendingTrig;
    this._pendingTrig = false;
    const inserted = this._inserted;
    const mixTarget = this._mixRaw / 127;
    const duckStep = 1 / this._fade;

    for (let s = 0; s < n; s++) {
      // History first, so a capture at this offset includes this sample.
      this._ringL[this._w] = inL ? inL[s] : 0;
      this._ringR[this._w] = inL ? inR[s] : 0;
      this._w = this._w + 1 === this._ringLen ? 0 : this._w + 1;

      if (trig && s === 0) {
        this._startBurst(spb, false); // immediate, retrigger included
      } else if (s === boundary) {
        // A grid burst's window joins ARE the boundaries: advance (or end)
        // here, sample-exactly, then let a roll chain a new burst in the
        // same breath. Boundaries never re-roll mid-burst, and a TRIG
        // burst (off-grid) ignores them entirely.
        if (this._bursting && this._gridBurst) {
          this._win++;
          if (this._win >= this._reps) {
            this._bursting = false;
            this.port.postMessage({ type: "burst", on: false });
          } else {
            this._beginWindow();
          }
        }
        if (!this._bursting && this._rng() < chanceP(this._chanceRaw)) {
          this._startBurst(spb, true);
        }
      }

      let l = 0;
      let r = 0;
      // Inserted: the dry stays down for the whole burst (gaps included —
      // the gate IS the effect) and comes back under the last window's
      // closing fade.
      let duckTarget = 0;
      if (this._bursting) {
        duckTarget = 1;
        const sf = this._sliceFrames;
        const f = this._fade;
        const pos = this._winPos;
        // Window envelope: equal-power edge fades by timeline position
        // (declicks window joins and rate<1 truncation) plus a linear
        // read-end fade (declicks a rate>1 early finish into its gated
        // tail). At rate 1 the tail fades coincide — a hair deeper, fine.
        let env = this._winGain;
        if (pos < f) env *= Math.sin((pos / f) * HALF_PI);
        const tTail = sf - 1 - pos;
        if (tTail < f) {
          env *= Math.sin((tTail / f) * HALF_PI);
          if (this._win >= this._reps - 1) duckTarget = 0;
        }
        const rp = this._readPos;
        if (rp >= 0 && rp <= sf - 1) {
          const i0 = rp | 0;
          let i1 = i0 + 1;
          if (i1 > sf - 1) i1 = sf - 1;
          const fr = rp - i0;
          l = this._sliceL[i0] + (this._sliceL[i1] - this._sliceL[i0]) * fr;
          r = this._sliceR[i0] + (this._sliceR[i1] - this._sliceR[i0]) * fr;
          const remain = this._rev ? rp : sf - 1 - rp;
          if (remain < f) env *= remain / f;
          l *= env;
          r *= env;
        }
        this._readPos += this._rev ? -this._rate : this._rate;
        this._winPos++;
        // TRIG bursts advance by frame count; a grid burst's joins come
        // from the boundary path — its frame check is only a failsafe (a
        // resync or deep tempo drop mid-burst stalls the old grid, so the
        // window gates silent and moves on at 2× nominal rather than hang).
        if (this._gridBurst ? this._winPos >= 2 * sf : this._winPos >= sf) {
          this._win++;
          if (this._win >= this._reps) {
            this._bursting = false;
            this.port.postMessage({ type: "burst", on: false });
          } else {
            this._beginWindow();
          }
        }
      }
      if (inserted) {
        const dm = mixTarget - this._mix;
        // Snap the last hair: a one-pole never arrives, and its tail would
        // crawl into denormals at MIX 0.
        this._mix = dm > -1e-5 && dm < 1e-5 ? mixTarget : this._mix + dm * this._mixCoef;
        if (this._duck < duckTarget) {
          this._duck += duckStep;
          if (this._duck > 1) this._duck = 1;
        } else if (this._duck > duckTarget) {
          this._duck -= duckStep;
          if (this._duck < 0) this._duck = 0;
        }
        const m = this._mix;
        const keep = 1 - m * this._duck;
        l = (inL ? inL[s] : 0) * keep + l * m;
        r = (inL ? inR[s] : 0) * keep + r * m;
      }
      outL[s] = l;
      outR[s] = r;
    }
    return true;
  }
}

registerProcessor("stutter", StutterProcessor);
