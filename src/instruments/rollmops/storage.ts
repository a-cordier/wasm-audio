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

import { Channel } from "../../midi/types";
import { RollmopsConfigBuffer } from "./config-buffer";
import { RollPatternBuffer } from "./pattern-buffer";
import {
  BANK_COUNT,
  DEFAULT_CONFIG,
  DEFAULT_PATTERN_BARS,
  DEFAULT_VELOCITY,
  EmitOrder,
  MAX_NOTES,
  NOTE_MAX,
  NOTE_MIN,
  NoteInput,
  PATTERN_COUNT,
  RollmopsConfig,
  RollmopsState,
  SerializedNote,
  SerializedRollPattern,
  STATE_VERSION,
  SwitchMode,
  Voicing,
} from "./types";

const STORAGE_KEY = "rollmops.state.v1";

/** Persistence is keyed by hosting slot so two mounted rollmops never
 * clobber each other. No legacy fallback key — the device was born
 * slot-scoped. */
function storageKey(slotId?: string): string {
  return slotId ? `${STORAGE_KEY}/${slotId}` : STORAGE_KEY;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Fills in anything missing or malformed from DEFAULT_CONFIG; the config
 * buffer's setters clamp the ranges. */
export function sanitizeConfig(raw: unknown): RollmopsConfig {
  const c = (raw ?? {}) as Partial<RollmopsConfig>;
  return {
    bpm: num(c.bpm, DEFAULT_CONFIG.bpm),
    swing: num(c.swing, DEFAULT_CONFIG.swing),
    human: num(c.human, DEFAULT_CONFIG.human),
    strum: num(c.strum, DEFAULT_CONFIG.strum),
    order: num(c.order, DEFAULT_CONFIG.order) as EmitOrder,
    outputChannel: (num(c.outputChannel, DEFAULT_CONFIG.outputChannel) & 0x0f) as Channel,
    switchMode: num(c.switchMode, DEFAULT_CONFIG.switchMode) as SwitchMode,
    metronome: bool(c.metronome, DEFAULT_CONFIG.metronome),
    key: num(c.key, DEFAULT_CONFIG.key),
    scale: num(c.scale, DEFAULT_CONFIG.scale),
    snap: bool(c.snap, DEFAULT_CONFIG.snap),
    grid: num(c.grid, DEFAULT_CONFIG.grid),
    voices: num(c.voices, DEFAULT_CONFIG.voices),
    voicing: num(c.voicing, DEFAULT_CONFIG.voicing) as Voicing,
    view: num(c.view, DEFAULT_CONFIG.view),
  };
}

/** A stored tuple as a note, or null when it cannot be one: a note out of
 * place is dropped, never bent into a different note. */
function parseNote(raw: unknown, ticks: number): NoteInput | null {
  if (!Array.isArray(raw)) return null;
  const start = Math.round(num(raw[0], -1));
  const length = Math.round(num(raw[1], 0));
  const pitch = Math.round(num(raw[2], -1));
  if (start < 0 || start >= ticks || length < 1 || pitch < NOTE_MIN || pitch > NOTE_MAX) return null;
  return { start, length, pitch, velocity: num(raw[3], DEFAULT_VELOCITY), chance: num(raw[4], 0) };
}

/**
 * Reads the pattern buffer into a sparse, hand-authorable form. Notes are
 * listed in musical order, never slot order: slots depend on the editing
 * history, and the same music must serialize to the same JSON (the app
 * preset's dirty check compares it).
 */
export function serializePatterns(patterns: RollPatternBuffer): SerializedRollPattern[] {
  const out: SerializedRollPattern[] = [];
  for (let index = 0; index < PATTERN_COUNT; index++) {
    const bars = patterns.getBars(index);
    const notes = patterns
      .readNotes(index)
      .sort((a, b) => a.start - b.start || a.pitch - b.pitch || a.length - b.length || a.id - b.id)
      .map((n): SerializedNote =>
        n.chance > 0
          ? [n.start, n.length, n.pitch, n.velocity, n.chance]
          : [n.start, n.length, n.pitch, n.velocity]
      );
    if (notes.length === 0 && bars === DEFAULT_PATTERN_BARS) continue;
    out.push({ index, bars, notes });
  }
  return out;
}

export function serializeState(
  config: RollmopsConfigBuffer,
  patterns: RollPatternBuffer,
  activePattern: number,
  bank: number
): RollmopsState {
  return {
    version: STATE_VERSION,
    config: config.getConfig(),
    patterns: serializePatterns(patterns),
    activePattern,
    bank,
  };
}

/**
 * Writes a serialized state into the live buffers.
 * Returns the selection to restore alongside it.
 */
export function applyState(
  raw: unknown,
  config: RollmopsConfigBuffer,
  patterns: RollPatternBuffer
): { activePattern: number; bank: number } {
  const state = (raw ?? {}) as Partial<RollmopsState>;

  // MIDI routing belongs to the slot, not to the pattern bank: a preset or a
  // restored save may carry an outputChannel, but it must never move the one
  // the user selected in the slot header.
  const routedChannel = config.getConfig().outputChannel;
  config.setConfig(sanitizeConfig(state.config));
  config.setOutputChannel(routedChannel);

  patterns.clearAll();
  for (const entry of list(state.patterns)) {
    const pattern = (entry ?? {}) as Partial<SerializedRollPattern>;
    const index = num(pattern.index, -1);
    if (!Number.isInteger(index) || index < 0 || index >= PATTERN_COUNT) continue;

    patterns.setBars(index, num(pattern.bars, DEFAULT_PATTERN_BARS));
    const ticks = patterns.getTicks(index);
    let written = 0;
    for (const rawNote of list(pattern.notes)) {
      if (written === MAX_NOTES) break;
      const note = parseNote(rawNote, ticks);
      if (note && patterns.addNote(index, note) >= 0) written++;
    }
  }

  const activePattern = Math.max(0, Math.min(PATTERN_COUNT - 1, Math.round(num(state.activePattern, 0))));
  const bank = Math.max(0, Math.min(BANK_COUNT - 1, Math.round(num(state.bank, 0))));
  config.setActivePattern(activePattern);

  return { activePattern, bank };
}

export function saveState(state: RollmopsState, slotId?: string): void {
  try {
    localStorage.setItem(storageKey(slotId), JSON.stringify(state));
  } catch {
    // Storage disabled or over quota — persistence is best effort.
  }
}

export function loadStoredState(slotId?: string): RollmopsState | null {
  try {
    const raw = localStorage.getItem(storageKey(slotId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RollmopsState;
    if (parsed?.version !== STATE_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearStoredState(slotId?: string): void {
  try {
    localStorage.removeItem(storageKey(slotId));
  } catch {
    // ignore
  }
}
