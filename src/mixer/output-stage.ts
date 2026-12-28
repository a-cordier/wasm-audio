import { MAX_FADER_GAIN } from "./fader-law";
import { captureBus } from "../core/capture-bus";
import { FFT_SIZE, SMOOTHING, RAMP_TC, REMOVE_RAMP_MS, PeakMeter } from "./constants";

interface MasterNodes {
  gain: GainNode;
  limiter: DynamicsCompressorNode;
  analyser: AnalyserNode;
  /** Last stage before the DAC: the preset-switch blackout (never state). */
  blackout: GainNode;
}

interface ClickNodes {
  input: GainNode;
  gain: GainNode;
  analyser: AnalyserNode;
}

/**
 * The permanent output stage — shell chrome, never a device (item 29's
 * OUTPUT): master gain → limiter → analyser → blackout → destination, plus
 * the one CLICK bus every sequencer metronome sums into (they never take a
 * strip). A MixerCore hands its summed output to `input`; master/click
 * levels persist on the session, the blackout is the preset switch's
 * curtain, and the `master` capture tap (RESAMPLE) lives here for the app's
 * lifetime.
 */
/** The buses' birth level — the level knobs' double-click default (U7). */
export const DEFAULT_OUTPUT_GAIN = 0.8;

export class OutputStage {
  readonly master: MasterNodes;
  /** One CLICK bus for every metronome — sequencers never take a channel. */
  readonly click: ClickNodes;

  private readonly ctx: AudioContext;
  private clickRouting = new Map<string, AudioNode>();
  private readonly meter = new PeakMeter();

  private _masterGain = DEFAULT_OUTPUT_GAIN;
  private _clickGain = DEFAULT_OUTPUT_GAIN;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;

    this.master = {
      gain: new GainNode(ctx, { gain: this._masterGain }),
      // Safety limiter (dsp-audit, item 5): a brickwall-ish ceiling so the
      // +6 dB fader headroom and hot stacks can't clip the DAC. Hard knee,
      // steep ratio, fast attack — transparent until the mix actually slams.
      limiter: new DynamicsCompressorNode(ctx, {
        threshold: -3,
        knee: 0,
        ratio: 20,
        attack: 0.003,
        release: 0.25,
      }),
      analyser: new AnalyserNode(ctx, { fftSize: FFT_SIZE, smoothingTimeConstant: SMOOTHING }),
      blackout: new GainNode(ctx, { gain: 1 }),
    };
    this.master.gain.connect(this.master.limiter);
    this.master.limiter.connect(this.master.analyser);
    this.master.analyser.connect(this.master.blackout);
    this.master.blackout.connect(ctx.destination);

    this.click = {
      input: new GainNode(ctx, { gain: 1 }),
      gain: new GainNode(ctx, { gain: this._clickGain }),
      analyser: new AnalyserNode(ctx, { fftSize: FFT_SIZE, smoothingTimeConstant: SMOOTHING }),
    };
    this.click.input.connect(this.click.gain);
    this.click.gain.connect(this.click.analyser);
    this.click.analyser.connect(this.master.gain);

    // The master capture tap (RESAMPLE): post-limiter, pre-blackout — what
    // you hear. App-lifetime; never unpublished.
    captureBus.publish("master", "MASTER", this.master.analyser);
  }

  /** Where a MixerCore's summed output lands: pre-master-fader, the same
   * point the CLICK bus returns on. */
  get input(): AudioNode {
    return this.master.gain;
  }

  get masterGain(): number {
    return this._masterGain;
  }

  get clickGain(): number {
    return this._clickGain;
  }

  routeToClick(sourceId: string, node: AudioNode): void {
    if (this.clickRouting.has(sourceId)) return;
    node.connect(this.click.input);
    this.clickRouting.set(sourceId, node);
  }

  /** Unplug a source's CLICK-bus route (the sequencer half of an eject). */
  clearClickRouting(sourceId: string): void {
    const node = this.clickRouting.get(sourceId);
    if (!node) return;
    try { node.disconnect(this.click.input); } catch { /* already disconnected */ }
    this.clickRouting.delete(sourceId);
  }

  setMasterGain(value: number): void {
    this._masterGain = Math.max(0, Math.min(MAX_FADER_GAIN, value));
    this.master.gain.gain.setTargetAtTime(this._masterGain, this.ctx.currentTime, RAMP_TC);
  }

  setClickGain(value: number): void {
    this._clickGain = Math.max(0, Math.min(MAX_FADER_GAIN, value));
    this.click.gain.gain.setTargetAtTime(this._clickGain, this.ctx.currentTime, RAMP_TC);
  }

  /**
   * Ramp the whole board to silence (true) or back (false) behind every
   * fader and meter — the preset switch's curtain. Resolves once the ramp
   * has settled; master/click levels (state) are untouched.
   */
  async setBlackout(on: boolean): Promise<void> {
    this.master.blackout.gain.setTargetAtTime(on ? 0 : 1, this.ctx.currentTime, RAMP_TC);
    await new Promise((resolve) => setTimeout(resolve, REMOVE_RAMP_MS + 20));
  }

  /** Limiter gain reduction in dB (negative while limiting) — the GR LED. */
  getLimiterReduction(): number {
    return this.master.limiter.reduction;
  }

  getMasterMeterLevel(): [number, number] {
    return this.meter.read(this.master.analyser);
  }

  getClickMeterLevel(): [number, number] {
    return this.meter.read(this.click.analyser);
  }

  dispose(): void {
    this.clickRouting.clear();
    this.master.gain.disconnect();
    this.master.limiter.disconnect();
    this.master.analyser.disconnect();
    this.master.blackout.disconnect();
    this.click.input.disconnect();
    this.click.gain.disconnect();
    this.click.analyser.disconnect();
  }
}
