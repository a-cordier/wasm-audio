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
  options: { targets: { type: "boolean", default: false }, wav: { type: "string" } },
});
const processorPath = positionals[0] ?? join(ROOT, "src/instruments/beatnik/beatnik-processor.js");

// ---------------------------------------------------------------- parameters

// Param indices — mirrors src/instruments/beatnik/types/beatnik-params.ts.
const PARAM_COUNT = 49;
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
  KICK_DRIVE: 48, // 39-47 are the route flags, left at 0 (main output)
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
  dequeueBefore() {
    const e = queue.shift();
    if (!e) return false;
    this.status = this.NOTE_ON;
    this.data1 = e.note;
    this.data2 = e.velocity;
    return true; // frame stays 0: play at the first sample of the block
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

if (flags.targets) {
  process.exitCode = checkTargets() ? 0 : 1;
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
}

if (flags.wav) {
  header(`${flags.wav} (one-shots as shipped, dBFS)`);
  for (const file of readdirSync(flags.wav).filter((f) => /\.wav$/i.test(f)).sort()) {
    const wav = readWav(join(flags.wav, file));
    if (wav) row(file.replace(/\.wav$/i, "").slice(-17), summarize([analyze(wav.x, wav.sr)]));
    else console.log(`${file}: skipped (not 16-bit PCM)`);
  }
}
