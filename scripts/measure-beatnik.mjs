#!/usr/bin/env node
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

// Offline BEATNIK harness: evaluates the real processor file against a mocked
// AudioWorkletGlobalScope and prints level / envelope / band data per voice.
//
//   npm run measure:beatnik                    every table
//   npm run measure:beatnik -- --targets       the level check (exit 1 if off)
//   npm run measure:beatnik -- --samples       the sample-voice checks (exit 1 if any fails)
//   npm run measure:beatnik -- --retriggers    kick, tom and snare struck while they ring (exit 1 if one steps)
//   npm run measure:beatnik -- --wav <dir>     adds a folder of 16-bit WAVs
//   node scripts/measure-beatnik.mjs <file>    measures another processor file
//
// Every figure covers HITS hits on one instance: several voices are free-running
// noise, so a single hit is not a level. Each hit starts
// once the one before has fully decayed. Seeds are fixed — a re-run of the
// same file prints the same numbers.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SR = 48000;
const BLOCK = 128;
const HITS = 32;
const MAX_HIT_SECONDS = 12;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    targets: { type: "boolean", default: false },
    samples: { type: "boolean", default: false },
    retriggers: { type: "boolean", default: false },
    wav: { type: "string" },
  },
});
const processorPath = positionals[0] ?? join(ROOT, "src/instruments/beatnik/beatnik-processor.js");

// ---------------------------------------------------------------- parameters

// Param indices — mirrors src/instruments/beatnik/types/beatnik-params.ts.
const PARAM_COUNT = 76;
const P = {
  KICK_TUNE: 0, KICK_PUNCH: 1, KICK_DECAY: 2, KICK_LEVEL: 3,
  SNARE_TUNE: 4, SNARE_SNAP: 5, SNARE_DECAY: 6, SNARE_LEVEL: 7,
  CLAP_TONE: 8, CLAP_DECAY: 9, CLAP_LEVEL: 10,
  CH_TONE: 11, CH_DECAY: 12, CH_LEVEL: 13, OH_DECAY: 14, OH_LEVEL: 15,
  TOM_TUNE: 16, TOM_DECAY: 17, TOM_LEVEL: 18, ACCENT: 19,
  RIM_TUNE: 20, RIM_DECAY: 21, RIM_LEVEL: 22,
  RIDE_TONE: 23, RIDE_DECAY: 24, RIDE_LEVEL: 25,
  CRASH_TONE: 26, CRASH_DECAY: 27, CRASH_LEVEL: 28,
  KICK_NOTE: 29, SNARE_NOTE: 30, CLAP_NOTE: 31, CH_NOTE: 32, OH_NOTE: 33,
  TOM_NOTE: 34, RIM_NOTE: 35, RIDE_NOTE: 36, CRASH_NOTE: 37, OH_TONE: 38,
  KICK_DRIVE: 48,
};

// Mirrored BY HAND from the DEFAULTS in
// src/instruments/beatnik/types/beatnik-state.ts (plain node does not resolve
// the project's .ts imports). Change them there, change them here.
const INIT = {
  KICK_TUNE: 40, KICK_PUNCH: 70, KICK_DECAY: 65, KICK_LEVEL: 100,
  SNARE_TUNE: 50, SNARE_SNAP: 70, SNARE_DECAY: 55, SNARE_LEVEL: 100,
  CLAP_TONE: 60, CLAP_DECAY: 50, CLAP_LEVEL: 100,
  CH_TONE: 64, CH_DECAY: 40, CH_LEVEL: 90, OH_DECAY: 60, OH_LEVEL: 90,
  TOM_TUNE: 60, TOM_DECAY: 60, TOM_LEVEL: 95, ACCENT: 100,
  RIM_TUNE: 50, RIM_DECAY: 40, RIM_LEVEL: 95,
  RIDE_TONE: 64, RIDE_DECAY: 55, RIDE_LEVEL: 85,
  CRASH_TONE: 64, CRASH_DECAY: 60, CRASH_LEVEL: 90,
  KICK_NOTE: 36, SNARE_NOTE: 38, CLAP_NOTE: 39, CH_NOTE: 42, OH_NOTE: 46,
  TOM_NOTE: 45, RIM_NOTE: 37, RIDE_NOTE: 51, CRASH_NOTE: 49, OH_TONE: 64,
  KICK_DRIVE: 0,
};

