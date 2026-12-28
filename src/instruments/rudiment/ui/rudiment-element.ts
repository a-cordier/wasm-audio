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

import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

import { RudimentController } from "../rudiment-controller";
import { TransportKeys } from "./transport-keys";
import {
  BANK_SIZE,
  DEFAULT_CONFIG,
  DEFAULT_PATTERN_STEPS,
  LANE_COUNT,
  MAX_STEPS,
  PATTERN_COUNT,
  Subdivision,
  SwitchMode,
  TransportState,
  VELOCITY_LEVELS,
  VELOCITY_LEVEL_NAMES,
  noteName,
} from "../types";
import { ControlID } from "../../../control/types";
import { ToolbarEvent } from "./panels/rudiment-toolbar";
import { PatternEvent } from "./panels/drum-selector-panel";
import { PAGE_STEPS } from "./panels/drum-grid-panel";
import type { DrumGridPanel, GridMode, LaneSelection } from "./panels/drum-grid-panel";
import { SynthChangeEvent } from "../../../types/events";
import type { Plugin } from "../../../core/types";
import { PatternClipboard } from "../../../components/common/grid/step-gestures";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "./panels/rudiment-toolbar";
import "./panels/drum-grid-panel";
import "./panels/drum-selector-panel";

/** One cell's worth of groove: the hit and the feel that rides it. */
interface DrumCell {
  velocity: number;
  chance: number;
  ratchet: number;
}

/** What Ctrl/Cmd+C (or the lane strip's CPY) puts on the device-kind
 * clipboard: a selection's cells, one whole lane (its polymeter length
 * included), or a whole pattern. Module-scoped, so a copy pastes across
 * pattern slots and across RUDIMENT instances; feel travels. */
type RudimentClip =
  | { kind: "steps"; cells: DrumCell[] }
  | { kind: "lane"; cells: DrumCell[]; laneLength: number }
  | { kind: "pattern"; lanes: DrumCell[][]; length: number; laneLengths: number[] };

const stepClipboard = new PatternClipboard<RudimentClip>();

const PAGE_COUNT = MAX_STEPS / PAGE_STEPS;

