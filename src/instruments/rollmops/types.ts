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

// ---------------------------------------------------------------------------
// ROLLMOPS — the piano-roll sequencer.
//
// A pattern is a LIST OF NOTES, not a table of steps: every note carries its
// own start and its own length, so a two-bar pad and a moving line share one
// pattern and neither cuts the other. Time is counted in TICKS — a fixed
// resolution the drawing GRID only quantizes against, so changing GRID never
// moves a note.
// ---------------------------------------------------------------------------

/** Internal time resolution. 24 per beat divides every GRID value exactly
 * (1/16 = 6, 1/16T = 4, 1/32 = 3). Baked into saved patterns — never change. */
export const TICKS_PER_BEAT = 24;
export const BEATS_PER_BAR = 4;
export const TICKS_PER_BAR = TICKS_PER_BEAT * BEATS_PER_BAR; // 96
export const MAX_BARS = 8;
export const MAX_PATTERN_TICKS = MAX_BARS * TICKS_PER_BAR; // 768
export const DEFAULT_PATTERN_BARS = 2;

/**
 * The drawing / quantize grid, in ticks. UI and recorder only — the worklet
 * never reads it. APPEND-ONLY: the index is what is stored.
 */
export const GRID_TICKS = [24, 12, 8, 6, 4, 3] as const;
export const GRID_NAMES = ["1/4", "1/8", "1/8T", "1/16", "1/16T", "1/32"] as const;
export const DEFAULT_GRID = 3; // 1/16

/** Bars shown at once by the roll. Index stored; APPEND-ONLY. */
export const VIEW_BARS = [1, 2, 4, 8] as const;
export const DEFAULT_VIEW = 1; // 2 bars

export const enum TransportState {
  STOPPED = 0,
  PLAYING = 1,
  PAUSED = 2,
}

/**
 * When a pattern change takes effect.
 *   BAR:   at the next bar line, holding the bar position when the new
 *          pattern is long enough (else from bar 1).
 *   CYCLE: when the running pattern completes, from tick 0.
 */
export const enum SwitchMode {
  BAR = 0,
  CYCLE = 1,
}

/** How the CHORD brush voices what it stamps (an EDIT-time choice: once
 * stamped, the notes are ordinary notes). ROOT = literal stacked position,
 * SMOOTH = the inversion that moves least from the chord before it. */
export const enum Voicing {
  ROOT = 0,
  SMOOTH = 1,
}

/**
 * Emission order among notes that start on the SAME tick. A monophonic target
 * plays the last note it receives: LEAD (bottom-up) makes it track the top
 * voice, BASS (top-down) the lowest. It is also the direction STRUM rakes.
 */
export const enum EmitOrder {
  LEAD = 0,
  BASS = 1,
}

/**
 * Float32 config SAB indices. The processor mirrors the first block BY HAND;
 * the second block is edit-time state the worklet never reads (it rides the
 * same buffer so one sanitize/serialize path covers the whole config).
 * APPEND-ONLY.
 */
export const enum ConfigParam {
  // --- read by the worklet ---
  BPM = 0,
  SWING = 1,
  HUMAN = 2,
  STRUM = 3,
  ORDER = 4,
  OUTPUT_CHANNEL = 5,
  ACTIVE_PATTERN = 6,
  SWITCH_MODE = 7,
  METRONOME = 8,
  // --- edit-time only ---
  KEY = 9,
  SCALE = 10,
  SNAP = 11,
  GRID = 12,
  VOICES = 13,
  VOICING = 14,
  VIEW = 15,
}

export const CONFIG_PARAM_COUNT = 16;

/** STRUM ceiling: gap between consecutive raked notes, ms (dischord's law). */
export const MAX_STRUM_MS = 60;

export interface RollmopsConfig {
  bpm: number;
  /** 0..100 — offbeat 16ths land late (a time warp: lengths stretch with it). */
  swing: number;
  /** 0..100 — bounded random stamp offset per onset group, 0 = sample-exact. */
  human: number;
  /** Strum gap between notes sharing a start tick, ms (0 = together). */
  strum: number;
  order: EmitOrder;
  outputChannel: Channel;
  switchMode: SwitchMode;
  metronome: boolean;
  /** Key root, 0 = C .. 11 = B. */
  key: number;
  /** Index into dischord's SCALE_INTERVALS (chords.ts) — shared vocabulary. */
  scale: number;
  /** Drawn and recorded pitches snap to the scale. */
  snap: boolean;
  /** Index into GRID_TICKS. */
  grid: number;
  /** CHORD brush: diatonic stack height, 3 = triad, 4 = 7th, 5 = 9th. */
  voices: number;
  /** CHORD brush voicing. */
  voicing: Voicing;
  /** Index into VIEW_BARS. */
  view: number;
}