// Mirrored BY HAND from src/instruments/beatnik/presets.ts, same reason.
// There, hats.tone is CH_TONE (the key predates the hats' TONE split).
const KITS = {
  EIGHT: {
    KICK_TUNE: 25, KICK_PUNCH: 45, KICK_DECAY: 95, KICK_LEVEL: 105,
    SNARE_TUNE: 40, SNARE_SNAP: 55, SNARE_DECAY: 70, SNARE_LEVEL: 95,
    CLAP_TONE: 45, CLAP_DECAY: 80, CLAP_LEVEL: 100,
    CH_TONE: 54, CH_DECAY: 50, CH_LEVEL: 85, OH_DECAY: 75, OH_LEVEL: 85, OH_TONE: 48,
    TOM_TUNE: 40, TOM_DECAY: 80, TOM_LEVEL: 95,
    RIM_TUNE: 40, RIM_DECAY: 50, RIM_LEVEL: 90,
    RIDE_TONE: 50, RIDE_DECAY: 70, RIDE_LEVEL: 80,
    CRASH_TONE: 45, CRASH_DECAY: 75, CRASH_LEVEL: 85,
    ACCENT: 80,
  },
  NINE: {
    KICK_TUNE: 60, KICK_PUNCH: 100, KICK_DECAY: 50, KICK_LEVEL: 110,
    SNARE_TUNE: 70, SNARE_SNAP: 95, SNARE_DECAY: 45, SNARE_LEVEL: 105,
    CLAP_TONE: 90, CLAP_DECAY: 40, CLAP_LEVEL: 100,
    CH_TONE: 85, CH_DECAY: 30, CH_LEVEL: 95, OH_DECAY: 50, OH_LEVEL: 90, OH_TONE: 88,
    TOM_TUNE: 75, TOM_DECAY: 50, TOM_LEVEL: 100,
    RIM_TUNE: 70, RIM_DECAY: 30, RIM_LEVEL: 95,
    RIDE_TONE: 80, RIDE_DECAY: 45, RIDE_LEVEL: 85,
    CRASH_TONE: 75, CRASH_DECAY: 50, CRASH_LEVEL: 90,
    ACCENT: 115,
  },
};

// Voice order = the processor's `_mix` index order. The tom plays its base note.
const VOICES = ["KICK", "SNARE", "CLAP", "CH", "OH", "TOM", "RIM", "RIDE", "CRASH"];

// The per-voice param runs, in voice order, with their INIT values: the route
// flags (0 = main output) and the sample voices' knobs.
for (const [suffix, base, init] of [
  ["ROUTE", 39, 0], ["SMP_TUNE", 49, 64], ["SMP_DECAY", 58, 127], ["SMP_LEVEL", 67, 100],
]) {
  VOICES.forEach((v, k) => {
    P[`${v}_${suffix}`] = base + k;
    INIT[`${v}_${suffix}`] = init;
  });
}

// The level contract: INIT, velocity 127, MEDIAN peak on the main output, dBFS.
// All nine are design targets. The metal voices start every hit from the same
// phases, so theirs also hold for the MAX peak: a gap between the two means a
// bank is running free again.
const TARGET_TOLERANCE = 0.3;
const TARGETS = {
  KICK: -4, SNARE: -5, CLAP: -6, TOM: -5, RIM: -7,
  CH: -10, OH: -10, RIDE: -10, CRASH: -7,
};
const METAL = ["CH", "OH", "RIDE", "CRASH"];
const METAL_SWING_TOLERANCE = 0.1; // dB, max peak over median

const paramsOf = (...overrides) => {
  const p = new Float32Array(PARAM_COUNT);
  for (const [name, raw] of Object.entries(Object.assign({}, INIT, ...overrides))) p[P[name]] = raw;
  return p;
};

// ---------------------------------------------------------------- the worklet

const queue = [];
const drain = {
  NOTE_ON: 0x90, status: 0, data1: 0, data2: 0, frame: 0,
  // An event without a `frame` plays at the first sample of the next block.
  dequeueBefore(limit) {
    if (!queue.length || (queue[0].frame ?? 0) >= limit) return false;
    const e = queue.shift();
    this.status = this.NOTE_ON;
    this.data1 = e.note;
    this.data2 = e.velocity;
    this.frame = e.frame ?? 0;
    return true;
  },
};

const clock = { frame: 0 };

