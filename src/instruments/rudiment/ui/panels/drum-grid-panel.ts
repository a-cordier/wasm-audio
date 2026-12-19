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
import { LANE_LABEL_MAX, MAX_RATCHET, VELOCITY_LEVELS } from "../../types";

/** Steps on screen at once; longer patterns page through. */
export const PAGE_STEPS = 16;

/** What a click paints: the velocity brush, or a per-hit feel property. */
export type GridMode = "paint" | "chance" | "ratchet";

/** The CHANCE mode walks these (0 = always): each click steps one down. */
const CHANCE_CYCLE = [0, 75, 50, 25];
function nextChance(current: number): number {
  const i = CHANCE_CYCLE.indexOf(current);
  return CHANCE_CYCLE[(i + 1) % CHANCE_CYCLE.length] ?? 0;
}

/**
 * The lanes × steps canvas. Click paints a hit at the brush level; clicking a
 * hit already AT that level erases it; dragging along a lane carries the
 * first cell's action (paint or erase). In chance/ratchet mode a click cycles
 * an EXISTING hit's feel property instead (empty cells are inert), and a drag
 * carries the first cell's resulting value. Each lane draws its own playhead
 * — grid mod its own length — and ghosts the cells past that length.
 */
@customElement("drum-grid-panel")
export class DrumGridPanel extends LitElement {
  /** LANE_COUNT rows of MAX_STEPS velocities. */
  @property({ attribute: false })
  pattern: number[][] = [];

  /** What each lane header reads: the user's label, else the note name. */
  @property({ attribute: false })
  laneTitles: string[] = [];

  /** The note each lane sends, named (tooltip — a label never hides it). */
  @property({ attribute: false })
  laneNoteNames: string[] = [];

  /** Lane whose header is an inline label editor; −1 = none. */
  @state()
  private editingLane = -1;

  @state()
  private editValue = "";

  /** Effective cycle length per lane. */
  @property({ attribute: false })
  laneLengths: number[] = [];

  @property({ attribute: false })
  laneMutes: boolean[] = [];

  @property({ type: Number })
  selectedLane = 0;

  /** Steps since the pattern origin; −1 = stopped. */
  @property({ type: Number })
  grid = -1;

  /** Step-record edit cursor (pattern-grid index, −1 = hidden); each lane
   * shows it at cursor mod its own length — exactly where a hit would land. */
  @property({ type: Number })
  cursor = -1;

  /** Lane whose header flashes for an unmapped note (−1 = none). */
  @property({ type: Number })
  missLane = -1;

  @property({ type: Number })
  page = 0;

  /** Velocity the brush paints. */
  @property({ type: Number })
  brush: number = VELOCITY_LEVELS[1];

  /** What a click edits: hits, or a feel property of existing hits. */
  @property({ type: String })
  mode: GridMode = "paint";

  /** LANE_COUNT rows of MAX_STEPS chance bytes (0 = always, 1-100 %). */
  @property({ attribute: false })
  chance: number[][] = [];

  /** LANE_COUNT rows of MAX_STEPS ratchet bytes (0|1 = single, 2-4 subs). */
  @property({ attribute: false })
  ratchet: number[][] = [];

  private drag: { lane: number; kind: GridMode; value: number; lastStep: number } | null = null;

