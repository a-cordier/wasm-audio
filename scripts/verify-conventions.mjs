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
 * Convention smoke test (no deps). Guards the one bug tsc is blind to: a synth's
 * PARAM_COUNT lives in an untyped worklet JS const (and, for C++ synths, an
 * engine.h enum) that must match the TS param enum — a mismatch silently
 * misaligns every parameter. Run: `npm run check:conventions`.
 */

import { createHash } from "crypto";
import { readdirSync, readFileSync, statSync, existsSync } from "fs";
import { join } from "path";

const ROOT = process.cwd();
// Both device trees: synths under src/instruments, non-instrument devices
// (effects, inputs) under src/devices — same registration conventions.
const DEVICE_ROOTS = [join(ROOT, "src/instruments"), join(ROOT, "src/devices")].filter(existsSync);
const INSTRUMENTS = join(ROOT, "src/instruments");

const failures = [];
const notes = [];

/** First `PARAM_COUNT = N` / `PARAM_COUNT: N` in a file, or null. */
function paramCount(file) {
  const m = readFileSync(file, "utf-8").match(/PARAM_COUNT\s*[:=]\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

for (const root of DEVICE_ROOTS)
for (const inst of readdirSync(root)) {
  const dir = join(root, inst);
  if (!statSync(dir).isDirectory()) continue;

  const sources = {}; // label -> count
  for (const file of walk(dir)) {
    let label = null;
    if (file.endsWith("-params.ts")) label = "params.ts";
    // polyticks keeps its TS ParamId + PARAM_COUNT in synth-node.ts; a
    // node file with no numeric PARAM_COUNT (monolog, template) just
    // yields no match and drops out below.
    else if (file.endsWith("-node.ts")) label = "node.ts";
    else if (file.endsWith("-engine.h")) label = "engine.h";
    else if (file.endsWith("-processor.js")) label = "processor.js";
    if (!label) continue;
    const n = paramCount(file);
    if (n !== null) sources[label] = n;
  }

  const found = Object.entries(sources);
  if (found.length < 2) {
    notes.push(`  ${inst}: no PARAM_COUNT trio to check (${found.length} source${found.length === 1 ? "" : "s"})`);
    continue;
  }

  const counts = new Set(found.map(([, n]) => n));
  const detail = found.map(([l, n]) => `${l}=${n}`).join(", ");
  if (counts.size === 1) {
    notes.push(`  ${inst}: PARAM_COUNT aligned (${detail})`);
  } else {
    failures.push(`${inst}: PARAM_COUNT MISMATCH — ${detail}`);
  }
}

// Every workletModules entry must be a key in vite.config.ts's workletFiles
// map — that map is how worklet files are served in dev and copied on build;
// miss it and addModule() 404s at runtime (CLAUDE.md invariant, tsc-blind).
const viteConfig = readFileSync(join(ROOT, "vite.config.ts"), "utf-8");
const mapBody = viteConfig.match(/workletFiles[^=]*=\s*{([^}]*)}/s)?.[1] ?? "";
const servedFiles = new Set([...mapBody.matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]));
if (servedFiles.size === 0) {
  failures.push("vite.config.ts: could not parse the workletFiles map");
}
for (const root of DEVICE_ROOTS)
for (const inst of readdirSync(root)) {
  const registerTs = join(root, inst, "register.ts");
  if (!existsSync(registerTs)) continue;
  const body = readFileSync(registerTs, "utf-8").match(/workletModules\s*:\s*\[([^\]]*)\]/)?.[1] ?? "";
  for (const [, mod] of body.matchAll(/"([^"]+)"/g)) {
    if (!servedFiles.has(mod)) {
      failures.push(`${inst}: workletModules entry "${mod}" missing from vite.config.ts workletFiles — addModule() will 404`);
    } else {
      notes.push(`  ${inst}: worklet module "${mod}" served`);
    }
  }
}

// The template instrument must stay registered (dev-gated) so it keeps
// compiling and rendering as the living reference.
const rootEl = join(ROOT, "src/components/daw-element.ts");
const registerTs = join(INSTRUMENTS, "template/register.ts");
if (!existsSync(registerTs) || !/id:\s*"template"/.test(readFileSync(registerTs, "utf-8"))) {
  failures.push(`template: register.ts missing or does not register id "template"`);
} else if (!/instruments\/template\/register/.test(readFileSync(rootEl, "utf-8"))) {
  failures.push(`template: not imported in daw-element.ts (dev registration lost)`);
} else {
  notes.push(`  template: registered (dev-gated in daw-element.ts)`);
}