function loadProcessor(path) {
  const source = readFileSync(path, "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/\bcurrentFrame\b/g, "clock.frame");
  let Processor = null;
  class AudioWorkletProcessor {
    port = { onmessage: null, postMessage() {} };
  }
  new Function("sampleRate", "clock", "AudioWorkletProcessor", "registerProcessor", "createMidiDrain", source)(
    SR, clock, AudioWorkletProcessor, (_name, ctor) => { Processor = ctor; }, () => drain
  );
  if (!Processor) throw new Error(`${path} registered no processor`);
  return Processor;
}

const Beatnik = loadProcessor(processorPath);

// Strike `voices` together `hits` times on one instance, each strike once the
// output is silent again (a dead voice renders exact zeros). Yields one mono
// view per hit, valid until the next one.
const hitBuffer = new Float32Array(MAX_HIT_SECONDS * SR);
function* renderHits(params, voices, velocity, hits = HITS) {
  const proc = new Beatnik();
  proc.port.onmessage({ data: { type: "__init_sab", paramBuffer: params.buffer, midiBuffer: null } });
  clock.frame = 0;
  const block = () => {
    const left = new Float32Array(BLOCK);
    proc.process([], [[left, new Float32Array(BLOCK)]]);
    clock.frame += BLOCK;
    return left;
  };
  block(); // one idle block snaps the level smoothers onto their targets
  for (let hit = 0; hit < hits; hit++) {
    for (const v of voices) queue.push({ note: params[P[`${v}_NOTE`]], velocity });
    let n = 0;
    for (;;) {
      const out = block();
      if (out.every((s) => s === 0)) break;
      if (n + BLOCK > hitBuffer.length) throw new Error(`${voices} still rings after ${MAX_HIT_SECONDS} s`);
      hitBuffer.set(out, n);
      n += BLOCK;
    }
    yield hitBuffer.subarray(0, n);
  }
}

// ---------------------------------------------------------------- analysis

const FFT_SIZE = 32768; // bands read the first 0.68 s of a hit
const cosTable = new Float64Array(FFT_SIZE / 2).map((_, k) => Math.cos((2 * Math.PI * k) / FFT_SIZE));
const sinTable = new Float64Array(FFT_SIZE / 2).map((_, k) => -Math.sin((2 * Math.PI * k) / FFT_SIZE));

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len / 2;
    const stride = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cosTable[k * stride];
        const wi = sinTable[k * stride];
        const a = i + k;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

// The envelope readout: RMS per slice from the strike on.
const SLICE_SECONDS = 0.01;
const SLICES = 10;

const BANDS = [[0, 60], [60, 150], [150, 500], [500, 2000], [2000, 8000], [8000, Infinity]];

function analyze(x, sr = SR) {
  let peak = 0;
  let peakAt = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) { peak = a; peakAt = i; }
  }
  // A voice shorter than the window still divides by the whole window.
  const rms = (from, to) => {
    let sum = 0;
    for (let i = from; i < Math.min(to, x.length); i++) sum += x[i] * x[i];
    return Math.sqrt(sum / (to - from));
  };
  const slice = Math.round(SLICE_SECONDS * sr);

  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  re.set(x.subarray(0, FFT_SIZE));
  fft(re, im);
  const bands = BANDS.map(() => 0);
  for (let k = 1; k < FFT_SIZE / 2; k++) {
    const f = (k * sr) / FFT_SIZE;
    bands[BANDS.findIndex(([, hi]) => f < hi)] += re[k] * re[k] + im[k] * im[k];
  }
  return {
    peak,
    peakMs: (peakAt / sr) * 1000,
    rms50: rms(0, Math.round(0.05 * sr)),
    rms200: rms(0, Math.round(0.2 * sr)),
    slices: Array.from({ length: SLICES }, (_, k) => rms(k * slice, (k + 1) * slice)),
    bands,
  };
}

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const toDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

function summarize(hits) {
  const of = (key) => hits.map((h) => h[key]);
  const bands = BANDS.map((_, b) => hits.reduce((sum, h) => sum + h.bands[b], 0));
  const total = bands.reduce((a, b) => a + b, 0);
  return {
    peak: median(of("peak").map(toDb)),
    peakMax: toDb(Math.max(...of("peak"))),
    peakMs: median(of("peakMs")),
    rms50: median(of("rms50").map(toDb)),
    rms200: median(of("rms200").map(toDb)),
    slices: Array.from({ length: SLICES }, (_, k) => median(hits.map((h) => toDb(h.slices[k])))),
    bands: bands.map((e) => 10 * Math.log10(e / total + 1e-12)),
  };
}

const measure = (params, voices, velocity) =>
  summarize(Array.from(renderHits(params, voices, velocity), (x) => analyze(x)));

// ---------------------------------------------------------------- tables

const cell = (value, width, digits = 1) =>
  (Number.isFinite(value) ? value.toFixed(digits) : "-").padStart(width);

function header(title) {
  console.log(`\n== ${title} ==`);
  console.log(
    "".padEnd(18) + "peak med".padStart(9) + "max".padStart(7) + "at ms".padStart(7) +
    "rms50".padStart(8) + "rms200".padStart(8) +
    "   band share dB: <60 60-150 150-500 .5-2k 2-8k >8k"
  );
}

function row(name, m) {
  console.log(
    name.padEnd(18) + cell(m.peak, 9) + cell(m.peakMax, 7) + cell(m.peakMs, 7) +
    cell(m.rms50, 8) + cell(m.rms200, 8) +
    "   " + m.bands.map((b) => cell(b, 5, 0)).join("")
  );
}

function kitTable(name, overrides, velocity) {
  header(`${name}, velocity ${velocity}, ${HITS} hits (dBFS)`);
  const params = paramsOf(overrides);
  for (const v of VOICES) row(v, measure(params, [v], velocity));
}

// One knob at a time over INIT, everything else at its default.
function sweep(voice, name, values) {
  header(`INIT ${voice.toLowerCase()}, ${name} sweep, velocity 127, ${HITS} hits (dBFS)`);
  for (const raw of values) row(`${name} ${raw}`, measure(paramsOf({ [`${voice}_${name}`]: raw }), [voice], 127));
}

function envelopeTable(voices) {
  const ms = SLICE_SECONDS * 1000;
  console.log(`\n== INIT envelope, velocity 127: RMS per ${ms} ms slice, median of ${HITS} hits (dBFS) ==`);
  console.log("from ms".padEnd(18) + Array.from({ length: SLICES }, (_, k) => cell(k * ms, 7, 0)).join(""));
  for (const v of voices) {
    console.log(v.padEnd(18) + measure(paramsOf(), [v], 127).slices.map((r) => cell(r, 7)).join(""));
  }
}

