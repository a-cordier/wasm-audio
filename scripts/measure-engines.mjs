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

// Offline harness for the two C++/wasm engines, POLYTICKS and MONOLOG. It runs
// the real chain in plain Node — controller, node, param buffer, MIDI ring,
// processor, wasm kernel, every file as it is on disk — and prints level,
// alias residue and CPU, or holds the output to a bit-exact baseline.
//
//   npm run measure:polyticks                   every table
//   npm run measure:monolog
//   npm run measure:engines -- --snapshot       writes scripts/engine-baselines.json
//   npm run measure:engines -- --check          re-renders, exit 1 if a hash moved
//   ... -- --dump <dir>                         raw Float32 output per scenario
//   ... -- --check --ref <dir>                  adds the largest sample difference
//                                               against an earlier --dump
//   ... -- --wav <dir>                          16-bit stereo WAVs, to listen
//   ... -- --wasm <file>                        measures another build of the kernel
//                                               (one engine at a time)
//
// The bit-exact workflow: --dump <dir> with the old kernel in place, rebuild,
// then --check --ref <dir>. The kernels are build output (git-ignored), so a
// hash also moves when the COMPILER does: to judge a source change, take the
// snapshot from a build made with the same emscripten.
//
// Every render gets a fresh wasm instance. The kernels seed their noise, drift
// and phase generators from counters that live as long as the instance (one per
// AudioWorkletGlobalScope), so a second synth in the same scope does not
// render the same samples as the first; a first one always does.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const BASELINE = join(ROOT, "scripts/engine-baselines.json");
const SR = 48000;
const BLOCK = 128;
const CHANNELS = 2;

// Idle blocks ahead of the first note: polyticks ramps its params up from 0 in
// the first block and glides the stereo field over the next few dozen.
const WARMUP = 64 * BLOCK;

const fail = (message) => {
  console.error(`measure-engines: ${message}`);
  process.exit(1);
};

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    snapshot: { type: "boolean", default: false },
    check: { type: "boolean", default: false },
    dump: { type: "string" },
    ref: { type: "string" },
    wav: { type: "string" },
    wasm: { type: "string" },
  },
});

// ---------------------------------------------------------------- loading src/

if (!registerHooks) fail(`needs module.registerHooks (Node 22.15 or later), this is ${process.version}`);
const ts = createRequire(import.meta.url)("typescript");

// The dev server and the build serve every worklet file flat, by name, from
// this map; the processors' imports only resolve through it.
const workletFiles = new Map(
  Array.from(
    readFileSync(join(ROOT, "vite.config.ts"), "utf8").matchAll(/^\s*"([\w.-]+\.js)":\s*"(src\/[^"]+)"/gm),
    ([, file, dir]) => [file, join(ROOT, dir, file)]
  )
);
if (flags.wasm) {
  if (positionals.length !== 1) fail("--wasm needs exactly one engine: polyticks or monolog");
  if (!existsSync(flags.wasm)) fail(`no such file: ${flags.wasm}`);
}
const kernelPath = (engine) => (flags.wasm ? resolvePath(flags.wasm) : workletFiles.get(engine.kernel));

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : "";
    if (parent.startsWith(SRC) && specifier.startsWith(".")) {
      const name = basename(specifier);
      let path = null;
      if (name.endsWith(".js")) {
        const engine = Object.values(ENGINES).find((e) => e.kernel === name);
        path = engine ? kernelPath(engine) : workletFiles.get(name);
      } else {
        const base = resolvePath(dirname(parent), specifier);
        path = [`${base}.ts`, join(base, "index.ts")].find(existsSync);
      }
      if (path) return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith("file:")) return next(url, context);
    const path = fileURLToPath(url);
    const isKernel = path.endsWith(".wasmmodule.js") || (flags.wasm && path === resolvePath(flags.wasm));
    if (!path.startsWith(SRC) && !isKernel) return next(url, context);
    let source = readFileSync(path, "utf8");
    if (path.endsWith(".ts")) {
      source = ts.transpileModule(source, {
        fileName: path,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, useDefineForClassFields: false },
      }).outputText;
    }
    return { format: "module", source, shortCircuit: true };
  },
});

// ---------------------------------------------------------------- the worklet scope

// What the kernels need beyond standard Node: emscripten's glue calls
// Memory.toResizableBuffer(), which V8 only has in newer versions. The plain
// buffer is the same bytes; the glue takes its views again after each growth.
WebAssembly.Memory.prototype.toResizableBuffer ??= function () { return this.buffer; };

globalThis.sampleRate = SR;
globalThis.currentFrame = 0;
globalThis.AudioWorkletProcessor = class { port = { onmessage: null, postMessage() {} }; };
globalThis.GainNode = class { gain = { value: 1 }; connect() {} disconnect() {} };

let scope = null; // processor name -> class, for the scope in use
let lastNode = null; // the node the controller made last
globalThis.registerProcessor = (name, ctor) => scope.set(name, ctor);
globalThis.AudioWorkletNode = class {
  constructor(_context, name) {
    const Processor = scope.get(name);
    if (!Processor) fail(`no processor registered as "${name}"`);
    this.processor = new Processor();
    this.port = {
      onmessage: null,
      postMessage: (data) => this.processor.port.onmessage({ data }),
      close() {},
    };
    lastNode = this;
  }
  connect() {}
  disconnect() {}
};

// The query string makes Node evaluate the processor module again, and its
// top-level createModule() instantiate a new kernel: a new worklet scope.
let scopeCount = 0;
async function openScope(engine) {
  scope = new Map();
  await import(`${pathToFileURL(workletFiles.get(engine.processor)).href}?scope=${++scopeCount}`);
  return scope;
}

// ---------------------------------------------------------------- scenarios

