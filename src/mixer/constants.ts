/** Meter analyser settings — every strip/bus meter reads the same way. */
export const FFT_SIZE = 256;
export const SMOOTHING = 0.8;
/** 10 ms ramp constant — every audible mixer param moves through this. */
export const RAMP_TC = 0.01;
/** How long the removal ramp is given before the graph is torn down. */
export const REMOVE_RAMP_MS = 40;

/** Peak reader over an analyser's time-domain block. One instance per
 * owner: the scratch buffer is reused across reads (rAF-rate, no churn). */
export class PeakMeter {
  private buf: Float32Array<ArrayBuffer> | null = null;

  read(analyser: AnalyserNode): [number, number] {
    if (!this.buf || this.buf.length !== analyser.fftSize) {
      this.buf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    }
    analyser.getFloatTimeDomainData(this.buf);

    let peak = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const abs = Math.abs(this.buf[i]);
      if (abs > peak) peak = abs;
    }

    return [peak, peak];
  }
}