// Whether every hit is the same hit: the largest difference between any sample
// of any hit and the same sample of the first.
const IDENTITY_HITS = 8;
function identityRow(voice) {
  const [first, ...rest] = Array.from(renderHits(paramsOf(), [voice], 127, IDENTITY_HITS), (x) => x.slice());
  let worst = 0;
  for (const hit of rest) {
    for (let i = 0; i < Math.max(first.length, hit.length); i++) {
      worst = Math.max(worst, Math.abs((hit[i] ?? 0) - (first[i] ?? 0)));
    }
  }
  console.log(
    `INIT ${voice.toLowerCase()}, ${IDENTITY_HITS} hits against the first: largest sample difference ${worst} (must be 0)`
  );
}

function kickSection() {
  sweep("KICK", "PUNCH", [0, 40, 70, 100, 127]);
  sweep("KICK", "DRIVE", [0, 32, 64, 96, 127]);
  console.log("");
  identityRow("KICK");
}

function metalSection() {
  for (const v of METAL) sweep(v, "TONE", [0, 32, 64, 96, 127]);
  console.log("");
  for (const v of METAL) identityRow(v);
}

function checkTargets() {
  console.log(`INIT, velocity 127, median peak over ${HITS} hits (dBFS, ±${TARGET_TOLERANCE} dB)`);
  console.log(`${METAL.join(", ")}: max peak within ${METAL_SWING_TOLERANCE} dB of the median`);
  console.log("".padEnd(8) + "measured".padStart(10) + "target".padStart(9) + "diff".padStart(8) + "swing".padStart(8));
  const params = paramsOf();
  let misses = 0;
  for (const v of VOICES) {
    const { peak, peakMax } = measure(params, [v], 127);
    const diff = peak - TARGETS[v];
    const swing = peakMax - peak;
    const levelOk = Math.abs(diff) <= TARGET_TOLERANCE;
    const swingOk = !METAL.includes(v) || swing <= METAL_SWING_TOLERANCE;
    if (!levelOk || !swingOk) misses++;
    console.log(
      v.padEnd(8) + cell(peak, 10, 2) + cell(TARGETS[v], 9, 2) + cell(diff, 8, 2) + cell(swing, 8, 2) +
      (levelOk ? "" : "  MISS") + (swingOk ? "" : "  SWINGS")
    );
  }
  console.log(misses ? `${misses} voice(s) off target` : "all voices on target");
  return misses === 0;
}

// ---------------------------------------------------------------- sample voices

const FADE = Math.round(0.003 * SR); // the processor's SMP_FADE and SMP_HOLD
const HOLD = Math.round(0.005 * SR);
const T0 = BLOCK; // frame 0 of every take below: one idle block snaps the smoothers

/** Render `seconds` from T0 on a fresh instance: every output, both channels.
 * hits: [voice, frame after T0, note offset, velocity] · posts: [frame after T0, message],
 * delivered ahead of the block that holds the frame, as a port would. */
function take(params, { samples = {}, hits, posts = [], seconds }) {
  const proc = new Beatnik();
  const post = (data) => proc.port.onmessage({ data });
  post({ type: "__init_sab", paramBuffer: params.buffer, midiBuffer: null });
  for (const [v, s] of Object.entries(samples)) post(sampleMessage(v, s));
  const total = Math.ceil((seconds * SR) / BLOCK) * BLOCK;
  const outs = Array.from({ length: 10 }, () => [new Float32Array(total), new Float32Array(total)]);
  for (const [v, at, offset = 0, velocity = 127] of hits) {
    queue.push({ note: params[P[`${v}_NOTE`]] + offset, velocity, frame: T0 + at });
  }
  const due = [...posts];
  clock.frame = 0;
  for (let n = -T0; n < total; n += BLOCK) {
    while (due.length && due[0][0] < n + BLOCK) post(due.shift()[1]);
    const block = Array.from({ length: 10 }, () => [new Float32Array(BLOCK), new Float32Array(BLOCK)]);
    proc.process([], block);
    clock.frame += BLOCK;
    if (n >= 0) block.forEach((o, k) => o.forEach((x, c) => outs[k][c].set(x, n)));
  }
  return outs;
}

const sampleMessage = (v, [left, right = left]) => ({
  type: "__sample", voice: VOICES.indexOf(v), left: left.slice(), right: right.slice(), frames: left.length,
});

const sine = (hz, seconds, amp = 1) =>
  new Float32Array(Math.round(seconds * SR)).map((_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));
const constant = (value, seconds) => new Float32Array(Math.round(seconds * SR)).fill(value);
const noise = (seconds, seed) => {
  let s = seed;
  return new Float32Array(Math.round(seconds * SR)).map(() => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2147483648 - 1;
  });
};