const v = (values) => Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
const on = (t, note, velocity = 100) => ({ t, note, velocity });
const off = (t, note) => ({ t, note, velocity: 0 });
const byTime = (events) => events.map((e, i) => [e, i]).sort(([a, i], [b, j]) => a.t - b.t || i - j).map(([e]) => e);

const FFT_SIZE = 65536;
const TONE_SETTLE = 0.5; // s from the strike to the analysis window
const TONE_SECONDS = TONE_SETTLE + FFT_SIZE / SR + 0.02;

/** The bin nearest to `hz` where whatever folds lands between the harmonics:
 * off the first four multiples of the sample rate at least a tenth of the way
 * to the next one, off the first 16 at least clear of the analysis lobe. (At
 * 1000 Hz sharp every alias would sit exactly on a harmonic and hide.) */
function toneBin(hz) {
  const clear = (k) => Array.from({ length: 16 }, (_, j) => ((j + 1) * FFT_SIZE) % k)
    .every((d, j) => Math.min(d, k - d) > (j < 4 ? k / 10 : 12));
  const centre = Math.round((hz * FFT_SIZE) / SR);
  for (let d = 0; d < centre; d++) {
    if (clear(centre + d)) return centre + d;
    if (clear(centre - d)) return centre - d;
  }
  throw new Error(`no usable bin near ${hz} Hz`);
}

/** One steady note at (about) `hz`, exactly on an FFT bin. */
function tone(name, hz, state, extra = {}) {
  const bin = toneBin(hz);
  const f0 = (bin * SR) / FFT_SIZE;
  const note = Math.round(69 + 12 * Math.log2(f0 / 440));
  return { name, state, events: [{ t: 0, note, hz: f0, velocity: 127 }], seconds: TONE_SECONDS, tone: { bin, f0 }, ...extra };
}

const semitones = (n) => 63.5 + (n * 127) / 48; // raw OSC SEMI value, semiShiftRange ±24

// Poly: held note, same note again inside its release, release tail; six-note
// chord; then 20 notes in 200 ms over the chord's tails, which has to steal.
const POLY_PHRASE = {
  seconds: 2.6,
  events: byTime([
    on(0, 48, 110), off(0.3, 48), on(0.33, 48, 80), off(0.55, 48),
    ...[48, 55, 60, 63, 67, 70].flatMap((n) => [on(0.7, n), off(1.1, n)]),
    ...Array.from({ length: 20 }, (_, i) => 41 + 2 * i).flatMap((n, i) => [on(1.15 + i * 0.01, n, 60 + 3 * i), off(1.7, n)]),
  ]),
};

// Mono: held note, same note again inside its release, release tail; a legato
// pair whose upper note falls back to the held lower one; then the lower note
// of a pair let go first, which must not touch the one sounding.
const MONO_PHRASE = {
  seconds: 2.6,
  events: byTime([
    on(0, 36, 110), off(0.3, 36), on(0.33, 36, 80), off(0.55, 36),
    on(0.8, 36), on(1.0, 43, 127), off(1.2, 43), off(1.4, 36),
    on(1.6, 48, 60), on(1.75, 41), off(1.85, 48), off(2.0, 41),
  ]),
};

// One pitch struck again and again inside its release, at these velocities.
const restrike = (note, velocities) => ({
  seconds: velocities.length * 0.33 + 0.4,
  events: velocities.flatMap((velocity, i) => [on(i * 0.33, note, velocity), off(i * 0.33 + 0.3, note)]),
});
// Three notes on one frame, then one more once they are gone: on a mono voice
// the second and the third strike one that has not sounded yet.
const ONE_BLOCK = {
  seconds: 1.4,
  events: byTime([36, 43, 48].flatMap((note) => [0, 0.8].flatMap((t) => [on(t, note, 100), off(t + 0.3, note)]))),
};
// A line on one sounding voice, loud and soft, low and high: three notes over a
// held one, a fall back to it, then one struck inside the release.
const VELOCITY_LINE = {
  seconds: 2.2,
  events: [
    on(0, 36, 127), on(0.3, 60, 30), off(0.6, 60), on(0.7, 55, 127), off(1.0, 55), on(1.1, 72, 60), off(1.4, 72),
    off(1.5, 36), on(1.52, 48, 127), off(1.8, 48),
  ],
};

// One pitch struck again while it is held. `heard` says which note sounds in a
// window (seconds, null = silence); a render that disagrees fails, whatever its
// hash. The LEGACY stream is what SEQUELS sent for a tie until 2026-12-31: with
// one stack entry per pitch its first off releases the note.
const REPEATS = {
  "tie (on, off)": {
    seconds: 1.4, events: [on(0, 48), off(0.75, 48)],
    heard: [[0.05, 0.25, 48], [0.55, 0.75, 48], [1.2, 1.4, null]],
  },
  "LEGACY tie (on, on+off, off)": {
    seconds: 1.4, events: [on(0, 48), on(0.25, 48), off(0.25, 48), off(0.75, 48)],
    heard: [[0.05, 0.25, 48], [0.6, 0.75, null], [1.2, 1.4, null]],
  },
  "A B A, off A, off B": {
    seconds: 1.6, events: [on(0, 48), on(0.2, 55), on(0.4, 48), off(0.6, 48), off(0.9, 55)],
    heard: [[0.75, 0.9, 55], [1.4, 1.6, null]],
  },
  "A A, off A": {
    seconds: 1.2, events: [on(0, 48), on(0.25, 48), off(0.5, 48)],
    heard: [[0.3, 0.5, 48], [1, 1.2, null]],
  },
};
const repeats = (mode, scenario) =>
  Object.entries(REPEATS).map(([name, phrase]) => ({ name: `${mode}: ${name}`, ...phrase, ...scenario }));

