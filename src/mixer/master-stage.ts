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
import { FFT_SIZE, SMOOTHING, RAMP_TC, PeakMeter } from "./constants";
import { MAX_FADER_GAIN } from "./fader-law";
import {
  ChannelEqState,
  EQ_GAIN_DB,
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_FREQ_MAX,
  EQ_MID_FREQ_MIN,
  EQ_MID_Q,
  sanitizeStripState,
} from "./types";
import type { EqBand } from "./mixer-core";

/** A mixer's master strip, as saved with the device: a channel strip
 * without what a master cannot have (pan, solo, sends). */
export interface MasterStripState {
  gain: number;
  mute: boolean;
  eq: ChannelEqState;
}

export function sanitizeMasterState(raw: unknown): MasterStripState {
  const s = sanitizeStripState(raw);
  return { gain: s.gain, mute: s.mute, eq: s.eq };
}

/**
 * A mixer's LOCAL MASTER strip (item 30) — the channel chain without pan
 * and sends, on the console's whole mix:
 *
 *   input → EQ (low shelf · mid · high shelf) → fader/mute → meter
 *
 * The device owns it; the SHELL routes around it: the console's summed
 * output passes the master's INSERT chain (a shell feed edge) and lands on
 * `input`; `output` is what leaves the console — towards its strip on a
 * parent console, or OUT. So the master reads like any strip: inserts,
 * then EQ, then the fader, metered post-fader. Same constants, clamps and
 * ramps as a channel — a flat EQ at unity is identity, so an untouched
 * master is transparent.
 */
export class MasterStage {
  readonly input: GainNode;
  /** The fader — the stage's last audible node. */
  readonly output: GainNode;

  private readonly eq: { low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode };
  private readonly analyser: AnalyserNode;
  private readonly meter = new PeakMeter();
  private strip: MasterStripState;

  constructor(private readonly ctx: AudioContext) {
    this.strip = sanitizeMasterState(null);
    this.input = new GainNode(ctx, { gain: 1 });
    this.eq = {
      low: new BiquadFilterNode(ctx, { type: "lowshelf", frequency: EQ_LOW_SHELF_HZ, gain: 0 }),
      mid: new BiquadFilterNode(ctx, { type: "peaking", frequency: this.strip.eq.midFreq, Q: EQ_MID_Q, gain: 0 }),
      high: new BiquadFilterNode(ctx, { type: "highshelf", frequency: EQ_HIGH_SHELF_HZ, gain: 0 }),
    };
    this.output = new GainNode(ctx, { gain: this.strip.gain });
    this.analyser = new AnalyserNode(ctx, { fftSize: FFT_SIZE, smoothingTimeConstant: SMOOTHING });
    this.input.connect(this.eq.low);
    this.eq.low.connect(this.eq.mid);
    this.eq.mid.connect(this.eq.high);
    this.eq.high.connect(this.output);
    // A leaf: the meter reads what leaves, post-fader, as strip meters do.
    this.output.connect(this.analyser);
  }

  get state(): MasterStripState {
    return this.strip;
  }

  getState(): MasterStripState {
    return { gain: this.strip.gain, mute: this.strip.mute, eq: { ...this.strip.eq } };
  }

  /** Absent or damaged = the default strip (old consoles saved none). */
  loadState(raw: unknown): void {
    this.strip = sanitizeMasterState(raw);
    const now = this.ctx.currentTime;
    this.eq.low.gain.setTargetAtTime(this.strip.eq.low, now, RAMP_TC);
    this.eq.mid.gain.setTargetAtTime(this.strip.eq.mid, now, RAMP_TC);
    this.eq.mid.frequency.setTargetAtTime(this.strip.eq.midFreq, now, RAMP_TC);
    this.eq.high.gain.setTargetAtTime(this.strip.eq.high, now, RAMP_TC);
    this.applyGain();
  }

  setGain(value: number): void {
    this.strip.gain = Math.max(0, Math.min(MAX_FADER_GAIN, value));
    this.applyGain();
  }

  setMute(mute: boolean): void {
    this.strip.mute = mute;
    this.applyGain();
  }

  setEq(band: EqBand, value: number): void {
    const now = this.ctx.currentTime;
    const clampDb = (v: number) => Math.max(-EQ_GAIN_DB, Math.min(EQ_GAIN_DB, v));
    switch (band) {
      case "low":
        this.strip.eq.low = clampDb(value);
        this.eq.low.gain.setTargetAtTime(this.strip.eq.low, now, RAMP_TC);
        break;
      case "mid":
        this.strip.eq.mid = clampDb(value);
        this.eq.mid.gain.setTargetAtTime(this.strip.eq.mid, now, RAMP_TC);
        break;
      case "midFreq":
        this.strip.eq.midFreq = Math.max(EQ_MID_FREQ_MIN, Math.min(EQ_MID_FREQ_MAX, value));
        this.eq.mid.frequency.setTargetAtTime(this.strip.eq.midFreq, now, RAMP_TC);
        break;
      case "high":
        this.strip.eq.high = clampDb(value);
        this.eq.high.gain.setTargetAtTime(this.strip.eq.high, now, RAMP_TC);
        break;
    }
  }

  /** Peak of what leaves the stage (linear amplitude). */
  getLevel(): number {
    return this.meter.read(this.analyser)[0];
  }

  dispose(): void {
    this.input.disconnect();
    this.eq.low.disconnect();
    this.eq.mid.disconnect();
    this.eq.high.disconnect();
    this.output.disconnect();
  }

  // 10 ms ramp — fader zipper and a hard mute click both come from stepping
  // this value instantly under a sustaining signal.
  private applyGain(): void {
    this.output.gain.setTargetAtTime(this.strip.mute ? 0 : this.strip.gain, this.ctx.currentTime, RAMP_TC);
  }
}