const maxDiff = (a, b, from, to) => {
  let worst = 0;
  for (let i = from; i < to; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
};
const maxAbs = (x, from = 0, to = x.length) => maxDiff(x, new Float32Array(x.length), from, to);
const maxStep = (x, from, to) => {
  let worst = 0;
  for (let i = Math.max(1, from); i < to; i++) worst = Math.max(worst, Math.abs(x[i] - x[i - 1]));
  return worst;
};

/** Frequency from the interpolated rising zero crossings of x[from..to). */
function pitchOf(x, from, to) {
  let first = -1;
  let last = -1;
  let cycles = -1;
  for (let i = from + 1; i < to; i++) {
    if (x[i - 1] >= 0 || x[i] < 0) continue;
    last = i - x[i] / (x[i] - x[i - 1]);
    if (first < 0) first = last;
    cycles++;
  }
  return (cycles * SR) / (last - first);
}

function checkSamples() {
  console.log("\n== sample voices, velocity 127 ==");
  let failures = 0;
  const check = (name, ok, reading) => {
    if (!ok) failures++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(46)} ${reading}`);
  };
  const full = (v) => ({ [`${v}_SMP_LEVEL`]: 127 });

  // 1. The recorded level, on both channels, main and separate out.
  const L = noise(0.2, 1);
  const R = noise(0.2, 2);
  const body = L.length - FADE;
  const unity = { main: 0, out: 0, leak: 0, tail: 0 };
  for (const v of VOICES) {
    const k = VOICES.indexOf(v) + 1;
    const play = { samples: { [v]: [L, R] }, hits: [[v, 0]], seconds: 0.25 };
    const main = take(paramsOf(full(v)), play)[0];
    const outs = take(paramsOf(full(v), { [`${v}_ROUTE`]: 1 }), play);
    [L, R].forEach((x, c) => {
      unity.main = Math.max(unity.main, maxDiff(main[c], x, 0, body));
      unity.out = Math.max(unity.out, maxDiff(outs[k][c], x, 0, body));
      unity.leak = Math.max(unity.leak, maxAbs(outs[0][c]));
      unity.tail = Math.max(unity.tail, maxAbs(main[c], L.length));
    });
  }
  check("unity, 9 voices, L and R, main output", unity.main === 0, `largest difference ${unity.main}`);
  check("unity, 9 voices, L and R, separate out", unity.out === 0, `largest difference ${unity.out}`);
  check("a routed voice leaves the main output", unity.leak === 0, `peak on main ${unity.leak}`);
  const end = take(paramsOf(full("KICK")), { samples: { KICK: [constant(1, 0.05)] }, hits: [["KICK", 0]], seconds: 0.06 })[0][0];
  const endStep = maxStep(end, 1, end.length);
  check("the buffer's end fades over 3 ms", endStep <= 1.001 / FADE && unity.tail === 0,
    `largest step ${endStep.toFixed(5)} from full scale (1/${FADE} = ${(1 / FADE).toFixed(5)})`);

  // 2. Pitch.
  const tone = [sine(1000, 1)];
  const pitch = (name, v, tune, offset, semis) => {
    const out = take(paramsOf(full(v), { [`${v}_SMP_TUNE`]: tune }), {
      samples: { [v]: tone }, hits: [[v, 0, offset]], seconds: 0.45,
    })[0][0];
    const hz = pitchOf(out, 0, Math.round(0.4 * SR));
    const want = 1000 * 2 ** (semis / 12);
    const off = (hz / want - 1) * 100;
    check(name, Math.abs(off) <= 0.1, `${hz.toFixed(2)} Hz, want ${want.toFixed(2)} (${off.toFixed(4)} %)`);
  };
  pitch("TUN 64: as recorded", "KICK", 64, 0, 0);
  pitch("TUN 69: +1 st", "KICK", 69, 0, 1);
  pitch("TUN 4: one octave down", "KICK", 4, 0, -12);
  pitch("TUN 124: one octave up", "KICK", 124, 0, 12);
  pitch("tom, base note - 2: -5 st", "TOM", 64, -2, -5);
  pitch("tom, base note + 2: +5 st", "TOM", 64, 2, 5);

  // 3. DECAY, read off a constant buffer: the output is the envelope.
  const flat = [constant(1, 1)];
  const decayed = (raw) => take(paramsOf(full("KICK"), { KICK_SMP_DECAY: raw }), {
    samples: { KICK: flat }, hits: [["KICK", 0]], seconds: 1.1,
  })[0][0];
  const short = decayed(0);
  const shortMs = ((short.findIndex((y) => y <= 1e-3) - HOLD) / SR) * 1000;
  check("DECAY 0: full level through the hold", maxDiff(short, flat[0], 0, HOLD) === 0, `${(HOLD / SR) * 1000} ms`);
  check("DECAY 0: T60 after the hold", Math.abs(shortMs - 30) <= 0.5, `${shortMs.toFixed(2)} ms, want 30`);
  const long = decayed(126);
  const longS = -60 / ((toDb(long[HOLD + SR / 2]) - toDb(long[HOLD])) * 2);
  check("DECAY 126: T60", Math.abs(longS - 4) <= 0.01, `${longS.toFixed(3)} s, want 4`);
  const whole = maxDiff(decayed(127), flat[0], 0, flat[0].length - FADE);
  check("DECAY 127: no envelope", whole === 0, `largest difference ${whole}`);

  // 4. LEVEL.
  const level = take(paramsOf({ KICK_SMP_LEVEL: 100 }), { samples: { KICK: flat }, hits: [["KICK", 0]], seconds: 0.1 })[0][0];
  check("LEVEL 100 on a full-scale buffer", level.every((y) => y === Math.fround(100 / 127)), `${level[SR / 20]}, want ${Math.fround(100 / 127)}`);

  // 5. Releases. 125 Hz puts the sine on a peak 10 ms in, where a hard cut is
  // a step of the whole amplitude; each head sounding adds its own slope.
  const HZ = 125;
  const AMP = 0.8;
  const held = [sine(HZ, 1, AMP)];
  const slope = (hz) => 2 * AMP * Math.sin((Math.PI * hz) / SR);
  const ten = Math.round(0.01 * SR);
  const clean = (v, s) => take(paramsOf(full(v)), { samples: { [v]: s }, hits: [[v, 0]], seconds: 0.1 })[0][0];
  /** `from`: where the old head lets go · `next`: the take that should remain
   * once it is gone, struck at `nextAt`. */
  const release = (name, out, from, slopes, next = null, nextAt = 0) => {
    const step = maxStep(out, from, from + FADE + BLOCK);
    const bound = slopes + AMP / FADE;
    let left = 0;
    for (let i = from + FADE; i < from + FADE + ten; i++) {
      left = Math.max(left, Math.abs(out[i] - (next ? next[i - nextAt] : 0)));
    }
    check(name, step <= bound && left === 0,
      `largest step ${step.toFixed(5)} (bound ${bound.toFixed(5)}), old head 3 ms later ${left}`);
  };
  release("retrigger 10 ms in",
    take(paramsOf(full("KICK")), { samples: { KICK: held }, hits: [["KICK", 0], ["KICK", ten]], seconds: 0.1 })[0][0],
    ten, 2 * slope(HZ), clean("KICK", held), ten);
  // Three hits 1 ms apart: the first head is still fading when the third lands.
  const ms = Math.round(0.001 * SR);
  const burst = (n) => maxStep(take(paramsOf(full("KICK")), {
    samples: { KICK: held }, hits: Array.from({ length: n }, (_, k) => ["KICK", k * ms]), seconds: 0.1,
  })[0][0], 1, n * ms + FADE + BLOCK);
  const [two, three] = [burst(2), burst(3)];
  check("three hits 1 ms apart, against two", three <= two, `largest step ${three.toFixed(5)}, two hits ${two.toFixed(5)}`);
  const swapAt = 4 * BLOCK; // messages land between blocks
  const other = [sine(200, 1, AMP)];
  release("__sample swap mid-ring",
    take(paramsOf(full("KICK")), {
      samples: { KICK: held }, hits: [["KICK", 0]], posts: [[swapAt, sampleMessage("KICK", other)]], seconds: 0.1,
    })[0][0], swapAt, slope(HZ));
  release("__sample swap, struck on the same frame",
    take(paramsOf(full("KICK")), {
      samples: { KICK: held }, hits: [["KICK", 0], ["KICK", swapAt]],
      posts: [[swapAt, sampleMessage("KICK", other)]], seconds: 0.1,
    })[0][0], swapAt, slope(HZ) + slope(200), clean("KICK", other), swapAt);
  release("__sample_clear mid-ring",
    take(paramsOf(full("KICK")), {
      samples: { KICK: held }, hits: [["KICK", 0]],
      posts: [[swapAt, { type: "__sample_clear", voice: VOICES.indexOf("KICK") }]], seconds: 0.1,
    })[0][0], swapAt, slope(HZ));
  const choke = (samples) => take(paramsOf(full("OH"), { CH_LEVEL: 0 }), {
    samples: { OH: held, ...samples }, hits: [["OH", 0], ["CH", ten]], seconds: 0.1,
  })[0][0];
  release("a CH synth chokes an OH sample", choke({}), ten, slope(HZ));
  release("a CH sample chokes an OH sample", choke({ CH: [constant(0, 0.05)] }), ten, slope(HZ));

  // A CH sample on the OH synth: the same choke a CH synth gives it.
  const synthChoke = (samples) => take(paramsOf({ CH_LEVEL: 0 }), { samples, hits: [["OH", 0], ["CH", ten]], seconds: 0.1 })[0][0];
  const same = maxDiff(synthChoke({ CH: [constant(0, 0.05)] }), synthChoke({}), 0, ten * 5);
  check("a CH sample chokes the OH synth alike", same === 0, `largest difference ${same}`);

  console.log(failures ? `${failures} sample check(s) failed` : "all sample checks hold");
  return failures === 0;
}

// ---------------------------------------------------------------- the kick, the tom and the snare, struck while they ring

const RETRIGGER_HITS = 16;
const RETRIGGER_MS = [1, 5, 20, 60];

function retriggerHeader(voice) {
  console.log(`\n== ${voice} struck while it rings: ${RETRIGGER_HITS} hits, DECAY 127 ==`);
  console.log("".padEnd(28) + "step at hit".padStart(12) + "own step".padStart(10) + "after fade".padStart(12) + "peak dBFS".padStart(11) + "rms dBFS".padStart(10));
}

/** One case: `step` at the worst retrigger against the hit's `own` largest,
 * what is `left` of the old hit once its fade is over, the level of `during`. */
function retriggerRow(name, step, own, left, during) {
  const rms = Math.sqrt(during.reduce((sum, y) => sum + y * y, 0) / during.length);
  const ok = step <= own && left === 0;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name.padEnd(23)}` +
    step.toFixed(5).padStart(12) + own.toFixed(5).padStart(10) + left.toExponential(1).padStart(12) +
    cell(toDb(maxAbs(during)), 11, 2) + cell(toDb(rms), 10, 2)
  );
  return ok;
}