async function polyticks() {
  const dir = pathToFileURL(join(SRC, "instruments/polyticks")).href;
  const { SynthController } = await import(`${dir}/synth-controller.ts`);
  const { PresetOptions } = await import(`${dir}/presets.ts`);
  const { OscillatorMode: Osc } = await import(`${dir}/types/oscillator-mode.ts`);
  const { FilterMode } = await import(`${dir}/types/filter-mode.ts`);
  const { LfoDestination } = await import(`${dir}/types/lfo-destination.ts`);
  const { OscRouting } = await import(`${dir}/types/osc-routing.ts`);
  const { VoiceMode } = await import(`${dir}/types/voice-mode.ts`);

  // One oscillator, no sub (it sits an octave down: a second fundamental),
  // flat envelope, filter open. Everything else is the state factory's INIT.
  const steady = v({ attack: 0, decay: 0, sustain: 127, release: 20 });
  const plucked = v({ attack: 5, decay: 10, sustain: 40, release: 20 });
  const routing = (values) => v({ routing: OscRouting.MIX, subLevel: 0, ...values });
  const plain = (values = {}) => ({ envelope: steady, routing: routing(), ...values });
  const filter = (cutoff, drive) => v({ cutoff, drive });
  const sync = (semi, slave = {}) => plain({
    osc2: v({ semiShift: semitones(semi), ...slave }), osc2Amplitude: { value: 127 }, routing: routing({ routing: OscRouting.SYNC }),
  });
  const fm = (semi, mode = Osc.SINE) => plain({
    osc1: v({ mode }), osc2: v({ mode, semiShift: semitones(semi) }),
    routing: routing({ routing: OscRouting.FM, fmIndex: 127 }),
  });
  const chord16 = Array.from({ length: 16 }, (_, i) => on(0, 36 + 3 * i));
  const held16 = Array.from({ length: 16 }, (_, i) => on(0, 36 + 2 * i, 127));
  const stack = v({ voices: 7, detune: 52, spread: 100 });
  // 20 ms attacks: the envelopes restart without a step of their own.
  const swelling = (values = {}) => plain({
    envelope: v({ attack: 5, decay: 0, sustain: 127, release: 20 }), filter: filter(45, 0),
    cutoffMod: v({ attack: 5, decay: 40, amount: 40, velocity: 127 }), ...values,
  });

  return {
    create: (context) => new SynthController(context),
    scenarios: [
      ...PresetOptions.map((p) => ({ name: `preset ${p.name}`, state: p.value, ...POLY_PHRASE })),

      tone("saw 1k, drive 0, cutoff 90", 1000, plain({ filter: filter(90, 0) })),
      tone("saw 1k, drive 64, cutoff 90", 1000, plain({ filter: filter(90, 64) })),
      tone("saw 1k, drive 127, cutoff 90", 1000, plain({ filter: filter(90, 127) })),
      tone("saw 1k, drive 0, cutoff 127", 1000, plain()),
      tone("saw 1k, drive 64, cutoff 127", 1000, plain({ filter: filter(127, 64) })),
      tone("saw 1k, drive 127, cutoff 127", 1000, plain({ filter: filter(127, 127) })),
      tone("saw C7", 2093, plain()),
      tone("square C7", 2093, plain({ osc1: v({ mode: Osc.SQUARE }) })),
      tone("sync saw 220, osc2 +7 st", 220, sync(7)),
      tone("sync saw 440, osc2 +7 st", 440, sync(7)),
      tone("sync saw 880, osc2 +7 st", 880, sync(7)),
      tone("sync saw 1760, osc2 +7 st", 1760, sync(7)),
      tone("sync saw 440, osc2 +19 st", 440, sync(19)),
      tone("sync saw 220, osc2 +23 st", 220, sync(23)),
      tone("sync saw 1760, osc2 +23 st", 1760, sync(23)),
      tone("sync saw 880, osc2 -5 st", 880, sync(-5)),
      // Slave and master wrap on the same instant: the restart must do nothing.
      tone("sync saw 440, osc2 +0 st", 440, sync(0)),
      tone("sync square 440, osc2 +7 st", 440, sync(7, { mode: Osc.SQUARE })),
      tone("sync square 20% 440, osc2 +19 st", 440, sync(19, { mode: Osc.SQUARE, cycle: 25 })),
      tone("sync triangle 440, osc2 +7 st", 440, sync(7, { mode: Osc.TRIANGLE })),
      tone("sync triangle 440, osc2 +19 st", 440, sync(19, { mode: Osc.TRIANGLE })),
      tone("sync sine 440, osc2 +7 st", 440, sync(7, { mode: Osc.SINE })),
      {
        name: "sync saw, osc2 swept 0 to +24 st", state: sync(0), seconds: 2, events: [on(0, 45, 127), off(1.8, 45)],
        sweep: (c, t) => c.setOsc2SemiShift(semitones(Math.min(24, 15 * t))),
      },
      tone("fm sine 440, 1:1, index 127", 440, fm(0)),
      tone("fm sine 880, 1:2, index 127", 880, fm(12)),
      tone("fm sine 3520, 1:2, index 127", 3520, fm(12)),
      tone("fm saw 440, 1:1, index 127", 440, fm(0, Osc.SAWTOOTH)),
      { name: "unison 7, one note", state: plain({ unison: stack }), events: [on(0, 45, 127), off(1.4, 45)], seconds: 1.8 },

      // Steals: 16 held notes, then more. The old note must leave without a step
      // although the new one differs in velocity, in place and in timbre.
      {
        name: "steal: dark, velocity 127 to 30", seconds: 1,
        state: plain({ filter: filter(45, 0) }), events: [...held16, on(0.5, 72, 30), on(0.7, 75, 30)],
      },
      {
        name: "steal: 6 at once, unison 7, spread", seconds: 1,
        state: plain({ filter: v({ cutoff: 70, resonance: 90, drive: 0 }), unison: stack, space: v({ spread: 127 }) }),
        events: [...held16, ...[72, 75, 79, 82, 84, 87].map((n) => on(0.5, n, 60))],
      },
      {
        name: "steal: 20 notes in one block", seconds: 1, state: plain({ filter: filter(70, 0) }),
        events: [...held16, ...Array.from({ length: 20 }, (_, i) => on(0.5, 70 + i, 90))],
      },

      // A new velocity, or in mono a new place in the field, on a voice that is
      // sounding: it glides in. At one velocity there is nothing to glide.
      { name: "re-strike in release, velocity 127 30 127", state: swelling(), ...restrike(48, [127, 30, 127]) },
      { name: "re-strike in release, one velocity", state: swelling(), ...restrike(48, [100, 100, 100]) },
      ...[["legato", 0], ["retrigger", 1]].map(([name, retrigger]) => ({
        name: `mono ${name}, velocity and place move`, state: swelling({ space: v({ spread: 127 }) }), voices: 1, ...VELOCITY_LINE,
        setup: (c) => c.setVoiceMode(VoiceMode.MONO).setRetrigger(retrigger),
      })),

      // ATTACK 0 on a voice that is sounding: a 2 ms attack, not a step. On one
      // that is not, no floor: the note opens as it always did.
      { name: "ATTACK 0, re-strike, amp alone", state: plain({ filter: filter(45, 0) }), ...restrike(48, [60, 60, 127, 30]) },
      {
        name: "ATTACK 0, re-strike, amp + cutoff", ...restrike(48, [60, 60, 127, 30]),
        state: plain({ filter: filter(45, 0), cutoffMod: v({ attack: 0, decay: 40, amount: 60, velocity: 127 }) }),
      },
      ...[["line", VELOCITY_LINE], ["three notes in one block", ONE_BLOCK]].map(([name, phrase]) => ({
        name: `ATTACK 0, mono retrigger, ${name}`, voices: 1, ...phrase,
        state: plain({
          envelope: v({ attack: 0, decay: 10, sustain: 40, release: 20 }), filter: filter(45, 0),
          cutoffMod: v({ attack: 0, decay: 40, amount: 60, velocity: 0 }),
        }),
        setup: (c) => c.setVoiceMode(VoiceMode.MONO).setRetrigger(1),
      })),

      // Paths no preset and no tone above reaches.
      {
        name: "mono, glide, legato", state: plain({ envelope: plucked }), voices: 1, ...MONO_PHRASE,
        setup: (c) => c.setVoiceMode(VoiceMode.MONO).setGlideTime(0.4).setRetrigger(0),
      },
      {
        name: "mono, glide, retrigger", state: plain({ envelope: plucked }), voices: 1, ...MONO_PHRASE,
        setup: (c) => c.setVoiceMode(VoiceMode.MONO).setGlideTime(0.4).setRetrigger(1),
      },
      {
        name: "synced LFOs, drift, noise", ...POLY_PHRASE,
        state: {
          osc2: v({ mode: Osc.TRIANGLE, centShift: 80 }), osc2Amplitude: { value: 64 }, noiseLevel: { value: 20 },
          filter: v({ mode: FilterMode.HIGHPASS, cutoff: 40, resonance: 60, drive: 30 }),
          lfo1: v({ mode: Osc.TRIANGLE, modAmount: 60, destination: LfoDestination.RESONANCE, sync: 127, div: 4 }),
          lfo2: v({ mode: Osc.SQUARE, modAmount: 30, destination: LfoDestination.FREQUENCY, sync: 127, div: 5 }),
          space: v({ spread: 90, width: 90, drift: 127, pitchDrift: 100 }), unison: v({ voices: 4, detune: 80, spread: 64 }),
        },
      },

      ...repeats("poly", { state: plain(), setup: (c) => c.setVoiceMode(VoiceMode.POLY) }),
      ...repeats("mono", { state: plain(), voices: 1, setup: (c) => c.setVoiceMode(VoiceMode.MONO).setRetrigger(0) }),
      ...repeats("retrig", { state: plain(), voices: 1, setup: (c) => c.setVoiceMode(VoiceMode.MONO).setRetrigger(1) }),

      {
        name: "stress: 16 voices x unison 7", seconds: 2, events: chord16,
        state: plain({ osc2Amplitude: { value: 64 }, filter: filter(100, 0), unison: stack, routing: routing({ subLevel: 64 }) }),
      },
      {
        name: "stress: the same, FM, drive 64", seconds: 2, events: chord16,
        state: plain({
          osc2Amplitude: { value: 64 }, filter: filter(100, 64), unison: stack,
          routing: routing({ routing: OscRouting.FM, fmIndex: 64, subLevel: 64 }),
        }),
      },
    ],
  };
}

