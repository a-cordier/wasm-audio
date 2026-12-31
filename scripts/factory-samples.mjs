#!/usr/bin/env node
// Render the factory sample bank: short mono WAVs synthesized right here
// (licensing-free by construction — nothing is sampled from anywhere), in
// the record's spirit: metallic debris, noise beds, tape-mangled chords.
// The files in BAKED are not rendered: they are read as they are, and
// third-party ones carry their own licence and credits next to them.
//
//   node scripts/factory-samples.mjs
//
// Writes public/samples/<name>.wav and regenerates
// src/core/factory-samples.ts (the known-content-hash manifest the
// sample store heals misses from). Deterministic: seeded xorshift for all
// randomness, so a re-run reproduces the same files and hashes.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SR = 44100;

const makeNoise = (seed) => {
  let s = seed | 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s | 0) / 2147483648) * 0.9999;
  };
};

// polyBLEP residual (house band-limiting idiom, rising-saw sign convention).
const polyBlep = (t, dt) => {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
};

/** Normalize to peak, fade both edges, return Float64Array. */
const finish = (buf, peak = 0.89, fadeMs = 5) => {
  let max = 0;
  for (const v of buf) max = Math.max(max, Math.abs(v));
  const g = max > 0 ? peak / max : 0;
  const fade = Math.round((fadeMs / 1000) * SR);
  for (let i = 0; i < buf.length; i++) {
    let w = 1;
    if (i < fade) w = i / fade;
    if (buf.length - 1 - i < fade) w = Math.min(w, (buf.length - 1 - i) / fade);
    buf[i] *= g * w;
  }
  return buf;
};

// --- The bank -------------------------------------------------------------

/** Inharmonic FM hit — metallic debris. */
function rust() {
  const n = Math.round(1.2 * SR);
  const out = new Float64Array(n);
  const rng = makeNoise(101);
  let mp = 0, cp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const index = 8 * Math.exp(-t / 0.09);
    mp += (2 * Math.PI * 180 * 3.37) / SR;
    cp += (2 * Math.PI * 180) / SR + (index * Math.sin(mp)) / SR * 2 * Math.PI * 60;
    const click = t < 0.012 ? rng() * (1 - t / 0.012) * 0.7 : 0;
    out[i] = (Math.sin(cp) + click) * Math.exp(-t / 0.24);
  }
  // Closing one-pole lowpass: bright attack, dull tail.
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const fc = 1200 + 6800 * Math.exp(-t / 0.12);
    const k = 1 - Math.exp((-2 * Math.PI * fc) / SR);
    lp += k * (out[i] - lp);
    out[i] = lp;
  }
  return finish(out);
}

/** Breathing band-swept noise — the granular bed. */
function fog() {
  const n = Math.round(3 * SR);
  const out = new Float64Array(n);
  const rng = makeNoise(202);
  let p1 = 0, p2 = 0, p3 = 0; // pinking one-poles
  let band = 0, low = 0; // state-variable filter
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const w = rng();
    p1 += 0.02 * (w - p1);
    p2 += 0.005 * (w - p2);
    p3 += 0.0012 * (w - p3);
    const pink = (p1 + p2 + p3 + w * 0.05) * 1.4;
    const fc = 650 + 420 * Math.sin(2 * Math.PI * 0.21 * t) + 180 * Math.sin(2 * Math.PI * 0.07 * t + 1.3);
    const f = 2 * Math.sin((Math.PI * fc) / SR);
    const q = 0.35;
    const high = pink - low - q * band;
    band += f * high;
    low += f * band;
    const breathe = 0.65 + 0.35 * Math.sin(2 * Math.PI * 0.16 * t + 4.2);
    out[i] = band * breathe;
  }
  return finish(out);
}

