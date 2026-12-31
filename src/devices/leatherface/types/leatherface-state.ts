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

// Knob values are raw 0..127 (the processor owns the unit mapping);
// selectors store their index/count directly: `clock.div` is an index into
// core/divisions.ts (append-only there), `len` is how many steps a hit holds
// (1..16 — REPEAT's repeat count), STOP's `brake` is how many eighths of its
// block it takes to stop, GATE's `rate` is a divisor (4 = ÷4), STRETCH's
// `ratio` is 1..4 = ×2 / ×4 / ×8 / HOLD and its `grainDiv` an index into the
// shares of a step ÷1 / ÷2 / ÷4 / ÷8 / ÷16 / ÷32, SHUFFLE's `order` is
// 0 = SWAP, 1 = BACK, `clock.bpm` is beats per minute, `clock.sync` and
// `clock.run` are 0|1. TRIG is volatile and deliberately absent — a trigger
// isn't a setting.
interface Field {
  value: number;
}

type Section<K extends string> = Record<K, Field>;

/** The effect set (ROADMAP item 32), CUT blades first. Pattern rows are saved
 * under these names, never under an index, so this order stays free. */
export const BLADES = ["repeat", "reverse", "stop", "stretch", "shuffle", "crush", "gate", "saw"] as const;
export type BladeName = (typeof BLADES)[number];

/** CUT blades move the one read head, so a step holds at most one of them;
 * the others are per-sample and layer. */
const CUT_BLADES: readonly BladeName[] = ["repeat", "reverse", "stop", "stretch", "shuffle"];
export const isCut = (blade: BladeName) => CUT_BLADES.includes(blade);

/** `clock.mode`: who decides which blade holds a step. */
export const MODE_CHANCE = 0;
export const MODE_STEP = 1;

export const PATTERN_COUNT = 8;
export const MAX_STEPS = 64;
export const DEFAULT_STEPS = 16;
export const MIN_BPM = 20;
export const MAX_BPM = 300;

/** One byte per cell: 0 = empty, bits 0–6 = DEPTH, bit 7 = TIE. Empty rows
 * are absent and trailing zeros trimmed, so equal patterns are equal JSON. */
export interface LeatherfacePattern {
  steps: number;
  rows: Partial<Record<BladeName, number[]>>;
}

export interface PeakSource {
  id: string;
  label: string;
}

/** `patterns` always holds all eight. */
export interface LeatherfaceState {
  /** `mode`: 0 = CHANCE, 1 = STEP. `pattern`: the one that plays, 0..7. `peak`: how loud a step must get for the
   * next one to roll, 0 = off (peak.ts). `sync`: 1 = the master transport runs
   * the device, 0 = its own `run` and `bpm` do. */
  clock: Section<"mode" | "div" | "pattern" | "peak" | "sync" | "bpm" | "run">;
  /** Whose peaks count: a capture-bus tap, null = the device's own input. The
   * name is what to show while that tap is gone. */
  peakSource: PeakSource | null;
  blades: {
    repeat: Section<"chance" | "len" | "decay" | "pitch" | "rev">;
    reverse: Section<"chance" | "len">;
    stop: Section<"chance" | "len" | "brake" | "curve">;
    stretch: Section<"chance" | "len" | "ratio" | "grainDiv">;
    shuffle: Section<"chance" | "len" | "order">;
    crush: Section<"chance" | "len" | "bits" | "rate">;
    gate: Section<"chance" | "len" | "rate" | "duty">;
    saw: Section<"chance" | "len" | "freq" | "depth">;
  };
  /** Dry/wet blend, raw 0..127 — audible only while the effect is INSERTED
   * (item 30); on a SEND loop the device stays full wet. */
  blend: Section<"mix">;
  patterns: LeatherfacePattern[];
}

/** Any subset of the state, as presets write it and storage returns it. */
export interface StoredLeatherfaceState {
  clock?: Partial<LeatherfaceState["clock"]>;
  peakSource?: PeakSource | null;
  blades?: { [B in BladeName]?: Partial<LeatherfaceState["blades"][B]> };
  blend?: Partial<LeatherfaceState["blend"]>;
  patterns?: Partial<LeatherfacePattern>[];
}

/** The pre-item-32 shape: one section, one effect. */
interface LegacyLeatherfaceState {
  repeat?: Partial<Section<"chance" | "div" | "reps" | "decay" | "pitch" | "rev">>;
  blend?: Partial<LeatherfaceState["blend"]>;
}