async function monolog() {
  const dir = pathToFileURL(join(SRC, "instruments/monolog")).href;
  const { MonologController } = await import(`${dir}/monolog-controller.ts`);
  const { MonologPresetOptions } = await import(`${dir}/presets.ts`);
  const { MonologFilterModel: Model } = await import(`${dir}/types/monolog-params.ts`);
  const { MonologLfoDestination } = await import(`${dir}/types/lfo-destination.ts`);
  const { OscillatorMode: Osc } = await import(pathToFileURL(join(SRC, "instruments/polyticks/types/oscillator-mode.ts")).href);

  const plain = (values = {}) => ({
    osc: v({ subLevel: 0 }),
    ampEnv: v({ attack: 0, decay: 0, sustain: 127, release: 15 }),
    filterEnv: v({ amount: 0, velocity: 0 }),
    filter: v({ cutoff: 127, resonance: 0, drive: 0 }),
    performance: v({ glide: 0 }),
    ...values,
  });
  const models = Object.entries(Model);

  return {
    create: (context) => new MonologController(context),
    scenarios: [
      ...MonologPresetOptions.map((p) => ({ name: `preset ${p.name}`, state: p.value, ...MONO_PHRASE })),

      ...[[127, 0], [0, 127], [127, 127]].flatMap(([drive, dirt]) => models.map(([name, model]) =>
        tone(`saw 1k, ${name}, drive ${drive}, dirt ${dirt}`, 1000, plain({
          filter: v({ model, cutoff: 90, resonance: 0, drive }), performance: v({ glide: 0, dirt }),
        })))),
      tone("saw C7", 2093, plain()),
      tone("square C7", 2093, plain({ osc: v({ mode: Osc.SQUARE, subLevel: 0 }) })),

      // What no preset reaches: the appended params, the synced LFO, the noise.
      {
        name: "detune, drift, dirt, accent", ...MONO_PHRASE,
        state: {
          osc: v({ subLevel: 60, subOctave: 127, subWave: Osc.TRIANGLE, noiseLevel: 20, detune: 60, drift: 100 }),
          filter: v({ model: Model.KORG, cutoff: 60, resonance: 60, drive: 60 }),
          lfo: v({ mode: Osc.SAWTOOTH, rate: 30, amount: 30, destination: MonologLfoDestination.PULSE_WIDTH, delay: 30, keySync: 0 }),
          performance: v({ glide: 40, legato: 127, accent: 100, dirt: 60 }),
        },
      },
      {
        name: "synced LFO on pitch", ...MONO_PHRASE,
        state: plain({ lfo: v({ mode: Osc.SQUARE, amount: 60, destination: MonologLfoDestination.PITCH, sync: 127, div: 5 }) }),
      },

      ...[["off", 0], ["on", 127]].map(([name, legato]) => ({
        name: `legato ${name}, velocity moves, accent`, ...VELOCITY_LINE,
        state: plain({
          filter: v({ cutoff: 45, resonance: 0, drive: 0 }), filterEnv: v({ attack: 5, decay: 40, amount: 40, velocity: 60 }),
          performance: v({ glide: 0, legato, accent: 127 }),
        }),
      })),

      // As on polyticks: a floor under the re-attack, none under a first one.
      ...[["amp alone", 0, VELOCITY_LINE], ["amp + filter", 60, VELOCITY_LINE], ["three notes in one block", 60, ONE_BLOCK]].map(([name, amount, phrase]) => ({
        name: `ATTACK 0, retrigger, ${name}`, ...phrase,
        state: plain({
          ampEnv: v({ attack: 0, decay: 10, sustain: 40, release: 15 }), filter: v({ cutoff: 45, resonance: 0, drive: 0 }),
          filterEnv: v({ attack: 0, decay: 40, amount, velocity: 0 }), performance: v({ glide: 0, legato: 0 }),
        }),
      })),

      ...repeats("legato off", { state: plain({ performance: v({ glide: 0, legato: 0 }) }) }),
      ...repeats("legato on", { state: plain({ performance: v({ glide: 0, legato: 127 }) }) }),

      ...models.map(([name, model]) => ({
        name: `stress: ${name}, everything on`, seconds: 2, events: [on(0, 36, 127)],
        state: plain({
          osc: v({ subLevel: 80, noiseLevel: 20, detune: 60, drift: 60 }),
          filter: v({ model, cutoff: 80, resonance: 60, drive: 80 }),
          lfo: v({ amount: 40, destination: MonologLfoDestination.PITCH }),
          performance: v({ glide: 0, dirt: 64 }),
        }),
      })),
    ],
  };
}