// The half-band FIR is written out by hand in three files (a worklet cannot
// include a header): same number of taps, same numbers, same order.
{
  const COPIES = [
    ["src/dsp/oversampling.h", /\btaps\[PAIRS\]\s*=\s*\{([^}]*)\}/],
    ["src/instruments/beatnik/beatnik-processor.js", /\bHALF_BAND_TAPS\s*=\s*\[([^\]]*)\]/],
    ["src/devices/tape/tape-processor.js", /\bHALF_BAND_TAPS\s*=\s*\[([^\]]*)\]/],
  ].map(([file, pattern]) => {
    const source = readFileSync(join(ROOT, file), "utf-8");
    const list = source.match(pattern)?.[1].replace(/\/\/.*$/gm, "") ?? "";
    return { file, source, taps: list.split(",").map((t) => t.trim().replace(/f$/, "")).filter(Boolean).map(Number) };
  });
  const [header, ...mirrors] = COPIES;
  const before = failures.length;
  const length = Number(header.source.match(/\bLENGTH\s*=\s*(\d+)/)?.[1]);
  if (!header.taps.length || header.taps.some(Number.isNaN)) {
    failures.push(`half-band: no taps read from ${header.file}`);
  } else if (header.taps.length !== (length + 1) / 4) {
    failures.push(`half-band: ${header.file} lists ${header.taps.length} taps, LENGTH ${length} needs ${(length + 1) / 4}`);
  }
  for (const { file, taps } of mirrors) {
    if (taps.length !== header.taps.length) {
      failures.push(`half-band: ${file} has ${taps.length} taps, ${header.file} has ${header.taps.length}`);
      continue;
    }
    taps.forEach((tap, i) => {
      if (tap !== header.taps[i]) failures.push(`half-band: ${file} tap ${i} is ${tap}, ${header.file} has ${header.taps[i]}`);
    });
  }
  if (failures.length === before) notes.push(`  half-band: ${header.taps.length} taps, the same in ${COPIES.length} files`);
}

// ---------------------------------------------------------------------------
// The skin rules (UI-ROADMAP U1). A skin is one file: color literals live
// only in src/theme/, and every theme sheet defines the same token names, so
// a second skin can never silently fall through to the first one's values.

// 1. No color literals outside src/theme/ (hex, rgb()/rgba(), hsl()/hsla()).
//    Canvas code reads tokens through src/theme/read-token.ts.
const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\([\d\s.,%]+\)|hsla?\([^)]*\)/;
const SRC = join(ROOT, "src");
let colorClean = 0;
for (const file of walk(SRC)) {
  if (!file.endsWith(".ts") || file.includes(join("src", "theme"))) continue;
  const lines = readFileSync(file, "utf-8").split("\n");
  lines.forEach((line, i) => {
    const m = line.match(COLOR_LITERAL);
    if (m) {
      failures.push(`color literal outside src/theme/: ${file.slice(ROOT.length + 1)}:${i + 1} — "${m[0]}" (use a theme token)`);
    }
  });
  colorClean++;
}
notes.push(`  skins: ${colorClean} source files hold no color literals (theme owns every color)`);

// 2. Theme parity: every sheet in tokens.css.ts defines the same token names.
const tokensSrc = readFileSync(join(SRC, "theme/tokens.css.ts"), "utf-8");
const sheetNames = [...tokensSrc.matchAll(/const (\w+Colors) = `/g)].map((m) => m[1]);
const tokenSets = new Map();
for (const name of sheetNames) {
  const body = tokensSrc.match(new RegExp(`const ${name} = \``))
    ? tokensSrc.slice(tokensSrc.indexOf(`const ${name} = \``), tokensSrc.indexOf("`;", tokensSrc.indexOf(`const ${name} = \``)))
    : "";
  tokenSets.set(name, new Set([...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1])));
}
const [refName, refSet] = [...tokenSets.entries()][0] ?? [null, new Set()];
for (const [name, set] of tokenSets) {
  if (name === refName) continue;
  for (const t of refSet) if (!set.has(t)) failures.push(`theme parity: ${name} is missing ${t} (defined in ${refName})`);
  for (const t of set) if (!refSet.has(t)) failures.push(`theme parity: ${refName} is missing ${t} (defined in ${name})`);
}
if (tokenSets.size >= 2) notes.push(`  skins: ${tokenSets.size} theme sheets define the same ${refSet.size} color tokens (parity)`);

