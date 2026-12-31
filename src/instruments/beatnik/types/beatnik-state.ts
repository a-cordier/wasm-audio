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

import { DRUM_VOICES, DrumVoice } from "./beatnik-notes";
import { isKitSound } from "../kit-sounds";

// Each control's value is wrapped in `{ value }` so a section is a uniform
// Record the merge helper can walk. State is sectioned by panel zone (= voice).
export interface Field {
  value: number;
}

/** A sample by reference: the bytes live in core/sample-store, under this id. */
export interface SampleRef {
  id: string;
  name: string;
}

export interface BeatnikSamples {
  /** Every file loaded on this device, in load order. */
  pool: SampleRef[];
  /** An absent voice plays its synth. */
  voices: Partial<Record<DrumVoice, SampleRef>>;
}

// A voice's own knob values while it plays a sample, apart from its synth
// patch: a fresh sample plays as recorded, and the patch is there on return.
type SampleFields = { smpTune: Field; smpDecay: Field; smpLevel: Field };

export interface BeatnikState {
  kick: { tune: Field; punch: Field; decay: Field; level: Field; drive: Field; note: Field; route: Field } & SampleFields;
  snare: { tune: Field; snap: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  clap: { tone: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  hats: {
    tone: Field; // the CH tone — born as the shared bank tone, key kept for old sessions
    chDecay: Field;
    chLevel: Field;
    ohDecay: Field;
    ohLevel: Field;
    chNote: Field;
    ohNote: Field;
    ohTone: Field;
    chRoute: Field;
    ohRoute: Field;
    chSmpTune: Field;
    chSmpDecay: Field;
    chSmpLevel: Field;
    ohSmpTune: Field;
    ohSmpDecay: Field;
    ohSmpLevel: Field;
  };
  tom: { tune: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  rim: { tune: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  ride: { tone: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  crash: { tone: Field; decay: Field; level: Field; note: Field; route: Field } & SampleFields;
  out: { accent: Field };
  samples: BeatnikSamples;
}

// Recorded pitch, whole length, the level the synth voices start at.
const SAMPLE_DEFAULTS: SampleFields = { smpTune: { value: 64 }, smpDecay: { value: 127 }, smpLevel: { value: 100 } };

const DEFAULTS: BeatnikState = {
  // Note defaults are the GM drum map (tom answers its base ±2 → 43/45/47).
  kick: { tune: { value: 40 }, punch: { value: 70 }, decay: { value: 65 }, level: { value: 100 }, drive: { value: 0 }, note: { value: 36 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  snare: { tune: { value: 50 }, snap: { value: 70 }, decay: { value: 55 }, level: { value: 100 }, note: { value: 38 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  clap: { tone: { value: 60 }, decay: { value: 50 }, level: { value: 100 }, note: { value: 39 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  hats: {
    tone: { value: 64 },
    chDecay: { value: 40 },
    chLevel: { value: 90 },
    ohDecay: { value: 60 },
    ohLevel: { value: 90 },
    chNote: { value: 42 },
    ohNote: { value: 46 },
    ohTone: { value: 64 },
    chRoute: { value: 0 },
    ohRoute: { value: 0 },
    chSmpTune: { value: 64 },
    chSmpDecay: { value: 127 },
    chSmpLevel: { value: 100 },
    ohSmpTune: { value: 64 },
    ohSmpDecay: { value: 127 },
    ohSmpLevel: { value: 100 },
  },
  tom: { tune: { value: 60 }, decay: { value: 60 }, level: { value: 95 }, note: { value: 45 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  rim: { tune: { value: 50 }, decay: { value: 40 }, level: { value: 95 }, note: { value: 37 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  ride: { tone: { value: 64 }, decay: { value: 55 }, level: { value: 85 }, note: { value: 51 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  crash: { tone: { value: 64 }, decay: { value: 60 }, level: { value: 90 }, note: { value: 49 }, route: { value: 0 }, ...SAMPLE_DEFAULTS },
  out: { accent: { value: 100 } },
  samples: { pool: [], voices: {} },
};

/**
 * Merge a saved/partial section over the defaults, field by field. This is what
 * keeps old presets loading when new params are appended: a field the preset
 * never knew about simply falls back to its default.
 */
function mergeSection<T extends Record<string, Field>>(
  defaults: T,
  partial?: Partial<Record<keyof T, Field>>
): T {
  const out = {} as T;
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const saved = partial?.[key];
    out[key] = {
      value: typeof saved?.value === "number" ? saved.value : defaults[key].value,
    } as T[keyof T];
  }
  return out;
}

const MAX_POOL = 32;

/**
 * The samples section as it may be stored: voices in voice order (snapshots
 * are compared as JSON), every voice's file in the pool, and the pool within
 * its cap — the oldest files no voice plays go first. Always a fresh object.
 */
export function settleSamples({ pool, voices }: BeatnikSamples): BeatnikSamples {
  const outPool = pool.map((ref) => ({ ...ref }));
  const outVoices: BeatnikSamples["voices"] = {};
  const playing = new Set<string>();
  for (const voice of DRUM_VOICES) {
    const ref = voices[voice];
    if (!ref) continue;
    outVoices[voice] = { ...ref };
    playing.add(ref.id);
    if (!isKitSound(ref.id) && !outPool.some((p) => p.id === ref.id)) outPool.push({ ...ref });
  }
  while (outPool.length > MAX_POOL) outPool.splice(outPool.findIndex((p) => !playing.has(p.id)), 1);
  return { pool: outPool, voices: outVoices };
}

function sanitizeRef(raw: unknown): SampleRef | null {
  const { id, name } = (raw ?? {}) as Partial<SampleRef>;
  return typeof id === "string" && id && typeof name === "string" ? { id, name } : null;
}

function sanitizeSamples(raw?: Partial<BeatnikSamples>): BeatnikSamples {
  const pool = new Map<string, SampleRef>();
  for (const entry of Array.isArray(raw?.pool) ? raw.pool : []) {
    const ref = sanitizeRef(entry);
    if (ref && !pool.has(ref.id)) pool.set(ref.id, ref);
  }
  const voices: BeatnikSamples["voices"] = {};
  for (const voice of DRUM_VOICES) {
    const ref = sanitizeRef(raw?.voices?.[voice]);
    if (ref) voices[voice] = ref;
  }
  return settleSamples({ pool: [...pool.values()], voices });
}

/** A voice's sample knobs; the hats share a section, so theirs are prefixed. */
export function sampleFields(s: Omit<BeatnikState, "out" | "samples">, voice: DrumVoice) {
  if (voice === "ch") return { tune: s.hats.chSmpTune, decay: s.hats.chSmpDecay, level: s.hats.chSmpLevel };
  if (voice === "oh") return { tune: s.hats.ohSmpTune, decay: s.hats.ohSmpDecay, level: s.hats.ohSmpLevel };
  return { tune: s[voice].smpTune, decay: s[voice].smpDecay, level: s[voice].smpLevel };
}

/** Deep-partial input: sections AND fields may be missing (old presets are). */
export type BeatnikStatePartial = { [K in keyof BeatnikState]?: Partial<BeatnikState[K]> };

export function createBeatnikState(partial: BeatnikStatePartial = {}): BeatnikState {
  return {
    kick: mergeSection(DEFAULTS.kick, partial.kick),
    snare: mergeSection(DEFAULTS.snare, partial.snare),
    clap: mergeSection(DEFAULTS.clap, partial.clap),
    hats: mergeSection(DEFAULTS.hats, partial.hats),
    tom: mergeSection(DEFAULTS.tom, partial.tom),
    rim: mergeSection(DEFAULTS.rim, partial.rim),
    ride: mergeSection(DEFAULTS.ride, partial.ride),
    crash: mergeSection(DEFAULTS.crash, partial.crash),
    out: mergeSection(DEFAULTS.out, partial.out),
    samples: sanitizeSamples(partial.samples),
  };
}