// `paramCount` is what the scenarios above were written against. When an engine
// gains a param, give it a scenario, then raise the number.
const ENGINES = {
  polyticks: {
    load: polyticks, paramCount: 47, processor: "synth-processor.js", kernel: "voice-kernel.wasmmodule.js",
    layers: ["polyticks/synth-processor.js", "polyticks/synth-node.ts", "polyticks/engine/synth-engine.h"],
  },
  monolog: {
    load: monolog, paramCount: 32, processor: "monolog-processor.js", kernel: "monolog-kernel.wasmmodule.js",
    layers: ["monolog/monolog-processor.js", "monolog/types/monolog-params.ts", "monolog/engine/monolog-engine.h"],
  },
};

function guardEngine(name, engine) {
  for (const file of [engine.processor, engine.kernel]) {
    if (!workletFiles.has(file)) fail(`${file} is not in vite.config.ts's workletFiles`);
    if (!existsSync(workletFiles.get(file))) fail(`${workletFiles.get(file)} is missing — run make build`);
  }
  for (const layer of engine.layers) {
    const count = Number(readFileSync(join(SRC, "instruments", layer), "utf8").match(/PARAM_COUNT\s*[:=]\s*(\d+)/)?.[1]);
    if (count !== engine.paramCount) {
      fail(`${name}: PARAM_COUNT is ${count} in ${layer}, the scenarios were written for ${engine.paramCount}. ` +
        "Cover the new param with a scenario, then raise paramCount in this script.");
    }
  }
}

// ---------------------------------------------------------------- rendering

const sha256 = (...chunks) => chunks.reduce((h, c) => h.update(c), createHash("sha256")).digest("hex");
const bytesOf = (x) => new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
const framesOf = (scenario) => Math.ceil((WARMUP + scenario.seconds * SR) / BLOCK) * BLOCK;

/** Each leaf of `patch` must read back from the controller: the state factories
 * drop a key they do not know, and the scenario would quietly play INIT. */
function guardState(scenario, patch, state, path = []) {
  for (const [key, value] of Object.entries(patch)) {
    const at = [...path, key];
    if (typeof value === "object") guardState(scenario, value, state?.[key] ?? {}, at);
    else if (state?.[key] !== value) fail(`"${scenario.name}": ${at.join(".")} = ${value} did not reach the controller's state`);
  }
}

/** Mounts the engine in the current scope as the shell does, and queues the
 * scenario's notes, frame-stamped, on its MIDI ring. */