/** The separate out carries the same fade, and two hits on one frame are one. */
function retriggerRoutes(voice, decay) {
  const hits = [0, 480, 960, 1008];
  const play = (at, route = 0) =>
    take(paramsOf({ [`${voice}_DECAY`]: decay, [`${voice}_ROUTE`]: route }), { hits: at.map((t) => [voice, t]), seconds: 0.2 });
  const main = play(hits)[0][0];
  const out = play(hits, 1)[VOICES.indexOf(voice) + 1][0];
  const twice = play([0, 0, 480, 480, 960, 1008])[0][0];
  let failures = 0;
  for (const [name, x] of [["separate out against the main output", out], ["two hits on one frame against one", twice]]) {
    const diff = maxDiff(x, main, 0, main.length);
    if (diff !== 0) failures++;
    console.log(`${diff === 0 ? "ok  " : "FAIL"} ${name.padEnd(46)} largest difference ${diff}`);
  }
  return failures;
}

function checkRetriggers() {
  const failures = kickRetriggers() + tomRetriggers() + snareRetriggers();
  console.log(failures ? `${failures} retrigger check(s) failed` : "all retrigger checks hold");
  return failures === 0;
}

/** The jump on the frame of each retrigger against the largest step one hit
 * makes by itself, and the fade gone after 3 ms: from there the last hit is
 * the same hit from silence. */
