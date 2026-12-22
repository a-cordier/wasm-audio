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
 * Full-session persistence for the rack: which devices are mounted, in which
 * slots, with which MIDI/mixer wiring, plus a state snapshot per device so a
 * reload restores the whole setup. Follows the sequels storage idiom:
 * versioned key, sanitize on read, best-effort try/catch writes.
 *
 * Self-persisting (SlotAware) devices are excluded from the WORKING copy's
 * state snapshot — their own slot-scoped key is the live truth. Presets
 * (core/preset-storage.ts) carry every device's state, those included.
 */

import { ChannelStripState, sanitizeStripState, sanitizeBusGain } from "../mixer/types";
import { sanitizeThemeId, sanitizeDensity } from "../theme/theme-controller";

export interface RackSlotEntry {
  id: string;
  pluginId: string;
  name: string;
  midiChannel: number | "omni";
  outputChannel: number;
  inputDevice: string;
  /** Mixer strip settings for the slot's channel; absent for sequencers.
   * (Replaces the retired fixed `mixerChannel` index — strip order follows
   * slot order now that channels are dynamic.) */
  mixer?: ChannelStripState;
  /** Strip settings for the slot's separate-out channels, keyed by voice id
   * (devices with `HasAuxOutputs` — the routed set itself lives in `state`). */
  auxMixer?: Record<string, ChannelStripState>;
  collapsed: boolean;
  sync: boolean;
  /** Hardware MIDI out route (midi-source slots): a named output port (null
   * = OFF) and the channel rewritten onto it. Routing, not chrome — travels
   * with presets; an absent port ghosts until hot-plug (the item-26 idiom). */
  hwPort?: string | null;
  hwChannel?: number;
  /** Which mixer this device feeds (item 29): a mixer slot id, null = OUT
   * (straight to the output stage), absent = the default mixer. Routing —
   * travels with presets, like hwPort; a vanished mixer id re-resolves. */
  feeds?: string | null;
  /** Rack row index (rows are the arrangement unit — devices sit side by side). */
  row: number;
  /** Device state snapshot from plugin.getState(); absent for self-persisting devices. */
  state?: unknown;
}

export interface RackSession {
  version: number;
  slotCounter: number;
  slots: RackSlotEntry[];
  /** Master transport settings. `clockOut`: broadcast MIDI clock to
   * connected gear — routing like the slots' hwPort, so it travels. */
  transport?: { bpm: number; clockOut?: boolean };
  /** Mixer bus levels (the strips persist per slot in `slots[].mixer`). */
  mixer?: { master: number; click: number };
  /** The patchbay: unpatched ports by NAME (default all-on stays the
   * hardware-faithful empty set). Routing like hwPort — travels with
   * presets; a named port that is absent simply has no effect. */
  midi?: { disabledInputs: string[]; disabledOutputs: string[] };
  /** Workspace chrome state (docked panels). Never part of a preset. */
  ui?: {
    mixerCollapsed: boolean;
    browserOpen: boolean;
    /** Board density: the EQ / SENDS strip sections (absent = shown). */
    mixerEq: boolean;
    mixerSends: boolean;
    /** Dragged board height in px (null = natural height). */
    mixerHeight: number | null;
    /** External MIDI clock source: an input port NAME (null = internal).
     * Machine environment, not composition — chrome, like the docks:
     * never part of a preset, never dirties. */
    clockSource?: string | null;
    /** The user once pressed the patchbay's ENABLE: launches re-enable MIDI
     * silently while the browser still remembers the grant. Machine
     * environment, like clockSource. */
    midiEnabled?: boolean;
    /** Workspace look (U2): the active skin and the density multiplier the
     * SIZE stepper picked. Chrome, like the docks — never part of a preset,
     * never dirties. */
    theme?: string;
    density?: number;
  };
  /** Working copy only: the preset this session descends from (absent =
   * INIT / pre-preset session) and whether it has unsaved changes. */
  preset?: { id: string; dirty: boolean };
}

const STORAGE_KEY = "rack.session.v1";
export const RACK_VERSION = 1;

function clampChannel(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(15, Math.round(value)))
    : fallback;
}

/** Deduped, non-empty port names only; always materialized so the canonical
 * preset JSON compares stably across old and new sessions. */
function sanitizePortNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names = new Set<string>();
  for (const value of raw) {
    if (typeof value === "string" && value.length > 0) names.add(value);
  }
  return [...names];
}

function sanitizeAuxMixer(raw: unknown): Record<string, ChannelStripState> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  let out: Record<string, ChannelStripState> | undefined;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value == null || typeof value !== "object") continue;
    (out ??= {})[key] = sanitizeStripState(value as ChannelStripState);
  }
  return out;
}