function mount(engine, scenario) {
  const controller = engine.create({ state: "running", sampleRate: SR });
  controller.init();
  controller.onClock({ contextTime: 0, startFrame: 0, bpm: 120 }, true);
  controller.setState(scenario.state);
  guardState(scenario, scenario.state, controller.getState());
  scenario.setup?.(controller);
  const node = lastNode;
  for (const { t, note, hz, velocity } of scenario.events) {
    const frame = WARMUP + Math.round(t * SR);
    // The controller's own MIDI entry; a tone needs a frequency off the
    // keyboard's grid, so it goes in one call lower, at the node.
    if (hz) node.noteOn(note, hz, velocity, frame);
    else {
      controller.receive({
        status: velocity > 0 ? engine.Status.NOTE_ON : engine.Status.NOTE_OFF,
        channel: 0, data1: note, data2: velocity, timestamp: 0, frame,
      });
    }
  }
  const params = new Float32Array(node.params.buffer);
  if (params.length !== engine.paramCount) fail(`the param buffer holds ${params.length} floats, expected ${engine.paramCount}`);
  const knobs = scenario.sweep ? (frame) => scenario.sweep(controller, Math.max(0, frame - WARMUP) / SR) : null;
  const inputs = [scenario.events, scenario.seconds, ...(scenario.sweep ? [String(scenario.sweep)] : [])];
  return { controller, node, knobs, inputs: sha256(bytesOf(params.slice()), JSON.stringify(inputs)) };
}

const blockOut = [Array.from({ length: CHANNELS }, () => new Float32Array(BLOCK))];

/** Runs a mounted engine to the scenario's end; `out` receives the channels.
 * `knobs`, when the scenario has a `sweep`, turns them ahead of each block.
 * Returns the milliseconds spent. */
function run(node, frames, out, knobs = null) {
  const started = performance.now();
  for (let n = 0; n < frames; n += BLOCK) {
    globalThis.currentFrame = n;
    knobs?.(n);
    node.processor.process([], blockOut);
    if (out) for (let c = 0; c < CHANNELS; c++) out[c].set(blockOut[0][c], n);
  }
  return performance.now() - started;
}

const SILENT = 0.01; // RMS; the held note sits near 0.3
const noteHz = (note) => 440 * 2 ** ((note - 69) / 12);

/** What `scenario.heard` promises and the render does not do. The note in a
 * window is the struck one whose fundamental is strongest there. */
function misheard(scenario, channel) {
  const struck = [...new Set(scenario.events.map((e) => e.note))];
  return (scenario.heard ?? []).flatMap(([from, to, expected]) => {
    const x = channel.subarray(WARMUP + Math.round(from * SR), WARMUP + Math.round(to * SR));
    const level = Math.sqrt(x.reduce((sum, s) => sum + s * s, 0) / x.length);
    const strength = (note) => {
      const step = (2 * Math.PI * noteHz(note)) / SR;
      let re = 0;
      let im = 0;
      x.forEach((s, i) => { re += s * Math.cos(step * i); im += s * Math.sin(step * i); });
      return Math.hypot(re, im);
    };
    const note = level < SILENT ? null : struck.reduce((a, b) => (strength(b) > strength(a) ? b : a));
    const word = (n) => (n === null ? "silence" : `note ${n}`);
    return note === expected ? [] : [`${from}-${to} s: ${word(note)} (rms ${level.toFixed(3)}), expected ${word(expected)}`];
  });
}

/** One render in a scope of its own: `data` is the channels end to end. */
async function render(engine, scenario) {
  await openScope(engine);
  const { controller, node, knobs, inputs } = mount(engine, scenario);
  const frames = framesOf(scenario);
  const data = new Float32Array(frames * CHANNELS);
  const channels = Array.from({ length: CHANNELS }, (_, c) => data.subarray(c * frames, (c + 1) * frames));
  run(node, frames, channels, knobs);
  controller.dispose();
  let peak = 0;
  let sum = 0;
  for (const x of data) {
    if (!Number.isFinite(x)) fail(`"${scenario.name}" rendered a non-finite sample`);
    peak = Math.max(peak, Math.abs(x));
    sum += x * x;
  }
  // RMS over what follows the silent warm-up.
  const rms = Math.sqrt(sum / ((frames - WARMUP) * CHANNELS));
  return { data, channels, inputs, frames, peak, rms, sha256: sha256(bytesOf(data)), wrong: misheard(scenario, channels[0]) };
}

const maxDiff = (a, b) => {
  let worst = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) worst = Math.max(worst, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
  return worst;
};