function kickRetriggers() {
  retriggerHeader("kick");
  let failures = 0;
  const kick = (params, hits, seconds) => take(params, { hits: hits.map((at) => ["KICK", at]), seconds });
  for (const punch of [0, INIT.KICK_PUNCH, 127]) {
    for (const drive of [0, 127]) {
      const params = paramsOf({ KICK_DECAY: 127, KICK_PUNCH: punch, KICK_DRIVE: drive });
      const one = kick(params, [0], 0.3)[0][0];
      const own = maxStep(one, 1, one.length);
      for (const ms of RETRIGGER_MS) {
        const gap = Math.round((ms * SR) / 1000);
        const hits = Array.from({ length: RETRIGGER_HITS }, (_, k) => k * gap);
        const x = kick(params, hits, (RETRIGGER_HITS * gap) / SR + 0.1)[0][0];
        // Ahead of the new body, which its half-band holds back 7 frames.
        const step = Math.max(...hits.slice(1).map((at) => maxStep(x, at, at + 7)));
        // Once the last fade is over, only the last hit is left.
        const last = hits.at(-1);
        let left = 0;
        for (let i = FADE; i < FADE + 2000; i++) left = Math.max(left, Math.abs(x[last + i] - one[i]));
        const during = x.subarray(0, RETRIGGER_HITS * gap);
        if (!retriggerRow(`PUNCH ${punch} DRIVE ${drive}, ${ms} ms`, step, own, left, during)) failures++;
      }
    }
  }
  return failures + retriggerRoutes("KICK", 127);
}

// Note offsets: the base pitch over and over, then the three pitches in turn.
const TOM_LINES = { base: [0], fill: [2, 0, -2] };
const SOFT = 1; // velocity of the soft run; 0 is a note-off
const SOFT_GAIN = (SOFT / 127) ** 0.6; // what it plays at, ACCENT 127

/** As for the kick, but the tom's skin noise never restarts: a hit opens on a
 * different sample each time, from silence too, and that step is its own. So
 * each hit is also rendered after SOFT ones. The output is linear in the gain
 * of the hits before, which gives the hit alone: the step at the hit is what
 * is left without it, and a fade that is over leaves the two runs equal. */
function tomRetriggers() {
  retriggerHeader("tom");
  let failures = 0;
  for (const tune of [0, INIT.TOM_TUNE, 127]) {
    for (const [line, offsets] of Object.entries(TOM_LINES)) {
      const params = paramsOf({ TOM_TUNE: tune, TOM_DECAY: 127, ACCENT: 127 });
      const own = Math.min(...offsets.map((offset) => {
        const one = take(params, { hits: [["TOM", 0, offset]], seconds: 0.3 })[0][0];
        return maxStep(one, 1, one.length);
      }));
      for (const ms of RETRIGGER_MS) {
        const gap = Math.round((ms * SR) / 1000);
        const at = Array.from({ length: RETRIGGER_HITS }, (_, k) => k * gap);
        const play = (before, count, tail) => take(params, {
          hits: at.slice(0, count).map((t, k) => ["TOM", t, offsets[k % offsets.length], k === count - 1 ? 127 : before]),
          seconds: (at[count - 1] + tail) / SR,
        })[0][0];
        const x = play(127, RETRIGGER_HITS, gap + FADE + 2000);
        let step = 0;
        for (let k = 1; k < RETRIGGER_HITS; k++) {
          const soft = play(SOFT, k + 1, 1);
          const [before, now] = [at[k] - 1, at[k]].map((i) => (x[i] - soft[i]) / (1 - SOFT_GAIN));
          step = Math.max(step, Math.abs(now - before));
        }
        const last = at.at(-1);
        const left = maxDiff(x, play(SOFT, RETRIGGER_HITS, gap + FADE + 2000), last + FADE, last + FADE + 2000);
        if (!retriggerRow(`TUNE ${tune} ${line}, ${ms} ms`, step, own, left, x.subarray(0, RETRIGGER_HITS * gap))) failures++;
      }
    }
  }
  return failures + retriggerRoutes("TOM", 127);
}

