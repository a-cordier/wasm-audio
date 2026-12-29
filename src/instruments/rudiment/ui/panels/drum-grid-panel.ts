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

import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { LANE_LABEL_MAX, MAX_RATCHET, VELOCITY_LEVELS } from "../../types";
import { capturePointer, classifyDrag, dragVelocity } from "../../../../components/common/grid/step-gestures";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";

/** A selected run of steps on one lane (the lane the sweep started on). */
export interface LaneSelection {
  lane: number;
  start: number;
  end: number;
}

/** Steps on screen at once; longer patterns page through. */
export const PAGE_STEPS = 16;

/** What a click paints: the velocity brush, or a per-hit feel property. */
export type GridMode = "paint" | "ratchet";

/** Ratchet drag law: one sub-hit per this many pixels of vertical travel —
 * the whole 1..16 range inside a hand's short pull. */
const RATCHET_DRAG_PX = 6;

/**
 * The lanes × steps canvas. Click paints a hit at the brush level; clicking a
 * hit already AT that level erases it; dragging along a lane carries the
 * first cell's action (paint or erase). In ratchet mode a click cycles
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

  /** LANE_COUNT rows of MAX_STEPS ratchet bytes (0|1 = single, 2-16 subs). */
  @property({ attribute: false })
  ratchet: number[][] = [];

  /** The selected step range (element-owned; Shift+drag/click/arrows). */
  @property({ attribute: false })
  selection: LaneSelection | null = null;

  /** Live readout while a velocity drag is in flight (U7's bubble idiom). */
  @state()
  private bubble: { x: number; y: number; text: string } | null = null;

  /** A velocity drag is in flight: the grid wears the ns-resize cursor so
   * the hand sees the vertical-drag grammar it is in (U9). */
  @state()
  private velDragging = false;

  private drag: {
    lane: number;
    kind: GridMode | "select" | "velocity" | "ratchet-set";
    value: number;
    lastStep: number;
    /** Down point and cell, for the axis classifier (paint mode only). */
    x: number;
    y: number;
    step: number;
    /** True until the gesture commits to painting or velocity. */
    pending: boolean;
    startVelocity: number;
    /** The down cell's sub-hit count when the press began (1 = single). */
    startRatchet: number;
    rect: DOMRect;
  } | null = null;

  private onPointerUp = () => {
    this.drag = null;
    this.bubble = null;
    this.velDragging = false;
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
      <div
        class=${classMap({ grid: true, "vel-drag": this.velDragging, "mode-ratchet": this.mode === "ratchet" })}
        @pointermove=${this.onPointerMove}
      >
        ${this.pattern.map((row, lane) => this.renderLane(row, lane, first))}
        ${this.bubble
          ? html`<div class="value-bubble" style="left: ${this.bubble.x}px; top: ${this.bubble.y}px">${this.bubble.text}</div>`
          : nothing}
      </div>
    `;
  }

  private renderLane(row: number[], lane: number, first: number) {
    const length = this.laneLengths[lane] || PAGE_STEPS;
    const muted = this.laneMutes[lane] === true;
    const head = this.grid >= 0 ? this.grid % length : -1;
    const cursorStep = this.cursor >= 0 ? this.cursor % length : -1;
    const sel = this.selection;
    const cells = [];
    for (let i = 0; i < PAGE_STEPS; i++) {
      const step = first + i;
      const velocity = row[step] ?? 0;
      const selected = sel !== null && sel.lane === lane && step >= sel.start && step <= sel.end;
      const rat = velocity > 0 ? (this.ratchet[lane]?.[step] ?? 0) : 0;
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
            rat: rat >= 2,
            sel: selected,
          })}
          style=${rat >= 2 ? `--rat: ${rat}` : ""}
          data-rat=${rat >= 2 ? rat : nothing}
          title=${rat >= 2 ? `×${rat}` : ""}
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
    // Capture on the cell: moves keep flowing (and bubbling through the
    // grid) even once the pointer leaves it — a velocity drag can run long.
    capturePointer(e.currentTarget as HTMLElement, e);
    const rect = (this.shadowRoot!.querySelector(".grid") as HTMLElement).getBoundingClientRect();
    const base = {
      x: e.clientX,
      y: e.clientY,
      step,
      pending: false,
      startVelocity: velocity > 0 ? velocity : this.brush,
      startRatchet: Math.max(1, this.ratchet[lane]?.[step] ?? 0),
      rect,
    };

    // Shift+press: a selection sweep on this lane, whatever the mode —
    // U8's one grammar. The element anchors/extends on the press itself.
    if (e.shiftKey) {
      this.drag = { lane, kind: "select", value: 0, lastStep: step, ...base };
      this.emit("cell-press", { lane, step, select: true });
      return;
    }
    this.emit("cell-press", { lane, step, select: false });

    if (this.mode === "ratchet") {
      if (velocity === 0) return; // a ratchet belongs to a hit
      // A click adds one sub-hit (… → 16 → single). The press may still
      // become a vertical drag, which SETS the count from where it stood —
      // sixteen values are a pull, not sixteen clicks. Crossing cells
      // carries the clicked value along the lane, as a paint does.
      const current = this.ratchet[lane]?.[step] ?? 0;
      const next = current >= MAX_RATCHET ? 0 : Math.max(current, 1) + 1;
      this.drag = { lane, kind: "ratchet", value: next, lastStep: step, ...base, pending: true };
      this.applyFeel(lane, step, next);
      return;
    }
    const next = velocity === this.brush ? 0 : this.brush;
    // pending: the gesture may still become a vertical velocity drag — the
    // first axis past the slop decides (crossing cells keeps it a paint).
    this.drag = { lane, kind: "paint", value: next, lastStep: step, ...base, pending: true };
    this.setHit(lane, step, next);
  }

  /**
   * Drag-paint by hit-testing the pointer, not by cell pointerenter: touch
   * pointers are implicitly captured by the cell they went down on, so enter
   * events never reach the neighbours. Fast drags may skip cells between two
   * moves — the run is filled in between, along the dragged lane only.
   */
  private onPointerMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || (e.buttons & 1) === 0) return;

    if (d.kind === "select") {
      const hit = this.shadowRoot?.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (hit?.dataset.step && Number(hit.dataset.lane) === d.lane) {
        this.emit("cell-sweep", { lane: d.lane, step: Number(hit.dataset.step) });
      }
      return;
    }

    if (d.pending) {
      const axis = classifyDrag(e.clientX - d.x, e.clientY - d.y);
      if (axis === "vertical") {
        // Vertical drag on a pad = velocity (U8): the down cell rides the
        // drag — continuous 1..127, past the three brush tiers. In RTCH
        // mode the same pull sets the hit's sub-hit count instead.
        d.kind = d.kind === "ratchet" ? "ratchet-set" : "velocity";
        this.velDragging = true;
        d.pending = false;
      } else if (axis === "horizontal") {
        d.pending = false;
      }
    }

    if (d.kind === "velocity") {
      const velocity = dragVelocity(d.startVelocity, d.y, e.clientY, e.shiftKey);
      this.emit("hit-velocity", { lane: d.lane, step: d.step, velocity });
      this.bubble = {
        x: e.clientX - d.rect.left,
        y: e.clientY - d.rect.top - 18,
        text: `VEL ${velocity}`,
      };
      return;
    }

    if (d.kind === "ratchet-set") {
      // Anchored on the count the press found (not the click's +1), so the
      // hit never jumps under the pointer: up = more, down = fewer.
      const count = Math.max(1, Math.min(MAX_RATCHET,
        d.startRatchet + Math.round((d.y - e.clientY) / RATCHET_DRAG_PX)));
      const value = count >= 2 ? count : 0;
      if ((this.ratchet[d.lane]?.[d.step] ?? 0) !== value) {
        this.emit("ratchet-change", { lane: d.lane, step: d.step, ratchet: value });
      }
      this.bubble = {
        x: e.clientX - d.rect.left,
        y: e.clientY - d.rect.top - 18,
        text: `×${count}`,
      };
      return;
    }

    const hit = this.shadowRoot?.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    if (!hit?.dataset.step || Number(hit.dataset.lane) !== d.lane) return;
    const step = Number(hit.dataset.step);
    if (step !== d.lastStep) d.pending = false; // crossing cells = a paint
    const from = d.lastStep;
    const dir = step >= from ? 1 : -1;
    for (let i = from + dir; dir > 0 ? i <= step : i >= step; i += dir) {
      if (d.kind === "paint") this.setHit(d.lane, i, d.value);
      else this.applyFeel(d.lane, i, d.value);
    }
    d.lastStep = step;
  };

  private setHit(lane: number, step: number, velocity: number) {
    if ((this.pattern[lane]?.[step] ?? 0) === velocity) return;
    this.emit("hit-change", { lane, step, velocity });
  }

  /** Carries the drag's feel value onto a cell — hits only, no-op repeats. */
  private applyFeel(lane: number, step: number, value: number) {
    if (!this.drag || (this.pattern[lane]?.[step] ?? 0) === 0) return;
    if ((this.ratchet[lane]?.[step] ?? 0) === value) return;
    this.emit("ratchet-change", { lane, step, ratchet: value });
  }

  private emit(type: string, detail: object) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      --cell-height: var(--rudiment-cell-height, 16px);
      --cell-gap: 2px;
    }

    .grid {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: var(--cell-gap, 2px);
      touch-action: none;
      user-select: none;
    }

    /* The velocity drag's live readout — U7's touch-only bubble, grid-sized. */
    .value-bubble {
      position: absolute;
      z-index: 30;
      transform: translate(-50%, -100%);
      background: var(--lcd-screen-background);
      color: var(--lcd-text-color);
      border: 1px solid var(--lcd-screen-border-color);
      border-radius: 2px;
      padding: calc(1px * var(--density)) calc(4px * var(--density));
      font-family: "Space Mono", monospace;
      font-size: calc(9px * var(--density));
      line-height: 1.4;
      white-space: nowrap;
      pointer-events: none;
    }

    .lane {
      display: grid;
      grid-template-columns:
        var(--rudiment-lane-label-width, 3.6em)
        var(--cell-height, 16px)
        repeat(16, minmax(0, 1fr));
      gap: var(--cell-gap, 2px);
      align-items: stretch;
      height: var(--cell-height, 16px);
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

    /* U9: touchable answers the hover — the shared pressable delta (cells
       are divs, so the shared button sheet can't carry it here). */
    .cell:not(.ghost):hover {
      filter: brightness(var(--pressable-hover-brightness));
    }

    /* A velocity drag is in flight: the whole grid speaks the vertical
       drag (U9's drag-cursor rule). */
    .grid.vel-drag .cell {
      cursor: ns-resize;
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

    /* Ratchet marks: a hit split into N sub-hits shows N-1 dividers — one
       tile per sub-slot, a hairline closing each, the last clipped off the
       cell's edge. Past ~8 the hairlines close up into a hatch, which reads
       as what it is: a roll. --rat is set per cell (inline), so every read
       carries its fallback. */
    .cell.rat::after {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
      border-radius: 2px;
      background-image: linear-gradient(90deg, transparent calc(100% - 1px), var(--darker) calc(100% - 1px));
      background-size: calc(100% / var(--rat, 1)) 100%;
      background-repeat: repeat-x;
      clip-path: inset(0 1px 0 0);
    }

    /* In RTCH mode every ratcheted hit also SAYS its count — the dividers
       alone cannot tell 12 from 16. The count sits on a chip of the full
       accent, so it reads the same on a soft hit as on an accent. */
    .grid.mode-ratchet .cell.rat::before {
      content: attr(data-rat);
      position: absolute;
      top: 1px;
      bottom: 1px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 1;
      display: grid;
      place-items: center;
      padding: 0 var(--rudiment-ratchet-count-padding, 3px);
      border-radius: 2px;
      pointer-events: none;
      background: var(--rudiment-accent);
      font-family: "Space Mono", monospace;
      font-size: var(--rudiment-ratchet-count-font-size, 0.6em);
      font-weight: 700;
      line-height: 1;
      color: var(--darker);
    }

    .grid.mode-ratchet .cell.rat::after {
      opacity: 0.35;
    }

    .cell.ghost {
      opacity: 0.25;
    }

    /* The selection: an inset ring in the selection hue (its own token —
       apart from the accent, the mute grey and the feel dims), with a veil
       fill where the cell is empty. */
    .cell.sel {
      box-shadow: inset 0 0 0 1px var(--grid-selection-color);
    }

    .cell.sel:not(.soft):not(.mid):not(.acc) {
      background: var(--grid-selection-veil);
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
      background: var(--rudiment-miss-color);
      color: var(--lighter);
      border-color: var(--rudiment-miss-color);
    }

    .lane.muted .cell {
      filter: grayscale(1);
      opacity: 0.5;
    }

    .lane.muted .cell.ghost {
      opacity: 0.15;
    }
  `];
}