// ---------------------------------------------------------------- residue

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
    for (let k = 0; k < half; k++) {
      const wr = Math.cos((2 * Math.PI * k) / len);
      const wi = -Math.sin((2 * Math.PI * k) / len);
      for (let a = k; a < n; a += len) {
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

// 4-term Blackman-Harris: sidelobes under -92 dB, main lobe 4 bins either side.
const LOBE = 4;
const WINDOW = Float64Array.from({ length: FFT_SIZE }, (_, i) => {
  const p = (2 * Math.PI * i) / FFT_SIZE;
  return 0.35875 - 0.48829 * Math.cos(p) + 0.14128 * Math.cos(2 * p) - 0.01168 * Math.cos(3 * p);
});
// A sine's peak bin holds 1/ENBW of its energy.
const ENBW = (FFT_SIZE * WINDOW.reduce((s, w) => s + w * w, 0)) / WINDOW.reduce((s, w) => s + w, 0) ** 2;

const powerDb = (x) => (x > 0 ? 10 * Math.log10(x) : -Infinity);
const toDb = (x) => powerDb(x * x);

/** Everything further than LOBE bins from DC and from a harmonic of `bin`,
 * against the total without DC; `spur` is the strongest single line in it. */
function residue(x, bin) {
  const re = Float64Array.from(WINDOW, (w, i) => w * x[i]);
  const im = new Float64Array(FFT_SIZE);
  fft(re, im);
  let total = 0;
  let rest = 0;
  let worst = 0;
  let worstBin = 0;
  for (let k = LOBE + 1; k < FFT_SIZE / 2; k++) {
    const e = re[k] * re[k] + im[k] * im[k];
    total += e;
    const d = k % bin;
    if (Math.min(d, bin - d) <= LOBE) continue;
    rest += e;
    if (e > worst) { worst = e; worstBin = k; }
  }
  return { residue: powerDb(rest / total), spur: powerDb((worst * ENBW) / total), spurHz: (worstBin * SR) / FFT_SIZE };
}

/** A saw built from its harmonics below Nyquist, rounded to Float32 as the
 * engines' output is; `extra` adds one inharmonic sine at that many dB under
 * the saw's own energy. */
function syntheticSaw(bin, extra = null) {
  const x = new Float64Array(FFT_SIZE);
  const step = (2 * Math.PI) / FFT_SIZE;
  let energy = 0;
  for (let h = 1; h * bin < FFT_SIZE / 2; h++) {
    const amp = 0.5 / h;
    energy += amp * amp;
    for (let i = 0; i < FFT_SIZE; i++) x[i] += amp * Math.sin(step * ((h * bin * i) % FFT_SIZE));
  }
  if (extra !== null) {
    const amp = Math.sqrt(energy) * 10 ** (extra / 20);
    const at = Math.round(bin * 3.4);
    for (let i = 0; i < FFT_SIZE; i++) x[i] += amp * Math.sin(step * ((at * i) % FFT_SIZE));
  }
  return Float32Array.from(x);
}

const toneWindow = (channel) => {
  const start = WARMUP + Math.round(TONE_SETTLE * SR);
  return channel.subarray(start, start + FFT_SIZE);
};

// ---------------------------------------------------------------- tables

const NAME = 38;
const cell = (value, width, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "-").padStart(width);
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

/** Most notes held at once (release tails not counted), against the voices. */
function heldNotes(scenario, max) {
  let held = 0;
  let most = 0;
  for (const e of scenario.events) most = Math.max(most, (held += e.velocity > 0 ? 1 : -1));
  return most > max ? `${max} (${most})` : `${most}`;
}

function levelTable(rows) {
  console.log("\n== level, both channels (dBFS) ==");
  console.log("".padEnd(NAME) + "peak".padStart(8) + "rms".padStart(8) + "   two fresh instances");
  for (const { scenario, first, same } of rows) {
    console.log(
      scenario.name.padEnd(NAME) + cell(toDb(first.peak), 8) + cell(toDb(first.rms), 8) +
      (same ? "   identical" : "   NON-DETERMINISTIC")
    );
  }
}

function residueTable(rows) {
  const row = (name, f0, m) => console.log(
    name.padEnd(NAME) + cell(f0, 9) + cell(m.residue, 10) + cell(m.spur, 11) + cell(m.spurHz, 10, 0)
  );
  console.log(`\n== inharmonic residue, dB under the total: ${FFT_SIZE}-point Blackman-Harris, ±${LOBE} bins per harmonic ==`);
  console.log("".padEnd(NAME) + "f0 Hz".padStart(9) + "residue".padStart(10) + "worst line".padStart(11) + "at Hz".padStart(10));
  const bin = toneBin(1000);
  const f0 = (bin * SR) / FFT_SIZE;
  row("method: synthetic saw (the floor)", f0, residue(syntheticSaw(bin), bin));
  row("method: the same, a line at -80 dB", f0, residue(syntheticSaw(bin, -80), bin));
  for (const { scenario, first } of rows) {
    if (scenario.tone) row(scenario.name, scenario.tone.f0, residue(toneWindow(first.channels[0]), scenario.tone.bin));
  }
}

const CPU_RUNS = 5;
async function cpuTable(engine, scenarios, voices) {
  console.log(`\n== CPU, % of realtime, median of ${CPU_RUNS} runs after a warm-up run (${process.version}, ${process.arch}) ==`);
  console.log("".padEnd(NAME) + "seconds".padStart(8) + "held".padStart(9) + "median".padStart(9) + "min".padStart(8) + "max".padStart(8));
  // One scope for the whole table, as in the app: the kernel is compiled once.
  await openScope(engine);
  const once = (scenario) => {
    const { controller, node, knobs } = mount(engine, scenario);
    const frames = framesOf(scenario);
    const ms = run(node, frames, null, knobs);
    controller.dispose();
    return (ms / ((frames / SR) * 1000)) * 100;
  };
  for (const scenario of scenarios) once(scenario);
  for (const scenario of scenarios) {
    once(scenario);
    const loads = Array.from({ length: CPU_RUNS }, () => once(scenario));
    console.log(
      scenario.name.padEnd(NAME) + cell(framesOf(scenario) / SR, 8) + heldNotes(scenario, scenario.voices ?? voices).padStart(9) +
      cell(median(loads), 9, 2) + cell(Math.min(...loads), 8, 2) + cell(Math.max(...loads), 8, 2)
    );
  }
}

// ---------------------------------------------------------------- files

const slug = (engineName, scenario) => `${engineName}--${scenario.name.toLowerCase().replace(/[^a-z0-9+]+/g, "-")}`;

function writeWav(path, channels) {
  const frames = channels[0].length;
  const block = channels.length * 2;
  const b = Buffer.alloc(44 + frames * block);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + frames * block, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels.length, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * block, 28);
  b.writeUInt16LE(block, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(frames * block, 40);
  for (let i = 0; i < frames; i++) {
    channels.forEach((x, c) => {
      b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), 44 + i * block + c * 2);
    });
  }
  writeFileSync(path, b);
}

function writeOutputs(engineName, scenario, rendered) {
  if (flags.dump) writeFileSync(join(flags.dump, `${slug(engineName, scenario)}.f32`), bytesOf(rendered.data));
  if (flags.wav) {
    writeWav(join(flags.wav, `${slug(engineName, scenario)}.wav`), rendered.channels.map((x) => x.subarray(WARMUP)));
    if (rendered.peak > 1) console.log(`${scenario.name}: peaks at ${toDb(rendered.peak).toFixed(1)} dBFS, clipped in the WAV`);
  }
}