@customElement("rudiment-element")
export class RudimentElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  // Set by device-slot from the KB arming state.
  @property({ attribute: false })
  kbArmed = false;

  // Set by device-slot from the slot's SYNC flag.
  @property({ attribute: false })
  transportSynced = false;

  private get sequencer(): RudimentController {
    return this.plugin as RudimentController;
  }

  @state() private transport: number = TransportState.STOPPED;
  @state() private grid = -1;
  @state() private bpm = DEFAULT_CONFIG.bpm;
  @state() private subdivision: number = DEFAULT_CONFIG.subdivision;
  @state() private metronome = DEFAULT_CONFIG.metronome;
  @state() private swing = DEFAULT_CONFIG.swing;
  @state() private gate = DEFAULT_CONFIG.gate;
  @state() private steps = DEFAULT_PATTERN_STEPS;
  @state() private pattern: number[][] = emptyPattern();
  @state() private laneLengths: number[] = new Array(LANE_COUNT).fill(DEFAULT_PATTERN_STEPS);
  @state() private laneMutes: boolean[] = new Array(LANE_COUNT).fill(false);
  @state() private selectedLane = 0;
  @state() private selectedPattern = 0;
  @state() private bank = 0;
  @state() private brush: number = VELOCITY_LEVELS[1];
  @state() private gridMode: GridMode = "paint";
  @state() private chance: number[][] = emptyPattern();
  @state() private ratchet: number[][] = emptyPattern();
  @state() private human = DEFAULT_CONFIG.human;
  @state() private page = 0;
  @state() private switchMode: number = DEFAULT_CONFIG.switchMode;
  @state() private laneNotes: number[] = [...DEFAULT_CONFIG.laneNotes];
  @state() private laneLabels: string[] = [...DEFAULT_CONFIG.laneLabels];
  /** Raw per-lane length of the selected pattern (0 = follows STEPS). */
  @state() private laneLengthsRaw: number[] = new Array(LANE_COUNT).fill(0);
  @state() private filled: boolean[] = new Array(PATTERN_COUNT).fill(false);
  @state() private recording = false;
  @state() private recordFlash = false;
  /** Live-record mode mirror: true = overdub. */
  @state() private dub = true;
  /** Step-record cursor (−1 = hidden: not armed, or playing). */
  @state() private editCursor = -1;
  /** Lane header flashing for an unmapped note (−1 = none). */
  @state() private missLane = -1;

  /** Selection lane + anchor/head (grid indices); head < 0 = no selection. */
  @state() private selLane = 0;
  @state() private selAnchor = -1;
  @state() private selHead = -1;

  private get selection(): LaneSelection | null {
    if (this.selAnchor < 0 || this.selHead < 0) return null;
    return {
      lane: this.selLane,
      start: Math.min(this.selAnchor, this.selHead),
      end: Math.max(this.selAnchor, this.selHead),
    };
  }

  private readonly keys = new TransportKeys();
  private recordFlashTimer: ReturnType<typeof setTimeout> | null = null;
  private missFlashTimer: ReturnType<typeof setTimeout> | null = null;

  private onPosition = (e: Event) => {
    this.grid = (e as CustomEvent).detail.grid;
  };

  private onTransport = (e: Event) => {
    this.transport = (e as CustomEvent).detail.state;
    // Also covers transport changes we did not initiate (a master stop).
    this.syncCursor();
  };

  private onConfigChange = () => this.syncConfig();
  private onPatternChange = () => this.syncPattern();

  private onRecordState = (e: Event) => {
    this.recording = (e as CustomEvent).detail.recording;
    this.syncCursor();
  };

  private onCursor = () => {
    this.syncCursor();
  };

  private onRecordMode = (e: Event) => {
    this.dub = (e as CustomEvent).detail.mode === "overdub";
  };

  private onRecorded = (e: Event) => {
    const { lane, step, velocity } = (e as CustomEvent).detail;
    const next = [...this.pattern];
    next[lane] = [...next[lane]];
    next[lane][step] = velocity;
    this.pattern = next;
    this.refreshFilled();
    this.syncCursor();
    this.flashRecord();
  };

  private onRecordMiss = (e: Event) => {
    this.missLane = (e as CustomEvent).detail.lane;
    if (this.missFlashTimer !== null) clearTimeout(this.missFlashTimer);
    this.missFlashTimer = setTimeout(() => {
      this.missLane = -1;
      this.missFlashTimer = null;
    }, 250);
  };

  /** Brief pulse on the REC button — confirms a hit actually landed. */
  private flashRecord() {
    this.recordFlash = true;
    if (this.recordFlashTimer !== null) clearTimeout(this.recordFlashTimer);
    this.recordFlashTimer = setTimeout(() => {
      this.recordFlash = false;
      this.recordFlashTimer = null;
    }, 120);
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;

    this.sequencer.addEventListener("position", this.onPosition);
    this.sequencer.addEventListener("transport", this.onTransport);
    this.sequencer.addEventListener("config-change", this.onConfigChange);
    this.sequencer.addEventListener("pattern-change", this.onPatternChange);
    this.sequencer.addEventListener("record-state", this.onRecordState);
    this.sequencer.addEventListener("recorded", this.onRecorded);
    this.sequencer.addEventListener("record-miss", this.onRecordMiss);
    this.sequencer.addEventListener("cursor", this.onCursor);
    this.sequencer.addEventListener("record-mode", this.onRecordMode);

    this.syncConfig();
    this.syncPattern();
    this.dub = this.sequencer.recordMode === "overdub";

    this.keys.attach({
      togglePlayPause: () => this.togglePlayPause(),
      stop: () => this.stop(),
      selectSlot: (slot) => this.selectPattern(this.bank * BANK_SIZE + slot),
      selectBank: (bank) => this.selectBank(bank),
      clearPattern: () => this.clearPattern(),
      copyPattern: () => this.copyPattern(),
      pastePattern: () => this.pastePattern(),
      toggleRecord: () => this.setRecording(!this.recording),
      moveCursor: (delta) => this.moveCursor(delta),
      extendSelection: (delta) => this.extendSelection(delta),
      clearSelection: () => this.clearSelection(),
      rotatePattern: (delta) => this.sequencer.rotatePattern(delta),
      adjustVelocity: (delta) => this.adjustSelectedVelocity(delta),
    }, () => this.kbArmed);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.keys.detach();
    if (this.recordFlashTimer !== null) clearTimeout(this.recordFlashTimer);
    if (this.missFlashTimer !== null) clearTimeout(this.missFlashTimer);

    if (!this.plugin) return;
    this.sequencer.removeEventListener("position", this.onPosition);
    this.sequencer.removeEventListener("transport", this.onTransport);
    this.sequencer.removeEventListener("config-change", this.onConfigChange);
    this.sequencer.removeEventListener("pattern-change", this.onPatternChange);
    this.sequencer.removeEventListener("record-state", this.onRecordState);
    this.sequencer.removeEventListener("recorded", this.onRecorded);
    this.sequencer.removeEventListener("record-miss", this.onRecordMiss);
    this.sequencer.removeEventListener("cursor", this.onCursor);
    this.sequencer.removeEventListener("record-mode", this.onRecordMode);
  }

  // --- Sync from controller (the controller is the source of truth) ---

  private syncConfig() {
    const config = this.sequencer.getState().config;
    this.bpm = config.bpm;
    this.subdivision = config.subdivision;
    this.metronome = config.metronome;
    this.swing = config.swing;
    this.gate = config.gate;
    this.laneMutes = [...config.laneMutes];
    this.laneNotes = [...config.laneNotes];
    this.laneLabels = [...config.laneLabels];
    this.switchMode = config.switchMode;
    this.human = config.human;
    this.transport = this.sequencer.transportState;
  }

  private syncPattern() {
    // A pattern switch drops the selection: its indices meant the old slot.
    if (this.sequencer.selectedPattern !== this.selectedPattern) this.clearSelection();
    this.selectedPattern = this.sequencer.selectedPattern;
    this.bank = this.sequencer.bank;
    this.steps = this.sequencer.getPatternSteps();
    this.pattern = this.sequencer.readPattern();
    this.chance = this.sequencer.readChances();
    this.ratchet = this.sequencer.readRatchets();
    this.laneLengthsRaw = Array.from({ length: LANE_COUNT }, (_, lane) => this.sequencer.getLaneLength(lane));
    this.laneLengths = this.laneLengthsRaw.map((len) => len || this.steps);
    // Pages past every lane's reach ghost; never sit on one.
    this.page = Math.min(this.page, this.pageCount - 1);
    this.refreshFilled();
    this.recording = this.sequencer.recording;
    this.syncCursor();
  }

  private syncCursor() {
    this.editCursor = this.recording && !this.sequencer.isPlaying ? this.sequencer.editCursor : -1;
  }

  private refreshFilled() {
    this.filled = Array.from({ length: PATTERN_COUNT }, (_, i) => this.sequencer.patternHasContent(i));
  }

  /** Pages holding at least one live step (the longest lane decides). */
  private get pageCount(): number {
    const longest = Math.max(this.steps, ...this.laneLengths);
    return Math.max(1, Math.ceil(longest / PAGE_STEPS));
  }

  /** The page the pattern playhead is on, −1 when stopped. */
  private get playingPage(): number {
    if (this.grid < 0) return -1;
    return Math.floor((this.grid % this.steps) / PAGE_STEPS);
  }

  // --- Transport ---

  private togglePlayPause() {
    // SYNC on: the master transport owns start/stop (toolbar ghosted; Space
    // lands here too).
    if (this.transportSynced) return;
    this.audioContext.resume();
    this.sequencer.togglePlayPause();
  }

  private stop() {
    if (this.transportSynced) return;
    this.sequencer.stop();
  }

  // --- Patterns ---

  private selectPattern(index: number) {
    if (index < 0 || index >= PATTERN_COUNT) return;
    this.sequencer.selectPattern(index);
    this.syncPattern();
  }

  private selectBank(bank: number) {
    this.sequencer.bank = bank;
    this.bank = this.sequencer.bank;
  }

  /** With a selection, CLEAR/Backspace empty just it; else the pattern. */
  private clearPattern() {
    const sel = this.selection;
    if (sel) {
      for (let i = sel.start; i <= sel.end; i++) this.sequencer.setHit(sel.lane, i, 0);
    } else {
      this.sequencer.clearPattern();
    }
    this.syncPattern();
  }

  /** One cell read from the controller (the source of truth), feel included. */
  private readCell(lane: number, step: number): DrumCell {
    return {
      velocity: this.sequencer.getHit(lane, step),
      chance: this.sequencer.getChance(lane, step),
      ratchet: this.sequencer.getRatchet(lane, step),
    };
  }

  /** Copy the selection's cells, else the whole pattern — feel included. */
  private copyPattern() {
    const sel = this.selection;
    if (sel) {
      const cells: DrumCell[] = [];
      for (let i = sel.start; i <= sel.end; i++) cells.push(this.readCell(sel.lane, i));
      stepClipboard.set({ kind: "steps", cells });
    } else {
      stepClipboard.set({
        kind: "pattern",
        lanes: this.pattern.map((_, lane) =>
          Array.from({ length: MAX_STEPS }, (_, i) => this.readCell(lane, i))
        ),
        length: this.steps,
        laneLengths: [...this.laneLengthsRaw],
      });
    }
    this.requestUpdate();
  }

  /** The lane strip's CPY: the selected lane whole, polymeter length too. */
  private copyLane() {
    const lane = this.selectedLane;
    stepClipboard.set({
      kind: "lane",
      cells: Array.from({ length: MAX_STEPS }, (_, i) => this.readCell(lane, i)),
      laneLength: this.laneLengthsRaw[lane] ?? 0,
    });
    this.requestUpdate();
  }

  /** A steps clip lands on its lane at the selection start (else the
   * selected lane at the cursor); a lane clip replaces the selected lane,
   * length included; a pattern clip replaces the whole pattern. */
  private pastePattern() {
    const clip = stepClipboard.get();
    if (!clip) return;
    if (clip.kind === "pattern") {
      this.sequencer.setPatternSteps(clip.length);
      clip.lanes.forEach((cells, lane) => {
        this.sequencer.setLaneLength(lane, clip.laneLengths[lane] ?? 0);
        cells.forEach((cell, i) => this.writeCell(lane, i, cell));
      });
    } else if (clip.kind === "lane") {
      // Onto the lane the strip names — the strip's PST is the affordance.
      const lane = this.selectedLane;
      this.sequencer.setLaneLength(lane, clip.laneLength);
      clip.cells.forEach((cell, i) => this.writeCell(lane, i, cell));
    } else {
      const lane = this.selection?.lane ?? this.selectedLane;
      const at = this.selection?.start ?? (this.editCursor >= 0 ? this.editCursor : 0);
      clip.cells.forEach((cell, i) => {
        if (at + i < MAX_STEPS) this.writeCell(lane, at + i, cell);
      });
    }
    this.syncPattern();
  }

  /** One pasted cell, feel and all; an empty source cell erases the target. */
  private writeCell(lane: number, step: number, cell: DrumCell) {
    this.sequencer.setHit(lane, step, cell.velocity);
    if (cell.velocity > 0) {
      this.sequencer.setChance(lane, step, cell.chance);
      this.sequencer.setRatchet(lane, step, cell.ratchet);
    }
  }

  // --- Selection (Shift+drag/click on the grid, Shift+arrows on the keys) ---

  private extendSelection(delta: number) {
    if (this.selAnchor < 0) {
      this.selLane = this.selectedLane;
      const laneLen = this.laneLengths[this.selLane] || this.steps;
      this.selAnchor = this.editCursor >= 0 ? this.editCursor % laneLen : 0;
    }
    const max = (this.laneLengths[this.selLane] || this.steps) - 1;
    const head = this.selHead >= 0 ? this.selHead : this.selAnchor;
    this.selHead = Math.max(0, Math.min(max, head + delta));
  }

  private clearSelection() {
    this.selAnchor = -1;
    this.selHead = -1;
  }

  /** ↑/↓: velocity of every selected hit (Shift = fine — the U7 modifier). */
  private adjustSelectedVelocity(delta: number) {
    const sel = this.selection;
    if (!sel) return;
    for (let i = sel.start; i <= sel.end; i++) {
      const cur = this.sequencer.getHit(sel.lane, i);
      if (cur <= 0) continue;
      this.sequencer.setHit(sel.lane, i, Math.max(1, Math.min(127, cur + delta)));
    }
    this.syncPattern();
  }

  /** A press re-anchors; Shift makes it a selection at once (click-extend). */
  private onCellPress(e: CustomEvent) {
    const { lane, step, select } = e.detail;
    if (select) {
      if (this.selAnchor < 0 || this.selLane !== lane) {
        this.selLane = lane;
        this.selAnchor = step;
      }
      this.selHead = step;
    } else {
      this.selLane = lane;
      this.selAnchor = step;
      this.selHead = -1;
    }
  }

  private onCellSweep(e: CustomEvent) {
    this.selHead = e.detail.step;
  }

  /** Live velocity drag on a cell: write-through, the feel untouched. */
  private onHitVelocity(e: CustomEvent) {
    const { lane, step, velocity } = e.detail;
    this.sequencer.setHit(lane, step, velocity);
    const next = [...this.pattern];
    next[lane] = [...next[lane]];
    next[lane][step] = velocity;
    this.pattern = next;
    this.refreshFilled();
  }

  // --- Record ---

  private setRecording(on: boolean) {
    // device-slot owns the subscription, filtered by the slot's IN channel
    // and DEVICE selectors — arming is just a flag on the controller.
    this.sequencer.recording = on;
  }

  private moveCursor(delta: number) {
    if (!this.recording || this.sequencer.isPlaying) return;
    this.sequencer.moveCursor(delta);
  }

  render() {
    return html`
      <div class="rudiment-layout">
        <row-element label="Transport">
          <rudiment-toolbar
            .bpm=${this.bpm}
            .synced=${this.transportSynced}
            .subdivision=${this.subdivision}
            .transport=${this.transport}
            .recording=${this.recording}
            .recordFlash=${this.recordFlash}
            .dub=${this.dub}
            .metronome=${this.metronome}
            .hasClipboard=${stepClipboard.has}
            @change=${this.onToolbarChange}
          ></rudiment-toolbar>
        </row-element>
        <row-element label="Patterns">
          <drum-selector-panel
            .bank=${this.bank}
            .selectedPattern=${this.selectedPattern}
            .switchMode=${this.switchMode}
            .filled=${this.filled}
            @change=${this.onPatternSelectorChange}
          ></drum-selector-panel>
        </row-element>
        <row-element label="Pattern">
          <div class="pattern-section">
            <div class="pattern-header">
              <div class="lcd-control">
                <label class="ctrl-label">STEPS</label>
                <div class="lcd-row">
                  <button class="inc-btn" @click=${() => this.setSteps(Math.max(1, this.steps - 1))}>-</button>
                  <lcd-element .text=${String(this.steps)}></lcd-element>
                  <button class="inc-btn" @click=${() => this.setSteps(Math.min(MAX_STEPS, this.steps + 1))}>+</button>
                </div>
              </div>
              <div class="pages">
                ${Array.from({ length: PAGE_COUNT }, (_, i) => html`
                  <button
                    class=${classMap({ "page-btn": true, active: i === this.page, playing: i === this.playingPage })}
                    ?disabled=${i >= this.pageCount}
                    title=${i >= this.pageCount ? "no lane reaches this page" : `steps ${i * PAGE_STEPS + 1}–${(i + 1) * PAGE_STEPS}`}
                    @click=${() => (this.page = i)}
                  >${i + 1}</button>
                `)}
                <button class="page-btn rot-btn" title="Rotate the pattern one step left — every lane within its own length" @click=${() => this.sequencer.rotatePattern(-1)}>◀</button>
                <button class="page-btn rot-btn" title="Rotate the pattern one step right — every lane within its own length" @click=${() => this.sequencer.rotatePattern(1)}>▶</button>
              </div>
              <control-learn-wrapper .controlID=${ControlID.RUD_SWING}>
                <knob-element
                  .value=${this.swing}
                  .range=${{ min: 0, max: 100 }}
                  .step=${1}
                  .label=${"SWING"}
                  .defaultValue=${DEFAULT_CONFIG.swing}
                  label-position="left"
                  @change=${(e: CustomEvent) => this.setSwing(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
              <control-learn-wrapper .controlID=${ControlID.RUD_GATE}>
                <knob-element
                  .value=${this.gate}
                  .range=${{ min: 5, max: 100 }}
                  .step=${1}
                  .label=${"GATE"}
                  .defaultValue=${DEFAULT_CONFIG.gate}
                  label-position="left"
                  @change=${(e: CustomEvent) => this.setGate(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
              <control-learn-wrapper .controlID=${ControlID.RUD_HUMAN}>
                <knob-element
                  .value=${this.human}
                  .range=${{ min: 0, max: 100 }}
                  .step=${1}
                  .label=${"HUMAN"}
                  .defaultValue=${DEFAULT_CONFIG.human}
                  label-position="left"
                  title="Micro-timing: every lane lands a touch early or late, each on its own"
                  @change=${(e: CustomEvent) => this.setHuman(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
            </div>
            <div class="brush">
              ${VELOCITY_LEVELS.map((velocity, i) => html`
                <button
                  class=${classMap({
                    "brush-btn": true,
                    active: this.gridMode === "paint" && this.brush === velocity,
                    [`level-${i}`]: true,
                  })}
                  title=${`paint hits at velocity ${velocity}`}
                  @click=${() => { this.brush = velocity; this.gridMode = "paint"; }}
                >${VELOCITY_LEVEL_NAMES[i]}</button>
              `)}
              <button
                class=${classMap({ "brush-btn": true, "mode-btn": true, active: this.gridMode === "chance" })}
                title="Chance mode: clicking a hit cycles its odds of firing (100 → 75 → 50 → 25)"
                @click=${() => (this.gridMode = this.gridMode === "chance" ? "paint" : "chance")}
              >CHNC</button>
              <button
                class=${classMap({ "brush-btn": true, "mode-btn": true, active: this.gridMode === "ratchet" })}
                title="Ratchet mode: clicking a hit cycles its sub-hit count (1 → 2 → 3 → 4)"
                @click=${() => (this.gridMode = this.gridMode === "ratchet" ? "paint" : "ratchet")}
              >RTCH</button>
            </div>
            <drum-grid-panel
              .pattern=${this.pattern}
              .chance=${this.chance}
              .ratchet=${this.ratchet}
              .mode=${this.gridMode}
              .laneTitles=${this.laneTitles}
              .laneNoteNames=${this.laneNotes.map(noteName)}
              .laneLengths=${this.laneLengths}
              .laneMutes=${this.laneMutes}
              .selectedLane=${this.selectedLane}
              .grid=${this.grid}
              .cursor=${this.editCursor}
              .missLane=${this.missLane}
              .page=${this.page}
              .brush=${this.brush}
              .selection=${this.selection}
              @hit-change=${this.onHitChange}
              @chance-change=${this.onChanceChange}
              @ratchet-change=${this.onRatchetChange}
              @cell-press=${this.onCellPress}
              @cell-sweep=${this.onCellSweep}
              @hit-velocity=${this.onHitVelocity}
              @lane-select=${(e: CustomEvent) => (this.selectedLane = e.detail.lane)}
              @lane-mute=${this.onLaneMute}
              @lane-label=${(e: CustomEvent) => this.sequencer.setLaneLabel(e.detail.lane, e.detail.label)}
            ></drum-grid-panel>
          </div>
        </row-element>
        <row-element label="Lane">
          ${this.renderLaneStrip()}
        </row-element>
      </div>
    `;
  }

  private renderLaneStrip() {
    const lane = this.selectedLane;
    const raw = this.laneLengthsRaw[lane] ?? 0;
    return html`
      <div class="lane-strip">
        <div class="lcd-control lane-name">
          <lcd-element
            .text=${this.laneTitles[lane]}
            title="double-click to label this lane"
            @dblclick=${() => this.renameLane(lane)}
          ></lcd-element>
        </div>
        <div class="lcd-control">
          <label class="ctrl-label">NOTE</label>
          <div class="lcd-row">
            <button class="inc-btn" @click=${() => this.setLaneNote(lane, this.laneNotes[lane] - 1)}>-</button>
            <lcd-element .text=${noteName(this.laneNotes[lane])}></lcd-element>
            <button class="inc-btn" @click=${() => this.setLaneNote(lane, this.laneNotes[lane] + 1)}>+</button>
          </div>
        </div>
        <div class="lcd-control">
          <label class="ctrl-label">LEN</label>
          <div class="lcd-row">
            <button class="inc-btn" ?disabled=${raw === 0} @click=${() => this.setLaneLength(lane, raw - 1)}>-</button>
            <lcd-element .text=${raw === 0 ? "PAT" : String(raw)}></lcd-element>
            <button class="inc-btn" ?disabled=${raw === MAX_STEPS} @click=${() => this.setLaneLength(lane, raw === 0 ? this.steps + 1 : raw + 1)}>+</button>
          </div>
        </div>
        <button class="toggle-btn" title="clear this lane in this pattern" @click=${() => this.sequencer.clearLane(lane)}>CLR</button>
        <button class="toggle-btn" title="copy this lane — hits, feel and LEN" @click=${() => this.copyLane()}>CPY</button>
        <button
          class="toggle-btn"
          ?disabled=${stepClipboard.get()?.kind !== "lane"}
          title=${stepClipboard.get()?.kind === "lane" ? "paste the copied lane here — hits, feel and LEN" : "copy a lane first"}
          @click=${() => this.pastePattern()}
        >PST</button>
      </div>
    `;
  }

  /** Header text per lane: the user's label, else the note it sends. */
  private get laneTitles(): string[] {
    return this.laneNotes.map((note, lane) => this.laneLabels[lane] || noteName(note));
  }

  private renameLane(lane: number) {
    const grid = this.shadowRoot?.querySelector("drum-grid-panel") as DrumGridPanel | null;
    void grid?.beginRename(lane);
  }

  private setLaneNote(lane: number, note: number) {
    this.sequencer.setLaneNote(lane, Math.max(0, Math.min(127, note)));
  }

  /** Stepping below 1 lands on PAT (0 = follow the pattern's STEPS); stepping
   * up out of PAT starts one past STEPS, since LEN = STEPS is PAT already. */
  private setLaneLength(lane: number, length: number) {
    this.sequencer.setLaneLength(lane, Math.max(0, Math.min(MAX_STEPS, length)));
  }

  private onPatternSelectorChange(e: SynthChangeEvent<PatternEvent>) {
    const { type, value } = e.detail;
    switch (type) {
      case PatternEvent.SELECT_SLOT:
        this.selectPattern(this.bank * BANK_SIZE + (value as number));
        break;
      case PatternEvent.SELECT_BANK:
        this.selectBank(value as number);
        break;
      case PatternEvent.SWITCH_MODE:
        this.switchMode = value as number;
        this.sequencer.setSwitchMode(this.switchMode as SwitchMode);
        break;
    }
  }

  private onToolbarChange(e: SynthChangeEvent<ToolbarEvent>) {
    const { type, value } = e.detail;
    switch (type) {
      case ToolbarEvent.PLAY_PAUSE:
        this.togglePlayPause();
        break;
      case ToolbarEvent.STOP:
        this.stop();
        break;
      case ToolbarEvent.RECORD:
        this.setRecording((value as number) === 1);
        break;
      case ToolbarEvent.RECORD_MODE:
        this.sequencer.recordMode = (value as number) === 1 ? "overdub" : "replace";
        break;
      case ToolbarEvent.BPM:
        this.bpm = value as number;
        this.sequencer.setBpm(this.bpm);
        break;
      case ToolbarEvent.SUBDIVISION:
        this.subdivision = value as number;
        this.sequencer.setSubdivision(this.subdivision as Subdivision);
        break;
      case ToolbarEvent.METRONOME:
        this.metronome = (value as number) === 1;
        this.sequencer.setMetronome(this.metronome);
        break;
      case ToolbarEvent.COPY:
        this.copyPattern();
        break;
      case ToolbarEvent.PASTE:
        this.pastePattern();
        break;
      case ToolbarEvent.CLEAR:
        this.clearPattern();
        break;
    }
  }

  private onHitChange(e: CustomEvent) {
    const { lane, step, velocity } = e.detail;
    this.sequencer.setHit(lane, step, velocity);
    const next = [...this.pattern];
    next[lane] = [...next[lane]];
    next[lane][step] = velocity;
    this.pattern = next;
    if (velocity === 0) {
      // The buffer sheds an erased cell's feel — mirror it.
      const ch = [...this.chance];
      ch[lane] = [...ch[lane]];
      ch[lane][step] = 0;
      this.chance = ch;
      const rat = [...this.ratchet];
      rat[lane] = [...rat[lane]];
      rat[lane][step] = 0;
      this.ratchet = rat;
    }
    this.refreshFilled();
  }

  private onChanceChange(e: CustomEvent) {
    const { lane, step, chance } = e.detail;
    this.sequencer.setChance(lane, step, chance);
    const next = [...this.chance];
    next[lane] = [...next[lane]];
    next[lane][step] = chance;
    this.chance = next;
  }

  private onRatchetChange(e: CustomEvent) {
    const { lane, step, ratchet } = e.detail;
    this.sequencer.setRatchet(lane, step, ratchet);
    const next = [...this.ratchet];
    next[lane] = [...next[lane]];
    next[lane][step] = ratchet;
    this.ratchet = next;
  }

  private setHuman(value: number) {
    this.human = value;
    this.sequencer.setHuman(value);
  }

  private onLaneMute(e: CustomEvent) {
    const { lane, muted } = e.detail;
    this.sequencer.setLaneMute(lane, muted);
  }

  private setSteps(value: number) {
    this.sequencer.setPatternSteps(value);
  }

  private setSwing(value: number) {
    this.swing = value;
    this.sequencer.setSwing(value);
  }

  private setGate(value: number) {
    this.gate = value;
    this.sequencer.setGate(value);
  }

  static get styles() {
    return [pressableStyles, css`
      :host {
        display: block;
        width: 100%;
        --knob-size: var(--control-size-sm);
        --control-label-color: var(--light-secondary);
      }

      .rudiment-layout {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        width: 100%;
        background-color: var(--main-panel-color);
        border-radius: 0 0 0.5rem 0.5rem;
        padding: 1em;
        box-sizing: border-box;
      }

      .pattern-section {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        background: var(--rudiment-grid-panel-color, var(--rudiment-panel-color));
        border-radius: 0.4rem;
        padding: 0.8em 1em;
      }

      .pattern-header {
        display: flex;
        align-items: center;
        gap: 0.8em;
      }

      .lcd-control {
        display: flex;
        align-items: center;
        gap: 0.4em;
        --lcd-screen-width: 3em;
      }

      .ctrl-label {
        font-size: var(--control-label-font-size);
        color: var(--light-secondary);
      }

      .lcd-row {
        display: flex;
        align-items: center;
        gap: 0.2em;
      }

      .inc-btn {
        width: 20px;
        height: 20px;
        border: 1px solid var(--light-secondary);
        border-radius: 3px;
        background: var(--dark-secondary);
        color: var(--lighter);
        font-size: 0.8em;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }

      .inc-btn:hover {
        background: var(--medium);
      }

      .inc-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }

      .pages {
        display: flex;
        gap: 0.25em;
        margin-right: auto;
      }

      .page-btn,
      .toggle-btn,
      .brush-btn {
        padding: 0.25em 0.5em;
        border: 1px solid var(--light-secondary);
        border-radius: 3px;
        background: var(--dark-secondary);
        color: var(--lighter);
        font-size: 0.65em;
        cursor: pointer;
        transition: background var(--ui-transition-time);
      }

      .page-btn {
        position: relative;
        min-width: 2.2em;
      }

      /* The playing page's LED. */
      .page-btn.playing::after {
        content: "";
        position: absolute;
        top: 2px;
        right: 2px;
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: var(--rudiment-accent);
      }

      .page-btn.active,
      .brush-btn.active {
        background: var(--rudiment-accent);
        color: var(--darker);
        border-color: var(--rudiment-accent);
      }

      .page-btn.active.playing::after {
        background: var(--darker);
      }

      .page-btn:disabled {
        opacity: 0.3;
        cursor: default;
      }

      /* The rotate pair reads as its own group beside the pages. */
      .rot-btn {
        min-width: 1.8em;
      }

      .page-btn + .rot-btn {
        margin-left: 0.5em;
      }

      .rot-btn + .rot-btn {
        margin-left: 0;
      }

      .brush {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 0.3em;
      }

      /* Each level previews its own cell brightness. */
      .brush-btn {
        border-color: color-mix(in srgb, var(--rudiment-accent) var(--level-mix), var(--dark-secondary));
      }

      .brush-btn.level-0 { --level-mix: 40%; }
      .brush-btn.level-1 { --level-mix: 72%; }
      .brush-btn.level-2 { --level-mix: 100%; }

      .brush-btn.active {
        background: color-mix(in srgb, var(--rudiment-accent) var(--level-mix), var(--dark-secondary));
        border-color: transparent;
      }

      .lane-strip {
        display: flex;
        align-items: center;
        gap: 1em;
        background: var(--rudiment-lane-panel-color, var(--rudiment-panel-color));
        border-radius: 0.4rem;
        padding: 0.6em 1em;
      }

      .lane-name {
        --lcd-screen-width: 4.5em;
      }
    `];
  }
}

function emptyPattern(): number[][] {
  return Array.from({ length: LANE_COUNT }, () => new Array(MAX_STEPS).fill(0));
}