export const DEFAULT_CONFIG: RollmopsConfig = {
  bpm: 120,
  swing: 0,
  human: 0,
  strum: 0,
  order: EmitOrder.LEAD,
  outputChannel: 0 as Channel,
  switchMode: SwitchMode.BAR,
  metronome: false,
  key: 0,
  scale: 0,
  snap: true,
  grid: DEFAULT_GRID,
  voices: 3,
  voicing: Voicing.ROOT,
  view: DEFAULT_VIEW,
};

// ---------------------------------------------------------------------------
// Pattern storage — one SharedArrayBuffer, viewed as Uint16.
//
//   [ 40 patterns x 256 note slots x 4 words ][ 40 words: bars per pattern ]
//
//   word 0  start tick           0 .. patternTicks-1
//   word 1  length in ticks      0 = SLOT FREE (the activation word)
//   word 2  pitch (low byte) | velocity 1-127 (high byte)
//   word 3  chance percent (low byte; 0 = always, 1-100) | flags (high byte,
//           reserved, write 0)
//
// Slots are FIXED: a note keeps its slot index for as long as it lives, which
// is what makes the index a usable id and lets the worklet read while the main
// thread writes. Every word goes through Atomics.store. INSERT writes words
// 0, 2, 3 and then word 1 (activation LAST); DELETE stores 0 to word 1 and
// nothing else. A move or resize stores the changed words one at a time — the
// worklet may read a note mid-edit (new start, old pitch) for one tick, which
// is harmless because it tracks what is SOUNDING by pitch on its own side and
// never by slot.
// ---------------------------------------------------------------------------

export const BANK_COUNT = 4;
export const BANK_SIZE = 10; // one per digit key
export const PATTERN_COUNT = BANK_COUNT * BANK_SIZE; // 40
/** The pattern address vocabulary ("B1" = bank B, pad 1) — shared with
 * sequels and dischord, and what patternLabel() answers to SONG. */
export const BANK_NAMES = ["A", "B", "C", "D"] as const;

export const MAX_NOTES = 256; // per pattern
export const NOTE_WORDS = 4;
export const WORD_START = 0;
export const WORD_LENGTH = 1;
export const WORD_PITCH_VEL = 2;
export const WORD_CHANCE_FLAGS = 3;
export const PATTERN_WORDS = MAX_NOTES * NOTE_WORDS; // 1024
export const BARS_OFFSET_WORDS = PATTERN_COUNT * PATTERN_WORDS; // 40960
export const PATTERN_BUFFER_WORDS = BARS_OFFSET_WORDS + PATTERN_COUNT; // 41000
export const PATTERN_BUFFER_BYTES = PATTERN_BUFFER_WORDS * 2;

/** The roll's pitch range (rows that exist; the panel shows a window of it). */
export const NOTE_MIN = 12; // C0
export const NOTE_MAX = 119; // B8
export const DEFAULT_VELOCITY = 100;

/** A note as the main thread sees it. `id` is its slot index: stable while
 * the note lives, reused after it is removed. */
export interface RollNote {
  id: number;
  /** Start tick, 0 .. patternTicks-1. */
  start: number;
  /** Length in ticks, >= 1. start + length never passes the pattern's end. */
  length: number;
  /** MIDI note number. */
  pitch: number;
  /** 1..127. */
  velocity: number;
  /** Fire probability in percent, 1..100; 0 = always fires. */
  chance: number;
}

export type NoteInput = Omit<RollNote, "id" | "chance"> & { chance?: number };
export type NotePatch = Partial<Omit<RollNote, "id">>;

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

export const STATE_VERSION = 1;

/** Live-record mode: overdub layers takes, replace erases as the head passes. */
export type RecordMode = "overdub" | "replace";

/** [start, length, pitch, velocity] or [start, length, pitch, velocity, chance]
 * — tuples keep 40 patterns of notes compact and hand-authorable. */
export type SerializedNote =
  | [number, number, number, number]
  | [number, number, number, number, number];

export interface SerializedRollPattern {
  index: number;
  bars: number;
  notes: SerializedNote[];
}

/**
 * Round-trippable device state, shared by localStorage persistence, app
 * presets and factory presets. Patterns are stored sparsely — only patterns
 * that hold notes or a non-default length are listed.
 */
export interface RollmopsState {
  version: number;
  config: RollmopsConfig;
  patterns: SerializedRollPattern[];
  activePattern: number;
  bank: number;
  recordMode?: RecordMode;
}