// 2b. Theme sheets are COLOR-ONLY (owner's rule, 2026-12-28): geometry —
//     px/em/rem/%/time units, bare numbers, font stacks, border shorthands —
//     lives in the shared structuralTokens block, identical for every theme,
//     so layout can never drift per skin again (the dark -5px / light 2px
//     --knob-label-gap bug: labels moved and devices resized on a theme
//     switch). One judged exception: *-brightness tokens (U9) — unitless
//     factors feeding filter: brightness(), a per-skin call like a color.
const SKIN_COLOR_VALUE =
  /^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([^)]*\)|color-mix\(.+\)|var\(--[a-z0-9-]+\)|transparent|currentColor)$/;
let skinValuesChecked = 0;
for (const name of sheetNames) {
  const start = tokensSrc.indexOf(`const ${name} = \``);
  const body = tokensSrc.slice(start, tokensSrc.indexOf("`;", start));
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const [, token, rawValue] = m;
    const value = rawValue.replace(/\s+/g, " ").trim();
    skinValuesChecked++;
    if (/-brightness$/.test(token)) {
      if (!/^\d+(\.\d+)?$/.test(value)) {
        failures.push(`theme sheet: ${name} ${token}: ${value} — brightness tokens hold a bare factor, nothing else`);
      }
      continue;
    }
    if (!SKIN_COLOR_VALUE.test(value)) {
      failures.push(
        `theme sheet geometry: ${name} declares ${token}: ${value} — sheets hold colors only; sizes, gaps, radii, borders and fonts go in structuralTokens (shared by every theme)`,
      );
    }
  }
}
notes.push(`  skins: ${skinValuesChecked} sheet values are color-only (geometry lives in structuralTokens)`);

