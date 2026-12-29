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

/** 10 ms ramp — the mixer's anti-zipper constant. */
const RAMP_TC = 0.01;

/**
 * How dry and wet trade against each other across MIX:
 *  - "power": equal-power (cos/sin) — for effects whose wet is decorrelated
 *    from the dry (delays, reverbs, choruses), so the blend holds its level.
 *  - "linear": straight crossfade — for effects whose wet is the dry signal
 *    reshaped (saturation, tape colour): correlated, so equal-power would
 *    bump +3 dB mid-throw.
 */
export type MixLaw = "power" | "linear";

/**
 * The dry path of an effect device (item 30). Effect devices are 100% wet
 * by design — on a SEND loop the dry signal stays on the sending strips —
 * but INSERTED in series on a feeder they are the whole signal, so each
 * carries its own blend:
 *
 *   input ──────────────→ dry ─┐
 *   input → [wet core] → wet ──┴→ output
 *
 * On a SEND loop the device stays full wet whatever MIX holds (dry 0,
 * wet 1 — the pre-insert sound, node for node); inserted, MIX rides the
 * law. Native gains, so worklet effects need no processor change and the
 * dry stays stereo beside a mono-summed wet.
 */
export class InsertMix {
  /** The device's output: what `getOutputNode()` hands the shell. */
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private inserted = false;
  private raw = 127;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly input: AudioNode,
    wetTail: AudioNode,
    private readonly law: MixLaw
  ) {
    this.dry = new GainNode(ctx, { gain: 0 });
    this.wet = new GainNode(ctx, { gain: 1 });
    this.output = new GainNode(ctx, { gain: 1 });
    input.connect(this.dry);
    this.dry.connect(this.output);
    wetTail.connect(this.wet);
    this.wet.connect(this.output);
  }

  get isInserted(): boolean {
    return this.inserted;
  }

  /** MIX, raw 0..127 (0 = dry, 127 = wet). Stored either way; audible only
   * while inserted. */
  setMix(raw: number, snap = false): void {
    this.raw = raw;
    this.apply(snap);
  }

  /** The shell flips this while the device is off every audible path (its
   * loop closed, or its host's edge ducked) — so the gains snap. */
  setInserted(on: boolean): void {
    this.inserted = on;
    this.apply(true);
  }

  dispose(): void {
    try { this.input.disconnect(this.dry); } catch { /* already disconnected */ }
    this.dry.disconnect();
    this.wet.disconnect();
    this.output.disconnect();
  }

  private apply(snap: boolean): void {
    let dry = 0;
    let wet = 1;
    if (this.inserted) {
      const m = Math.max(0, Math.min(1, this.raw / 127));
      if (this.law === "power") {
        dry = Math.cos(m * Math.PI * 0.5);
        wet = Math.sin(m * Math.PI * 0.5);
      } else {
        dry = 1 - m;
        wet = m;
      }
    }
    const now = this.ctx.currentTime;
    for (const [param, value] of [[this.dry.gain, dry], [this.wet.gain, wet]] as const) {
      param.cancelScheduledValues(now);
      if (snap) param.setValueAtTime(value, now);
      else param.setTargetAtTime(value, now, RAMP_TC);
    }
  }
}