// ---------------------------------------------------------------------------
// The controller surface the panel is written against.
//
// RollmopsController implements this (plus the shell contracts: MidiSource-
// Plugin, MidiConsumer, Learnable, HasPresets, TransportChild, Pattern-
// Addressable, SlotAware). It is an EventTarget; the events it fires:
//
//   "transport"      detail { state: TransportState }
//   "position"       detail { tick }        tick = -1 when stopped; fired on
//                                           each reported 1/16 — the playhead
//                                           between reports comes from
//                                           playheadTick (below)
//   "config-change"                         config changed from OUTSIDE the
//                                           panel (load, MIDI-learn, master
//                                           tempo) — re-read getConfig()
//   "pattern-change" detail { index }       selection, length or NOTES changed
//                                           from outside the panel's own
//                                           gesture (load, recorder, song
//                                           switch, replace sweep) — re-read
//   "record-state"   detail { recording }
//   "record-mode"    detail { mode }
//   "cursor"         detail { cursor }      step-write cursor, in ticks
//   "mute-change"    detail { muted }
// ---------------------------------------------------------------------------

export interface RollmopsApi extends EventTarget {
  // --- transport ---
  readonly transportState: TransportState;
  readonly isPlaying: boolean;
  /** Fractional playhead inside the active pattern, in ticks; -1 when
   * stopped. Interpolated from the last position report — cheap, call it
   * from rAF. */
  readonly playheadTick: number;
  start(): void;
  stop(): void;
  pause(): void;
  resume(): void;
  togglePlayPause(): void;

  // --- config ---
  getConfig(): RollmopsConfig;
  setBpm(bpm: number): void;
  setSwing(swing: number): void;
  setHuman(human: number): void;
  setStrum(ms: number): void;
  setOrder(order: EmitOrder): void;
  setSwitchMode(mode: SwitchMode): void;
  setMetronome(on: boolean): void;
  setKey(key: number): void;
  setScale(scale: number): void;
  setSnap(on: boolean): void;
  setGrid(index: number): void;
  setVoices(voices: number): void;
  setVoicing(voicing: Voicing): void;
  setView(index: number): void;

  // --- patterns ---
  readonly patternCount: number;
  readonly selectedPattern: number;
  readonly bank: number;
  setBank(bank: number): void;
  selectPattern(index: number): void;
  patternLabel(index: number): string;
  patternHasContent(index: number): boolean;
  getPatternBars(index?: number): number;
  /** Shortening deletes notes that start past the new end and clips the ones
   * that cross it. */
  setPatternBars(bars: number, index?: number): void;
  copyPattern(from: number, to: number): void;
  clearPattern(index?: number): void;
  /** Rotates every note's start by `ticks` (wraps; a note that would cross
   * the pattern's end is clipped to it). */
  rotatePattern(ticks: number, index?: number): void;
  isMuted(): boolean;

  // --- notes (all default to the selected pattern) ---
  readNotes(index?: number): RollNote[];
  /** Returns the new note's id, or -1 when the pattern is full (256). With
   * `resolve` (default), other notes on the SAME pitch that the new one
   * overlaps make room: one that started earlier is shortened to end where
   * this one starts, one that starts inside it is removed. */
  addNote(note: NoteInput, index?: number, resolve?: boolean): number;
  /** Same overlap rule as addNote when `resolve` is true (default). Pass
   * false for intermediate writes of a drag and resolve on the last one. */
  updateNote(id: number, patch: NotePatch, index?: number, resolve?: boolean): void;
  removeNote(id: number, index?: number): void;
  removeNotes(ids: readonly number[], index?: number): void;

  // --- audition (plays through OUT right now, never recorded) ---
  /** Sounds `pitches` for `ms` (default 180) through OUT, stamped "now" —
   * what a brush stroke or a key-column press lets the hand hear. Never
   * recorded, never persisted; a pitch already auditioning is re-struck. */
  audition(pitches: readonly number[], velocity?: number, ms?: number): void;

  // --- capture ---
  readonly recording: boolean;
  setRecording(on: boolean): void;
  readonly recordMode: RecordMode;
  setRecordMode(mode: RecordMode): void;
  /** Step-write cursor, in ticks (always on the GRID). */
  readonly editCursor: number;
  /** Moves the cursor by `gridSteps` grid cells (wraps). */
  moveCursor(gridSteps: number): void;
  /** Step-write: lengthen the notes just written by one grid cell and advance. */
  tieStep(): void;
  /** Step-write: advance one grid cell, writing nothing. */
  restStep(): void;
}
