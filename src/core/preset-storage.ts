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
 * App-level presets: named whole-workspace snapshots. The autosaved session
 * (rack-storage) stays the working copy; a preset is an explicit snapshot of
 * it carrying EVERY device's state (self-persisting sequencers included) —
 * minus the workspace chrome (`ui`), which belongs to the user, not the song.
 *
 * INIT is virtual: never stored, always first, opens an empty rack. Nothing
 * in this module can write it. Factory presets ship with the app the same
 * way — read-only, never stored, listed right after INIT.
 */

import { RackSession, RACK_VERSION, sanitizeRackSession, sanitizeControlBindings } from "./rack-storage";
import type { ControlBinding } from "../control/types";
import { SIDE_DOOR_SESSION } from "./factory-presets/side-door";
import { COLD_FRONT_SESSION } from "./factory-presets/cold-front";
import { NIUN_SESSION } from "./factory-presets/niun";
import { BOTH_WAYS_SESSION } from "./factory-presets/both-ways";
import { AMEN_SESSION } from "./factory-presets/amen";

export const INIT_PRESET_ID = "init";
export const INIT_PRESET_NAME = "INIT";
export const PRESET_NAME_MAX = 16;

export interface AppPreset {
  id: string;
  name: string;
  session: RackSession;
}

const FACTORY_SOURCES: Array<{ id: string; name: string; session: unknown }> = [
  { id: "factory-side-door", name: "SIDE DOOR", session: SIDE_DOOR_SESSION },
  { id: "factory-cold-front", name: "COLD FRONT", session: COLD_FRONT_SESSION },
  { id: "factory-niun", name: "NIUN", session: NIUN_SESSION },
  { id: "factory-both-ways", name: "BOTH WAYS", session: BOTH_WAYS_SESSION },
  { id: "factory-amen", name: "AMEN", session: AMEN_SESSION },
];

let factoryCache: AppPreset[] | null = null;

/** The presets that ship with the app, in stepping order. Read-only. */
export function factoryPresets(): AppPreset[] {
  if (!factoryCache) {
    factoryCache = [];
    for (const src of FACTORY_SOURCES) {
      const session = sanitizeRackSession(src.session);
      if (session) factoryCache.push({ id: src.id, name: src.name, session: toPresetSession(session) });
    }
  }
  return factoryCache;
}

/** INIT and the factory presets: openable, never written, renamed or deleted. */
export function isReadOnlyPreset(id: string): boolean {
  return id === INIT_PRESET_ID || FACTORY_SOURCES.some((p) => p.id === id);
}

const STORAGE_KEY = "rack.presets.v1";
const PRESETS_VERSION = 1;

/** The INIT workspace: an empty rack at the default tempo and bus levels. */
export function initSession(): RackSession {
  return {
    version: RACK_VERSION,
    slotCounter: 0,
    slots: [],
    transport: { bpm: 120 },
    mixer: { master: 0.8, click: 0.8 },
  };
}

export function sanitizePresetName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().toUpperCase() : "";
  return name.slice(0, PRESET_NAME_MAX);
}

/** Strip the working-copy-only fields off a session. */
export function toPresetSession(session: RackSession): RackSession {
  const { ui: _ui, preset: _preset, ...rest } = session;
  return rest;
}

export function loadPresets(): AppPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { version?: unknown; presets?: unknown };
    if (parsed?.version !== PRESETS_VERSION || !Array.isArray(parsed.presets)) return [];
    return sanitizePresetList(parsed.presets);
  } catch {
    return [];
  }
}

/** Sanitize-on-read for a stored or imported preset list: read-only ids and
 * duplicates drop, sessions go through the rack sanitizer. */
function sanitizePresetList(raw: unknown[]): AppPreset[] {
  const seen = new Set<string>([INIT_PRESET_ID, ...FACTORY_SOURCES.map((p) => p.id)]);
  const out: AppPreset[] = [];
  for (const p of raw as Array<Partial<AppPreset>>) {
    if (!p || typeof p.id !== "string" || seen.has(p.id)) continue;
    const session = sanitizeRackSession(p.session);
    if (!session) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      name: sanitizePresetName(p.name) || "PRESET",
      session: toPresetSession(session),
    });
  }
  return out;
}