function sanitizeEntry(raw: unknown, index: number): RackSlotEntry | null {
  const e = raw as Partial<RackSlotEntry> | null;
  if (!e || typeof e.id !== "string" || typeof e.pluginId !== "string") return null;
  return {
    id: e.id,
    pluginId: e.pluginId,
    name: typeof e.name === "string" ? e.name : e.pluginId.toUpperCase(),
    midiChannel: e.midiChannel === "omni" ? "omni" : clampChannel(e.midiChannel, 0),
    outputChannel: clampChannel(e.outputChannel, 0),
    inputDevice: typeof e.inputDevice === "string" ? e.inputDevice : "internal",
    // Legacy sessions carry no strip snapshot — their channels boot from
    // defaults, exactly as the pre-item-5 mixer always did.
    mixer: e.mixer == null ? undefined : sanitizeStripState(e.mixer),
    auxMixer: sanitizeAuxMixer(e.auxMixer),
    collapsed: e.collapsed === true,
    sync: e.sync === true,
    hwPort: typeof e.hwPort === "string" && e.hwPort.length > 0 ? e.hwPort : null,
    // Absent stays absent: the first port pick defaults it to mirror OUT.
    hwChannel: typeof e.hwChannel === "number" ? clampChannel(e.hwChannel, 0) : undefined,
    // Absent ≠ null: absent means the default mixer, null means OUT.
    feeds: e.feeds === null ? null
      : typeof e.feeds === "string" && e.feeds.length > 0 ? e.feeds
      : undefined,
    // Legacy sessions (no row) flow into ONE row — it wraps to fill the
    // viewport, so wide screens stay fully used until the user makes rows.
    row: typeof e.row === "number" && Number.isFinite(e.row)
      ? Math.max(0, Math.round(e.row))
      : 0,
    state: e.state,
  };
}

export function saveRackSession(session: RackSession): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage disabled or over quota — persistence is best effort.
  }
}

export function loadRackSession(): RackSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return sanitizeRackSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Sanitize-on-read for any stored RackSession (the working copy and every
 * preset share the shape). An EMPTY rack is a valid session — INIT and
 * cleared workspaces persist as such; only a missing key means first launch.
 */
export function sanitizeRackSession(raw: unknown): RackSession | null {
  const parsed = raw as Partial<RackSession> | null;
  if (parsed?.version !== RACK_VERSION || !Array.isArray(parsed.slots)) return null;
  const slots = parsed.slots
    .map((raw, index) => sanitizeEntry(raw, index))
    .filter((e): e is RackSlotEntry => e !== null);
  const rawTransport = parsed.transport as { bpm?: unknown; clockOut?: unknown } | undefined;
  const rawBpm = rawTransport?.bpm;
  const rawMixer = parsed.mixer as { master?: unknown; click?: unknown } | undefined;
  const rawMidi = parsed.midi as { disabledInputs?: unknown; disabledOutputs?: unknown } | undefined;
  const rawUi = parsed.ui as {
    mixerCollapsed?: unknown;
    browserOpen?: unknown;
    mixerEq?: unknown;
    mixerSends?: unknown;
    mixerHeight?: unknown;
    clockSource?: unknown;
    midiEnabled?: unknown;
    theme?: unknown;
    density?: unknown;
  } | undefined;
  const rawPreset = parsed.preset as { id?: unknown; dirty?: unknown } | undefined;
  return {
    version: RACK_VERSION,
    slotCounter:
      typeof parsed.slotCounter === "number" && Number.isFinite(parsed.slotCounter)
        ? Math.max(0, Math.round(parsed.slotCounter))
        : slots.length,
    slots,
    transport: {
      bpm: typeof rawBpm === "number" && Number.isFinite(rawBpm)
        ? Math.max(20, Math.min(300, Math.round(rawBpm)))
        : 120,
      clockOut: rawTransport?.clockOut === true,
    },
    mixer: {
      master: sanitizeBusGain(rawMixer?.master, 0.8),
      click: sanitizeBusGain(rawMixer?.click, 0.8),
    },
    midi: {
      disabledInputs: sanitizePortNames(rawMidi?.disabledInputs),
      disabledOutputs: sanitizePortNames(rawMidi?.disabledOutputs),
    },
    ui: {
      mixerCollapsed: rawUi?.mixerCollapsed === true,
      // The browser rail defaults to open — absent means legacy session.
      browserOpen: rawUi?.browserOpen !== false,
      // Board sections default to shown; a stored height must stay sane.
      mixerEq: rawUi?.mixerEq !== false,
      mixerSends: rawUi?.mixerSends !== false,
      mixerHeight: typeof rawUi?.mixerHeight === "number" && Number.isFinite(rawUi.mixerHeight)
        ? Math.max(120, Math.round(rawUi.mixerHeight))
        : null,
      clockSource: typeof rawUi?.clockSource === "string" && rawUi.clockSource.length > 0
        ? rawUi.clockSource
        : null,
      midiEnabled: rawUi?.midiEnabled === true,
      theme: sanitizeThemeId(rawUi?.theme),
      density: sanitizeDensity(rawUi?.density),
    },
    preset: typeof rawPreset?.id === "string"
      ? { id: rawPreset.id, dirty: rawPreset.dirty === true }
      : undefined,
  };
}

export function clearRackSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