/** Detuned minor chord through tanh and wow — the tape-mangled pad. */
function murk() {
  const n = Math.round(2.5 * SR);
  const out = new Float64Array(n);
  const rng = makeNoise(303);
  const freqs = [110, 130.81, 164.81]; // A2 minor
  const phases = [0.17, 0.52, 0.86];
  const wowPh = [0, 2.1, 4.4];
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    for (let v = 0; v < 3; v++) {
      // Slow sinusoidal wow, ±9 cents, per voice — pre-aged tape.
      const cents = 9 * Math.sin(2 * Math.PI * 0.5 * t + wowPh[v]) + (rng() * 0.6);
      const f = freqs[v] * Math.pow(2, cents / 1200);
      const dt = f / SR;
      phases[v] += dt;
      if (phases[v] >= 1) phases[v] -= 1;
      s += (2 * phases[v] - 1 - polyBlep(phases[v], dt)) / 3;
    }
    s = Math.tanh(1.6 * s);
    const k = 1 - Math.exp((-2 * Math.PI * 2200) / SR);
    lp += k * (s - lp);
    const env = Math.min(1, t / 0.4) * Math.min(1, (n / SR - t) / 0.6);
    out[i] = lp * env;
  }
  return finish(out);
}

/** Sub blip with a pitch drop — the melodic low end. */
function thud() {
  const n = Math.round(0.7 * SR);
  const out = new Float64Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 45 + 75 * Math.exp(-t / 0.055);
    ph += (2 * Math.PI * f) / SR;
    out[i] = Math.tanh(1.8 * Math.sin(ph)) * Math.exp(-t / 0.16);
  }
  return finish(out);
}

/** Sparse resonant crackle — vinyl dust. */
function grit() {
  const n = Math.round(2 * SR);
  const out = new Float64Array(n);
  const rng = makeNoise(404);
  let band = 0, low = 0, lp = 0;
  for (let i = 0; i < n; i++) {
    // ~45 impulses/s, random sign and weight.
    const imp = (rng() + 1) * 0.5 < 45 / SR ? rng() * (0.3 + 0.7 * ((rng() + 1) * 0.5)) : 0;
    const f = 2 * Math.sin((Math.PI * 3400) / SR);
    const high = imp - low - 0.18 * band;
    band += f * high;
    low += f * band;
    // A duller copy underneath so it reads as surface, not just ticks.
    const k = 1 - Math.exp((-2 * Math.PI * 900) / SR);
    lp += k * (imp * 0.8 - lp);
    out[i] = band * 0.8 + lp * 0.6;
  }
  return finish(out);
}

/** Beating FM bell — the glassy top. */
function chime() {
  const n = Math.round(2.2 * SR);
  const out = new Float64Array(n);
  let m1 = 0, c1 = 0, c2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const index = 3 * Math.exp(-t / 0.5);
    m1 += (2 * Math.PI * 523.25 * 2.01) / SR;
    const mod = index * Math.sin(m1);
    c1 += (2 * Math.PI * 523.25) / SR;
    c2 += (2 * Math.PI * 523.25 * 1.004) / SR; // ~7 cents up: slow beat
    out[i] = (Math.sin(c1 + mod) + 0.8 * Math.sin(c2 + mod * 0.9)) * Math.exp(-t / 0.65);
  }
  return finish(out);
}

// --- WAV + manifest -------------------------------------------------------

function toWav(samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  }
  return buf;
}

const BANK = { rust, fog, murk, thud, grit, chime };