  private onPointerUp = () => {
    this.drag = null;
  };

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
  }

  render() {
    const first = this.page * PAGE_STEPS;
    return html`
      <div class="grid" @pointermove=${this.onPointerMove}>
        ${this.pattern.map((row, lane) => this.renderLane(row, lane, first))}
      </div>
    `;
  }

  private renderLane(row: number[], lane: number, first: number) {
    const length = this.laneLengths[lane] || PAGE_STEPS;
    const muted = this.laneMutes[lane] === true;
    const head = this.grid >= 0 ? this.grid % length : -1;
    const cursorStep = this.cursor >= 0 ? this.cursor % length : -1;
    const cells = [];
    for (let i = 0; i < PAGE_STEPS; i++) {
      const step = first + i;
      const velocity = row[step] ?? 0;
      const ch = velocity > 0 ? (this.chance[lane]?.[step] ?? 0) : 0;
      const rat = velocity > 0 ? (this.ratchet[lane]?.[step] ?? 0) : 0;
      const feel: string[] = [];
      if (ch > 0) feel.push(`${ch}%`);
      if (rat >= 2) feel.push(`×${rat}`);
      cells.push(html`
        <div
          data-lane=${lane}
          data-step=${step}
          class=${classMap({
            cell: true,
            alt: Math.floor(step / 4) % 2 === 1,
            ghost: step >= length,
            head: step === head,
            cursor: step === cursorStep,
            soft: velocity > 0 && velocity < VELOCITY_LEVELS[1],
            mid: velocity >= VELOCITY_LEVELS[1] && velocity < VELOCITY_LEVELS[2],
            acc: velocity >= VELOCITY_LEVELS[2],
            "ch-75": ch === 75,
            "ch-50": ch === 50,
            "ch-25": ch > 0 && ch <= 25,
            "rat-2": rat === 2,
            "rat-3": rat === 3,
            "rat-4": rat >= 4,
          })}
          title=${feel.length > 0 ? feel.join(" ") : ""}
          @pointerdown=${(e: PointerEvent) => this.onCellDown(e, lane, step, velocity)}
        ></div>
      `);
    }
    return html`
      <div class=${classMap({ lane: true, muted, selected: lane === this.selectedLane })}>
        ${lane === this.editingLane
          ? html`<input
              class="lane-input"
              .value=${this.editValue}
              maxlength=${LANE_LABEL_MAX}
              spellcheck="false"
              @input=${(e: Event) => (this.editValue = (e.target as HTMLInputElement).value.toUpperCase())}
              @keydown=${this.onEditKey}
              @keyup=${(e: KeyboardEvent) => e.stopPropagation()}
              @blur=${() => (this.editingLane = -1)}
            />`
          : html`<button
              class=${classMap({ "lane-name": true, miss: lane === this.missLane })}
              title=${`${this.laneNoteNames[lane] ?? ""} — double-click to label`}
              @click=${() => this.emit("lane-select", { lane })}
              @dblclick=${() => this.beginRename(lane)}
            >${this.laneTitles[lane] ?? ""}</button>`}
        <button
          class=${classMap({ "mute-btn": true, active: muted })}
          title=${muted ? "unmute lane" : "mute lane"}
          @click=${() => this.emit("lane-mute", { lane, muted: !muted })}
        >M</button>
        ${cells}
      </div>
    `;
  }

  /** Opens the inline label editor on a lane header (also driven by the
   * lane strip's name LCD). An empty label falls back to the note name. */
  async beginRename(lane: number) {
    const title = this.laneTitles[lane] ?? "";
    // Start from the label itself, never from the note-name fallback.
    this.editValue = title === this.laneNoteNames[lane] ? "" : title;
    this.editingLane = lane;
    await this.updateComplete;
    const input = this.shadowRoot?.querySelector<HTMLInputElement>(".lane-input");
    input?.focus();
    input?.select();
  }

  private onEditKey = (e: KeyboardEvent) => {
    // Typing a label must never reach armed devices or transport shortcuts.
    e.stopPropagation();
    if (e.key === "Enter") {
      const lane = this.editingLane;
      this.editingLane = -1;
      this.emit("lane-label", { lane, label: this.editValue });
    } else if (e.key === "Escape") {
      this.editingLane = -1;
    }
  };

  private onCellDown(e: PointerEvent, lane: number, step: number, velocity: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    if (this.mode === "chance") {
      if (velocity === 0) return; // feel belongs to a hit
      const next = nextChance(this.chance[lane]?.[step] ?? 0);
      this.drag = { lane, kind: "chance", value: next, lastStep: step };
      this.applyFeel(lane, step, next);
      return;
    }
    if (this.mode === "ratchet") {
      if (velocity === 0) return;
      const current = this.ratchet[lane]?.[step] ?? 0;
      const next = current >= MAX_RATCHET ? 0 : Math.max(current, 1) + 1;
      this.drag = { lane, kind: "ratchet", value: next, lastStep: step };
      this.applyFeel(lane, step, next);
      return;
    }
    const next = velocity === this.brush ? 0 : this.brush;
    this.drag = { lane, kind: "paint", value: next, lastStep: step };
    this.setHit(lane, step, next);
  }

  /**
   * Drag-paint by hit-testing the pointer, not by cell pointerenter: touch
   * pointers are implicitly captured by the cell they went down on, so enter
   * events never reach the neighbours. Fast drags may skip cells between two
   * moves — the run is filled in between, along the dragged lane only.
   */
  private onPointerMove = (e: PointerEvent) => {
    if (!this.drag || (e.buttons & 1) === 0) return;
    const hit = this.shadowRoot?.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    if (!hit?.dataset.step || Number(hit.dataset.lane) !== this.drag.lane) return;
    const step = Number(hit.dataset.step);
    const from = this.drag.lastStep;
    const dir = step >= from ? 1 : -1;
    for (let i = from + dir; dir > 0 ? i <= step : i >= step; i += dir) {
      if (this.drag.kind === "paint") this.setHit(this.drag.lane, i, this.drag.value);
      else this.applyFeel(this.drag.lane, i, this.drag.value);
    }
    this.drag.lastStep = step;
  };

  private setHit(lane: number, step: number, velocity: number) {
    if ((this.pattern[lane]?.[step] ?? 0) === velocity) return;
    this.emit("hit-change", { lane, step, velocity });
  }

  /** Carries the drag's feel value onto a cell — hits only, no-op repeats. */
  private applyFeel(lane: number, step: number, value: number) {
    if (!this.drag || (this.pattern[lane]?.[step] ?? 0) === 0) return;
    if (this.drag.kind === "chance") {
      if ((this.chance[lane]?.[step] ?? 0) === value) return;
      this.emit("chance-change", { lane, step, chance: value });
    } else {
      if ((this.ratchet[lane]?.[step] ?? 0) === value) return;
      this.emit("ratchet-change", { lane, step, ratchet: value });
    }
  }

  private emit(type: string, detail: object) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  static styles = css`
    :host {
      display: block;
      --cell-height: var(--rudiment-cell-height, 16px);
      --cell-gap: 2px;
    }

    .grid {
      display: flex;
      flex-direction: column;
      gap: var(--cell-gap);
      touch-action: none;
      user-select: none;
    }

    .lane {
      display: grid;
      grid-template-columns:
        var(--rudiment-lane-label-width, 3.6em)
        var(--cell-height)
        repeat(16, minmax(0, 1fr));
      gap: var(--cell-gap);
      align-items: stretch;
      height: var(--cell-height);
    }

    .lane-name,
    .mute-btn {
      padding: 0;
      border: 1px solid transparent;
      border-radius: 2px;
      background: var(--dark-secondary);
      color: var(--light-secondary);
      font-size: 0.6em;
      letter-spacing: 0.04em;
      cursor: pointer;
      line-height: 1;
    }

    .lane-name {
      text-align: left;
      padding-left: 0.4em;
      overflow: hidden;
      white-space: nowrap;
    }

    .lane-input {
      min-width: 0;
      box-sizing: border-box;
      padding: 0 0.3em;
      border: 1px solid var(--rudiment-accent);
      border-radius: 2px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font: inherit;
      font-size: 0.6em;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      outline: none;
    }

    .lane.selected .lane-name {
      color: var(--rudiment-accent);
      border-color: var(--rudiment-accent);
    }

    .mute-btn.active {
      background: var(--rudiment-mute-color, var(--light-secondary));
      color: var(--darker);
    }

    .cell {
      border-radius: 2px;
      background: var(--rudiment-cell-color, var(--dark-secondary));
      cursor: pointer;
      position: relative;
    }

    .cell.alt {
      background: var(--rudiment-cell-alt-color, var(--medium));
    }

    .cell.soft {
      background: color-mix(in srgb, var(--rudiment-accent) 40%, var(--dark-secondary));
    }

    .cell.mid {
      background: color-mix(in srgb, var(--rudiment-accent) 72%, var(--dark-secondary));
    }

    .cell.acc {
      background: var(--rudiment-accent);
    }

    /* Probability tiers fade the painted cell: the dimmer, the less likely. */
    .cell.ch-75 {
      opacity: 0.75;
    }

    .cell.ch-50 {
      opacity: 0.55;
    }

    .cell.ch-25 {
      opacity: 0.35;
    }

    /* Ratchet tick marks: a hit split into N sub-hits shows N-1 dividers. */
    .cell.rat-2::after,
    .cell.rat-3::after,
    .cell.rat-4::after {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
      border-radius: 2px;
    }

    .cell.rat-2::after {
      background-image: linear-gradient(90deg, transparent calc(50% - 1px), var(--darker) calc(50% - 1px), var(--darker) calc(50% + 0px), transparent calc(50% + 0px));
    }

    .cell.rat-3::after {
      background-image:
        linear-gradient(90deg, transparent calc(33.3% - 1px), var(--darker) calc(33.3% - 1px), var(--darker) 33.3%, transparent 33.3%),
        linear-gradient(90deg, transparent calc(66.6% - 1px), var(--darker) calc(66.6% - 1px), var(--darker) 66.6%, transparent 66.6%);
    }

    .cell.rat-4::after {
      background-image:
        linear-gradient(90deg, transparent calc(25% - 1px), var(--darker) calc(25% - 1px), var(--darker) 25%, transparent 25%),
        linear-gradient(90deg, transparent calc(50% - 1px), var(--darker) calc(50% - 1px), var(--darker) 50%, transparent 50%),
        linear-gradient(90deg, transparent calc(75% - 1px), var(--darker) calc(75% - 1px), var(--darker) 75%, transparent 75%);
    }

    .cell.ghost {
      opacity: 0.25;
    }

    .cell.head {
      outline: 1px solid var(--lighter);
      outline-offset: -1px;
    }

    /* Step-record cursor: where the next fingered hit lands on this lane. */
    .cell.cursor {
      outline: 1px dashed var(--rudiment-accent);
      outline-offset: -1px;
    }

    /* An unmapped note flashes the nearest lane's header — nothing recorded. */
    .lane-name.miss {
      background: var(--rudiment-miss-color, #d64545);
      color: var(--lighter);
      border-color: var(--rudiment-miss-color, #d64545);
    }

    .lane.muted .cell {
      filter: grayscale(1);
      opacity: 0.5;
    }

    .lane.muted .cell.ghost {
      opacity: 0.15;
    }
  `;
}