// ---------------------------------------------------------------- the baseline

const readBaseline = () => (existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : { engines: {} });

async function snapshot(name, engine) {
  const scenarios = {};
  const loose = [];
  for (const scenario of engine.scenarios) {
    const first = await render(engine, scenario);
    const second = await render(engine, scenario);
    writeOutputs(name, scenario, first);
    if (first.wrong.length) fail(`"${scenario.name}" ${first.wrong.join("; ")}`);
    if (first.sha256 !== second.sha256) {
      loose.push(scenario.name);
      scenarios[scenario.name] = { nonDeterministic: true };
      continue;
    }
    const { inputs, frames, peak, rms } = first;
    scenarios[scenario.name] = { sha256: first.sha256, inputs, frames, peak, rms };
  }
  const baseline = readBaseline();
  baseline.sampleRate = SR;
  baseline.engines[name] = { paramCount: engine.paramCount, kernel: sha256(readFileSync(kernelPath(engine))), scenarios };
  writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`${name}: ${engine.scenarios.length - loose.length} scenario(s) written to ${BASELINE}`);
  for (const s of loose) console.log(`  NON-DETERMINISTIC, excluded from the contract: ${s}`);
}

/** The dumped render behind a baseline entry, or why there is none. */
function reference(name, scenario, before) {
  if (!flags.ref) return { why: "no --ref" };
  const path = join(flags.ref, `${slug(name, scenario)}.f32`);
  if (!existsSync(path)) return { why: `${path} is missing` };
  const bytes = readFileSync(path);
  if (sha256(bytes) !== before.sha256) return { why: `${path} is not the baseline's render` };
  return { data: new Float32Array(new Uint8Array(bytes).buffer) };
}

async function check(name, engine) {
  const baseline = readBaseline().engines[name];
  if (!baseline) fail(`no baseline for ${name} — run with --snapshot first`);
  const sameKernel = sha256(readFileSync(kernelPath(engine))) === baseline.kernel;
  console.log(`\n${name}: the kernel file is ${sameKernel ? "the one the baseline was taken from" : "a different build from the baseline's"}`);
  let failures = 0;
  const miss = (scenario, message) => { failures++; console.log(`FAIL ${scenario.padEnd(NAME)} ${message}`); };

  for (const scenario of engine.scenarios) {
    const before = baseline.scenarios[scenario.name];
    if (!before) { miss(scenario.name, "not in the baseline — new scenario or preset"); continue; }
    if (before.nonDeterministic) { console.log(`SKIP ${scenario.name}: NON-DETERMINISTIC, not covered`); continue; }
    const after = await render(engine, scenario);
    writeOutputs(name, scenario, after);
    if (after.wrong.length) { miss(scenario.name, after.wrong.join("; ")); continue; }
    if (after.sha256 === before.sha256) continue;
    if (after.inputs !== before.inputs) {
      miss(scenario.name, "the INPUTS moved (preset, state mapping or phrase edited): says nothing about the engine");
      continue;
    }
    const again = await render(engine, scenario);
    const ref = reference(name, scenario, before);
    const moved = (key) => `${key} ${toDb(before[key]).toFixed(3)} -> ${toDb(after[key]).toFixed(3)} dBFS`;
    miss(scenario.name, `${moved("peak")}, ${moved("rms")}, largest sample difference ` +
      (ref.data ? `${maxDiff(ref.data, after.data).toExponential(3)}` : `unknown (${ref.why})`) +
      (again.sha256 === after.sha256 ? "" : " — and it is no longer deterministic"));
  }
  const known = new Set(engine.scenarios.map((s) => s.name));
  for (const gone of Object.keys(baseline.scenarios).filter((s) => !known.has(s))) miss(gone, "in the baseline, no longer rendered");
  console.log(failures ? `${name}: ${failures} scenario(s) off the baseline` : `${name}: all ${engine.scenarios.length} scenarios bit-identical to the baseline`);
  return failures === 0;
}

async function measure(name, engine) {
  console.log(`\n######## ${name.toUpperCase()}: ${engine.scenarios.length} scenarios, ${SR} Hz`);
  const rows = [];
  for (const scenario of engine.scenarios) {
    const first = await render(engine, scenario);
    const second = await render(engine, scenario);
    writeOutputs(name, scenario, first);
    rows.push({ scenario, first, same: first.sha256 === second.sha256 });
  }
  levelTable(rows);
  residueTable(rows);
  await cpuTable(engine, engine.scenarios, name === "polyticks" ? 16 : 1);
}

// ---------------------------------------------------------------- main

const unknown = positionals.filter((p) => !(p in ENGINES));
if (unknown.length) fail(`unknown engine: ${unknown.join(", ")} (${Object.keys(ENGINES).join(", ")})`);
if (flags.snapshot && flags.check) fail("--snapshot and --check exclude each other");
if (flags.ref && !flags.check) fail("--ref goes with --check");
if (flags.snapshot && flags.wasm) fail("--snapshot records the kernel in src/, not --wasm");
for (const dir of [flags.dump, flags.wav]) if (dir) mkdirSync(dir, { recursive: true });

let ok = true;
for (const name of positionals.length ? positionals : Object.keys(ENGINES)) {
  const engine = ENGINES[name];
  guardEngine(name, engine);
  Object.assign(engine, await engine.load());
  engine.Status = (await import(pathToFileURL(join(SRC, "midi/types.ts")).href)).Status;
  const names = engine.scenarios.map((s) => s.name);
  if (new Set(names).size !== names.length) fail(`${name}: two scenarios share a name`);
  if (flags.snapshot) await snapshot(name, engine);
  else if (flags.check) ok = (await check(name, engine)) && ok;
  else await measure(name, engine);
}
process.exitCode = ok ? 0 : 1;