// --- Export / import: the file that moves presets between browsers ---

export const BUNDLE_FORMAT = "wasm-audio.presets";

/** Per-sample embed ceiling: a sample past this travels as a reference only
 * (it lands "MISSING" on the other side and a later import can heal it). */
export const EXPORT_SAMPLE_MAX_BYTES = 8 * 1024 * 1024;

/** The live workspace at export time — unsaved edits included. */
export interface BundleCurrent {
  presetId: string;
  name: string;
  dirty: boolean;
  session: RackSession;
}

/** Sample bytes embedded in a bundle, keyed by content hash (base64 data).
 * An ADDITIVE field: v1 importers ignore it, so format/version stay put. */
export type BundleSamples = Record<string, { name: string; type: string; data: string }>;

export function buildPresetBundle(
  presets: AppPreset[],
  current: BundleCurrent,
  samples?: BundleSamples,
  midiBindings?: ControlBinding[]
): string {
  return JSON.stringify(
    {
      format: BUNDLE_FORMAT,
      version: PRESETS_VERSION,
      exportedAt: new Date().toISOString(),
      presets: presets.filter((p) => !isReadOnlyPreset(p.id)),
      current,
      ...(samples && Object.keys(samples).length > 0 ? { samples } : {}),
      // The controller's wiring follows the file, not any preset — an
      // ADDITIVE field like samples: v1 importers ignore it.
      ...(midiBindings && midiBindings.length > 0 ? { midiBindings } : {}),
    },
    null,
    2
  );
}

function sanitizeBundleSamples(raw: unknown): BundleSamples {
  const out: BundleSamples = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[0-9a-f]{64}$/.test(id)) continue; // ids are SHA-256 hex
    const e = entry as { name?: unknown; type?: unknown; data?: unknown };
    if (typeof e?.data !== "string" || e.data.length === 0) continue;
    out[id] = {
      name: typeof e.name === "string" ? e.name : "sample",
      type: typeof e.type === "string" ? e.type : "",
      data: e.data,
    };
  }
  return out;
}

/** Null for anything that isn't a preset export. */
export function parsePresetBundle(
  text: string
): {
  presets: AppPreset[];
  current: BundleCurrent | null;
  samples: BundleSamples;
  midiBindings: ControlBinding[];
} | null {
  try {
    const parsed = JSON.parse(text) as {
      format?: unknown;
      version?: unknown;
      presets?: unknown;
      current?: Partial<BundleCurrent>;
      samples?: unknown;
      midiBindings?: unknown;
    };
    if (parsed?.format !== BUNDLE_FORMAT || parsed.version !== PRESETS_VERSION) return null;
    const presets = Array.isArray(parsed.presets) ? sanitizePresetList(parsed.presets) : [];
    const session = sanitizeRackSession(parsed.current?.session);
    const current = session
      ? {
          presetId: typeof parsed.current?.presetId === "string" ? parsed.current.presetId : INIT_PRESET_ID,
          name: sanitizePresetName(parsed.current?.name) || "PRESET",
          dirty: parsed.current?.dirty === true,
          session: toPresetSession(session),
        }
      : null;
    return {
      presets,
      current,
      samples: sanitizeBundleSamples(parsed.samples),
      midiBindings: sanitizeControlBindings(parsed.midiBindings),
    };
  } catch {
    return null;
  }
}

/** Best-effort write; false means storage refused it (quota / disabled). */
export function savePresets(presets: AppPreset[]): boolean {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: PRESETS_VERSION,
        // Belt and braces: INIT and the factory presets are never persisted,
        // whatever the caller holds.
        presets: presets.filter((p) => !isReadOnlyPreset(p.id)),
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function newPresetId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** "PRESET n" with the lowest n not already taken. */
export function defaultPresetName(presets: AppPreset[]): string {
  const names = new Set(presets.map((p) => p.name));
  let n = presets.length + 1;
  while (names.has(`PRESET ${n}`)) n++;
  return `PRESET ${n}`;
}