/** The snare's saturator bends whatever it is given, so nothing can be told
 * apart by subtraction as on the tom. At SNAP 0 every hit is the same hit: the
 * step is what lies outside its opening sample (all of it from silence, less
 * of it on top of a pile the saturator holds down). Above, its noise opens it
 * and runs on through it: the whole jump, against the noise's own. Past the
 * fade a hit is the same whatever was struck before it, hard or soft. */
function snareRetriggers() {
  retriggerHeader("snare");
  let failures = 0;
  for (const snap of [0, INIT.SNARE_SNAP, 127]) {
    for (const velocities of [[127], [127, 30]]) {
      const params = paramsOf({ SNARE_SNAP: snap, SNARE_DECAY: 127, ACCENT: 127 });
      const play = (hits, seconds) => take(params, { hits: hits.map(([at, velocity]) => ["SNARE", at, 0, velocity]), seconds })[0][0];
      const alone = velocities.map((velocity) => play([[0, velocity]], 0.3));
      const own = Math.max(...alone.map((x) => maxStep(x, 1, x.length)));
      for (const ms of RETRIGGER_MS) {
        const gap = Math.round((ms * SR) / 1000);
        const hits = Array.from({ length: RETRIGGER_HITS }, (_, k) => [k * gap, velocities[k % velocities.length]]);
        const seconds = (RETRIGGER_HITS * gap + FADE + 2000) / SR;
        const x = play(hits, seconds);
        const step = Math.max(...hits.slice(1).map(([at], k) => {
          const opening = snap === 0 ? alone[(k + 1) % velocities.length][0] : 0;
          const jump = x[at] - x[at - 1];
          return Math.max(jump - opening, -jump);
        }));
        const [last] = hits.at(-1);
        const soft = play(hits.map(([at, velocity]) => [at, at === last ? velocity : SOFT]), seconds);
        const left = maxDiff(x, soft, last + FADE, last + FADE + 2000);
        if (!retriggerRow(`SNAP ${snap} vel ${velocities.join("/")}, ${ms} ms`, step, own, left, x.subarray(0, RETRIGGER_HITS * gap))) failures++;
      }
    }
  }
  return failures + retriggerRoutes("SNARE", 127);
}

// 16-bit PCM WAV → mono Float32Array, or null when it is anything else.
function readWav(path) {
  const b = readFileSync(path);
  let fmt = null;
  for (let o = 12; o + 8 <= b.length; ) {
    const id = b.toString("latin1", o, o + 4);
    const size = b.readUInt32LE(o + 4);
    if (id === "fmt ") {
      fmt = { channels: b.readUInt16LE(o + 10), sr: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    } else if (id === "data") {
      if (fmt?.bits !== 16) return null;
      const bytes = Math.min(size, b.length - o - 8);
      const x = new Float32Array(Math.floor(bytes / (2 * fmt.channels)));
      for (let i = 0; i < x.length; i++) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c++) sum += b.readInt16LE(o + 8 + (i * fmt.channels + c) * 2);
        x[i] = sum / fmt.channels / 32768;
      }
      return { x, sr: fmt.sr };
    }
    o += 8 + size + (size & 1);
  }
  return null;
}

if (flags.targets || flags.samples || flags.retriggers) {
  const targetsOk = !flags.targets || checkTargets();
  const samplesOk = !flags.samples || checkSamples();
  const retriggersOk = !flags.retriggers || checkRetriggers();
  process.exitCode = targetsOk && samplesOk && retriggersOk ? 0 : 1;
} else {
  for (const velocity of [127, 100]) kitTable("INIT", {}, velocity);

  header(`INIT, same frame, velocity 127, ${HITS} hits (dBFS)`);
  row("KICK+SNARE+CH", measure(paramsOf(), ["KICK", "SNARE", "CH"], 127));

  for (const [name, overrides] of Object.entries(KITS)) {
    for (const velocity of [127, 100]) kitTable(name, overrides, velocity);
  }

  kickSection();

  sweep("SNARE", "SNAP", [0, 32, 70, 100, 127]);
  sweep("SNARE", "DECAY", [0, 55, 100, 127]);
  sweep("CLAP", "TONE", [0, 60, 127]);
  sweep("CLAP", "DECAY", [0, 50, 100, 127]);
  envelopeTable(["SNARE", "CLAP"]);

  metalSection();

  if (!checkSamples()) process.exitCode = 1;
  if (!checkRetriggers()) process.exitCode = 1;
}

if (flags.wav) {
  header(`${flags.wav} (one-shots as shipped, dBFS)`);
  for (const file of readdirSync(flags.wav).filter((f) => /\.wav$/i.test(f)).sort()) {
    const wav = readWav(join(flags.wav, file));
    if (wav) row(file.replace(/\.wav$/i, "").slice(-17), summarize([analyze(wav.x, wav.sr)]));
    else console.log(`${file}: skipped (not 16-bit PCM)`);
  }
}