// 3. Every var(--x) read WITHOUT a fallback resolves somewhere: a theme sheet,
//    the structural block, or a component-level definition (catches the next
//    dead var like the old --light-color).
// 3b. …and a fallback-less read is only safe on a THEME token (tokens.css.ts
//    puts those on :root, in every sheet). A property defined inside a
//    component exists only where its selector matches, and a var() that
//    resolves to nothing voids the WHOLE declaration at computed time — no
//    error, the fill or border just vanishes (rudiment's CHNC/RTCH: their
//    lit state read --level-mix, which only the level buttons defined).
//    So component-local properties are always read with a fallback.
const themeTokens = new Set([...tokensSrc.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const definedTokens = new Set(themeTokens);
for (const file of walk(SRC)) {
  if (!file.endsWith(".ts") || file.includes(join("src", "theme"))) continue;
  const src = readFileSync(file, "utf-8");
  // CSS declarations (`--x: …;`) and styleMap/setProperty keys (`"--x": …`).
  for (const m of src.matchAll(/(--[a-z0-9-]+)\s*:/g)) definedTokens.add(m[1]);
  for (const m of src.matchAll(/["'](--[a-z0-9-]+)["']/g)) definedTokens.add(m[1]);
}
for (const file of walk(SRC)) {
  if (!file.endsWith(".ts") || file.includes(join("src", "theme"))) continue;
  const src = readFileSync(file, "utf-8");
  for (const m of src.matchAll(/var\((--[a-z0-9-]+)\s*\)/g)) {
    if (!definedTokens.has(m[1])) {
      failures.push(`undefined token: ${file.slice(ROOT.length + 1)} reads var(${m[1]}) with no fallback and no definition anywhere`);
    } else if (!themeTokens.has(m[1])) {
      failures.push(
        `local var without fallback: ${file.slice(ROOT.length + 1)} reads var(${m[1]}) — it is defined in components only, so give the read a fallback (a selector that misses the definition would void the whole declaration)`,
      );
    }
  }
}

// 4. Container-query breakpoints are em, never px: the density axis scales
//    panels through the font cascade, and a px breakpoint goes stale under
//    it — at SIZE 80 the panel shrinks past the fixed px and its layout
//    collapses (the stacked-knobs bug). em resolves against the container's
//    own (density-scaled) font-size, so the breakpoint rides along.
for (const file of walk(SRC)) {
  if (!file.endsWith(".ts")) continue;
  const src = readFileSync(file, "utf-8");
  for (const m of src.matchAll(/@container[^{]*?\b(\d+(?:\.\d+)?px)/g)) {
    failures.push(`px container breakpoint: ${file.slice(ROOT.length + 1)} uses ${m[1]} in a @container condition — use em so it rides --density`);
  }
}

// ---------------------------------------------------------------------------
// Shipped samples. A sample is addressed by the hash of its bytes, so a file
// that is missing or was touched after the manifest was written only shows at
// runtime, as a voice that falls back to its synth.

// 1. Every manifest entry has its file in public/, byte for byte.
const manifestSrc = readFileSync(join(SRC, "core/factory-samples.ts"), "utf-8");
const samples = [...manifestSrc.matchAll(/{ id: "([0-9a-f]{64})", name: "([^"]+)", file: "([^"]+)" }/g)].map(
  ([, id, name, file]) => ({ id, name, file }),
);
if (samples.length === 0) failures.push("factory-samples.ts: could not parse FACTORY_SAMPLES");
for (const { id, name, file } of samples) {
  const path = join(ROOT, "public", file);
  if (!existsSync(path)) {
    failures.push(`factory sample "${name}": public/${file} is missing`);
  } else if (createHash("sha256").update(readFileSync(path)).digest("hex") !== id) {
    failures.push(`factory sample "${name}": public/${file} does not match its id — run scripts/factory-samples.mjs`);
  }
}
notes.push(`  samples: ${samples.length} factory files checked against their hashes`);

// 2. BEATNIK's kit sounds: each one is in the manifest, its name fits the
//    narrowest SOURCE LCD and is its own, and every voice has a family.
const KIT_NAME_MAX = 7;
const sampleNames = new Set(samples.map((s) => s.name));
const beatnikFile = (file) => readFileSync(join(INSTRUMENTS, "beatnik", file), "utf-8");
const soundsBody = beatnikFile("kit-sounds.ts").match(/const SOUNDS = {(.*?)\n} as const/s)?.[1] ?? "";
const kitSounds = [...soundsBody.matchAll(/^\s*"([^"]+)": \["([^"]*)", "([^"]+)"\],$/gm)].map(
  ([, sample, name, family]) => ({ sample, name, family }),
);
if (kitSounds.length === 0) failures.push("beatnik: could not parse SOUNDS in kit-sounds.ts");
if (kitSounds.length !== (soundsBody.match(/\[/g) ?? []).length) {
  failures.push("beatnik: a SOUNDS entry in kit-sounds.ts is not on one line — the kit check would skip it");
}
const kitNames = new Set();
for (const { sample, name } of kitSounds) {
  if (!sampleNames.has(sample)) failures.push(`beatnik: kit sound "${sample}" is not in factory-samples.ts`);
  if (name.length === 0 || name.length > KIT_NAME_MAX) {
    failures.push(`beatnik: kit sound name "${name}" must be 1 to ${KIT_NAME_MAX} characters (the SOURCE LCD)`);
  }
  if (kitNames.has(name)) failures.push(`beatnik: two kit sounds are named "${name}"`);
  kitNames.add(name);
}
const voicesBody = beatnikFile("types/beatnik-notes.ts").match(/DRUM_VOICES[^=]*=\s*\[([^\]]*)\]/)?.[1] ?? "";
const drumVoices = [...voicesBody.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
if (drumVoices.length === 0) failures.push("beatnik: could not parse DRUM_VOICES in beatnik-notes.ts");
for (const voice of drumVoices) {
  if (!kitSounds.some((k) => k.family === voice)) failures.push(`beatnik: no kit sound in the "${voice}" family`);
}
notes.push(`  beatnik: ${kitSounds.length} kit sounds in the manifest, ${drumVoices.length} voice families covered`);

// 3. The kits and the factory presets only reference shipped samples.
const kitRefs = [...beatnikFile("presets.ts").matchAll(/kitRef\("([^"]+)"\)/g)].map((m) => m[1]);
if (kitRefs.length === 0) failures.push("beatnik: could not find the AMEN kit's samples in presets.ts");
for (const sample of kitRefs) {
  if (!sampleNames.has(sample)) failures.push(`beatnik: presets.ts plays "${sample}", which is not in factory-samples.ts`);
}
const sampleIds = new Set(samples.map((s) => s.id));
let presetRefs = 0;
for (const file of walk(join(SRC, "core/factory-presets"))) {
  for (const [, id] of readFileSync(file, "utf-8").matchAll(/"id": "([0-9a-f]{64})"/g)) {
    if (!sampleIds.has(id)) failures.push(`${file.slice(ROOT.length + 1)}: sample ${id.slice(0, 12)}… is not in factory-samples.ts`);
    presetRefs++;
  }
}
notes.push(`  samples: ${kitRefs.length} kit and ${presetRefs} factory preset references resolve`);

console.log("PARAM_COUNT alignment + template registration:");
for (const n of notes) console.log(n);

if (failures.length) {
  console.error("\n✗ convention check failed:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("\n✓ all conventions hold");