// Bank files NOT synthesized here: resampled captures, other bounces and
// third-party packs, committed to public/samples and included in the manifest
// by their byte hashes — the heal path treats them like any factory sample.
// The bytes are read as-is so the hash matches the capture the preset
// references.
const BAKED = [
  { name: "niun-drums", file: "samples/niun-drums.wav" },
  { name: "niun-bass", file: "samples/niun-bass.wav" },
  { name: "niun-wash", file: "samples/niun-wash.wav" },
  // VEXST's Amen Drum kit, CC BY 3.0 (public/samples/amen/CREDITS.md).
  { name: "amen-bass-stab", file: "samples/amen/26878__vexst__bass-stab.wav" },
  { name: "amen-closed-hi-hat-1", file: "samples/amen/26879__vexst__closed-hi-hat-1.wav" },
  { name: "amen-closed-hi-hat-2", file: "samples/amen/26880__vexst__closed-hi-hat-2.wav" },
  { name: "amen-closed-hi-hat-3", file: "samples/amen/26881__vexst__closed-hi-hat-3.wav" },
  { name: "amen-closed-hi-hat-4", file: "samples/amen/26882__vexst__closed-hi-hat-4.wav" },
  { name: "amen-crash-snare", file: "samples/amen/26883__vexst__crash-snare.wav" },
  { name: "amen-crash", file: "samples/amen/26884__vexst__crash.wav" },
  { name: "amen-kick-1", file: "samples/amen/26885__vexst__kick-1.wav" },
  { name: "amen-kick-2", file: "samples/amen/26886__vexst__kick-2.wav" },
  { name: "amen-kick-3", file: "samples/amen/26887__vexst__kick-3.wav" },
  { name: "amen-kick-4", file: "samples/amen/26888__vexst__kick-4.wav" },
  { name: "amen-open-hi-hat", file: "samples/amen/26889__vexst__open-hi-hat.wav" },
  { name: "amen-reverse-cl-hi-hat-2", file: "samples/amen/26890__vexst__reverse-cl-hi-hat-2.wav" },
  { name: "amen-reverse-kick-4", file: "samples/amen/26891__vexst__reverse-kick-4.wav" },
  { name: "amen-reverse-roll-4", file: "samples/amen/26892__vexst__reverse-roll-4.wav" },
  { name: "amen-reverse-snare-3", file: "samples/amen/26893__vexst__reverse-snare-3.wav" },
  { name: "amen-semi-kick-21", file: "samples/amen/26894__vexst__semi-kick-21.wav" },
  { name: "amen-semi-kick-22", file: "samples/amen/26895__vexst__semi-kick-22.wav" },
  { name: "amen-semi-snare-1", file: "samples/amen/26896__vexst__semi-snare-1.wav" },
  { name: "amen-semi-snare-2", file: "samples/amen/26897__vexst__semi-snare-2.wav" },
  { name: "amen-semi-snare-3", file: "samples/amen/26898__vexst__semi-snare-3.wav" },
  { name: "amen-semi-snare-4", file: "samples/amen/26899__vexst__semi-snare-4.wav" },
  { name: "amen-snare-1", file: "samples/amen/26900__vexst__snare-1.wav" },
  { name: "amen-snare-2", file: "samples/amen/26901__vexst__snare-2.wav" },
  { name: "amen-snare-3", file: "samples/amen/26902__vexst__snare-3.wav" },
  { name: "amen-snare-4", file: "samples/amen/26903__vexst__snare-4.wav" },
];

const outDir = join(ROOT, "public", "samples");
mkdirSync(outDir, { recursive: true });
const entries = [];
for (const [name, render] of Object.entries(BANK)) {
  const wav = toWav(render());
  const id = createHash("sha256").update(wav).digest("hex");
  writeFileSync(join(outDir, `${name}.wav`), wav);
  entries.push({ id, name, file: `samples/${name}.wav`, kb: Math.round(wav.length / 1024) });
  console.log(`  ${name}.wav  ${Math.round(wav.length / 1024)} KB  ${id.slice(0, 12)}…`);
}
for (const baked of BAKED) {
  const bytes = readFileSync(join(ROOT, "public", baked.file));
  const id = createHash("sha256").update(bytes).digest("hex");
  entries.push({ id, name: baked.name, file: baked.file, kb: Math.round(bytes.length / 1024) });
  console.log(`  ${baked.file}  ${Math.round(bytes.length / 1024)} KB  ${id.slice(0, 12)}… (baked)`);
}

const manifest = `/*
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

// GENERATED by scripts/factory-samples.mjs — do not edit by hand.
// The factory bank: files shipped in public/samples, addressed by the same
// content hashes the sample store uses. A store miss on one of these ids
// fetches the file from the app's own origin, verifies the hash and heals
// it into IndexedDB — after which it behaves exactly like an upload.

export interface FactorySampleEntry {
  id: string; // SHA-256 of the file bytes
  name: string;
  file: string; // path under the app's BASE_URL
}

export const FACTORY_SAMPLES: FactorySampleEntry[] = [
${entries.map((e) => `  { id: "${e.id}", name: "${e.name}", file: "${e.file}" },`).join("\n")}
];

/** name → id, for factory presets that reference the bank. */
export const FACTORY_SAMPLE_ID: Record<string, string> = {
${entries.map((e) => `  "${e.name}": "${e.id}",`).join("\n")}
};
`;
writeFileSync(join(ROOT, "src", "core", "factory-samples.ts"), manifest);
console.log(`\nbank: ${entries.reduce((a, e) => a + e.kb, 0)} KB in ${entries.length} files`);
console.log("wrote src/core/factory-samples.ts");