const DEFAULTS: Omit<LeatherfaceState, "patterns"> = {
  clock: {
    mode: { value: MODE_CHANCE },
    div: { value: 5 }, // 1/8
    pattern: { value: 0 },
    peak: { value: 0 },
    sync: { value: 1 },
    bpm: { value: 120 },
    run: { value: 0 },
  },
  peakSource: null,
  blades: {
    repeat: {
      chance: { value: 45 },
      len: { value: 4 },
      decay: { value: 40 },
      pitch: { value: 63.5 }, // centre = no ramp
      rev: { value: 0 },
    },
    // Every other blade starts at CHANCE 0: never rolled, never heard.
    reverse: { chance: { value: 0 }, len: { value: 1 } },
    stop: { chance: { value: 0 }, len: { value: 4 }, brake: { value: 8 }, curve: { value: 64 } },
    stretch: { chance: { value: 0 }, len: { value: 2 }, ratio: { value: 1 }, grainDiv: { value: 2 } },
    shuffle: { chance: { value: 0 }, len: { value: 4 }, order: { value: 0 } },
    crush: { chance: { value: 0 }, len: { value: 1 }, bits: { value: 64 }, rate: { value: 127 } },
    gate: { chance: { value: 0 }, len: { value: 2 }, rate: { value: 4 }, duty: { value: 64 } },
    saw: { chance: { value: 0 }, len: { value: 1 }, freq: { value: 64 }, depth: { value: 127 } },
  },
  blend: { mix: { value: 127 } },
};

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

/** Any number, as the index of a pattern there is. */
export const patternIndex = (index: number) => Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(index)));

/** Any number, as a tempo the device can run at. */
export const tempo = (bpm: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm)));

const flag = ({ value }: Field): Field => ({ value: value === 0 ? 0 : 1 });

/** How the device is driven: not part of a sound, so a factory preset says
 * nothing of it (presets.ts). */
export type Drive = Pick<LeatherfaceState["clock"], "sync" | "bpm" | "run">;

function mergeClock(saved?: Partial<LeatherfaceState["clock"]>, drive?: Drive): LeatherfaceState["clock"] {
  const clock = mergeSection({ ...DEFAULTS.clock, ...drive }, saved);
  return {
    ...clock,
    pattern: { value: patternIndex(clock.pattern.value) },
    sync: flag(clock.sync),
    bpm: { value: tempo(clock.bpm.value) },
    run: flag(clock.run),
  };
}

function mergePeakSource(saved?: Partial<PeakSource> | null): PeakSource | null {
  if (typeof saved?.id !== "string") return null;
  return { id: saved.id, label: typeof saved.label === "string" ? saved.label : saved.id };
}

function mergeRow(saved: unknown): number[] {
  if (!Array.isArray(saved)) return [];
  const cells = saved.slice(0, MAX_STEPS).map((c) => (typeof c === "number" ? c & 0xff : 0));
  while (cells.length && cells[cells.length - 1] === 0) cells.pop();
  return cells;
}

export function mergePattern(saved?: Partial<LeatherfacePattern>): LeatherfacePattern {
  const steps =
    typeof saved?.steps === "number" ? Math.max(1, Math.min(MAX_STEPS, Math.round(saved.steps))) : DEFAULT_STEPS;
  const rows: LeatherfacePattern["rows"] = {};
  for (const blade of BLADES) {
    const cells = mergeRow(saved?.rows?.[blade]);
    if (cells.length) rows[blade] = cells;
  }
  return { steps, rows };
}

/**
 * Sessions, presets and exports saved before item 32 hold one `repeat`
 * section. It splits in two — DIV is the clock's now, REPS is REPEAT's LEN —
 * and reaches the processor as the same numbers.
 */
function translate(saved: StoredLeatherfaceState | LegacyLeatherfaceState): StoredLeatherfaceState {
  if (!("repeat" in saved)) return saved;
  const { div, reps, ...rest } = saved.repeat ?? {};
  return { clock: { div }, blades: { repeat: { ...rest, len: reps } }, blend: saved.blend };
}

/** The one merge point: every state, stored or written in code, passes here.
 * `drive`: what holds where the state says nothing of it, else the defaults. */
export function createLeatherfaceState(
  partial: StoredLeatherfaceState | LegacyLeatherfaceState = {},
  drive?: Drive
): LeatherfaceState {
  const saved = translate(partial);
  const d = DEFAULTS.blades;
  const b = saved.blades;
  return {
    clock: mergeClock(saved.clock, drive),
    peakSource: mergePeakSource(saved.peakSource),
    blades: {
      repeat: mergeSection(d.repeat, b?.repeat),
      reverse: mergeSection(d.reverse, b?.reverse),
      stop: mergeSection(d.stop, b?.stop),
      stretch: mergeSection(d.stretch, b?.stretch),
      shuffle: mergeSection(d.shuffle, b?.shuffle),
      crush: mergeSection(d.crush, b?.crush),
      gate: mergeSection(d.gate, b?.gate),
      saw: mergeSection(d.saw, b?.saw),
    },
    blend: mergeSection(DEFAULTS.blend, saved.blend),
    patterns: Array.from({ length: PATTERN_COUNT }, (_, i) => mergePattern(saved.patterns?.[i])),
  };
}
