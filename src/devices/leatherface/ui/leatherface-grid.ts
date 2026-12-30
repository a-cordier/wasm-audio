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

import { LitElement, PropertyValues, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { BLADES, BladeName, LeatherfacePattern, LeatherfaceState, createLeatherfaceState, isCut } from "../types/leatherface-state";
import { BUILT_BLADES, BladeSpec } from "../blades";
import { FULL_DEPTH, TIE, blockSteps, depthOf } from "../blocks";
import { gridCommand } from "./grid-keys";
import {
  StepRange,
  capturePointer,
  classifyDrag,
  dragVelocity,
  inRange,
  normalizedRange,
} from "../../../components/common/grid/step-gestures";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";

/** Steps on screen at once; longer patterns page through. */
export const PAGE_STEPS = 16;

const DEFAULTS = createLeatherfaceState();

/**
 * A press, and what it has become. It starts as a `tap` and turns into one
 * drag at most, by the first axis past the slop: `run` along the row, `depth`
 * up or down. Shift makes it a `select` from the start.
 */
interface Gesture {
  kind: "tap" | "run" | "depth" | "select";
  blade: BladeName;
  /** Pressed on a lit cell: a tap or a run erases. On an empty one: it draws. */
  erase: boolean;
  /** The step pressed, and the one under the pointer now. */
  from: number;
  to: number;
  /** Where the press landed, and the DEPTH it found there. */
  x: number;
  y: number;
  depth: number;
}

/**
 * The blades × steps canvas, one row per blade: LED, name, cells, odds. Two
 * deciders share it — the cells play in STEP mode, the odds roll in CHANCE —
 * and the idle half ghosts in place.
 *
 * Press an empty cell and drag along the row: one block, however far the drag
 * goes. Press a lit one: it is erased, as is whatever the drag crosses. Both
 * preview here and are written once, on release. Drag up or down instead: the
 * DEPTH of the whole block, written as it moves (an empty cell gets a block of
 * one step first). Shift+drag selects steps, every row at once. The keys
 * (grid-keys.ts) answer while the grid has the focus.
 */
@customElement("leatherface-grid")
export class LeatherfaceGrid extends LitElement {
  @property({ attribute: false })
  pattern!: LeatherfacePattern;

  /** Which one it is: a gesture belongs to the pattern it began on. */
  @property({ type: Number })
  patternIndex = 0;

  @property({ attribute: false })
  blades!: LeatherfaceState["blades"];

  /** STEP mode: the cells are live. */
  @property({ type: Boolean })
  stepping = false;

  @property({ type: Number })
  page = 0;

  @property({ type: String })
  selected: BladeName = "repeat";

  /** The selected steps, every row (the panel owns them). */
  @property({ attribute: false })
  selection: StepRange | null = null;

  /** The step playing, -1 = none. */
  @property({ type: Number })
  playing = -1;

  /** The sounding blades, a bit each at their index in BLADES. */
  @property({ type: Number })
  active = 0;

  @state()
  private gesture: Gesture | null = null;

  /** DEPTH beside the finger, which hides the cell. A mouse has the readout. */
  @state()
  private bubble: { x: number; y: number; text: string } | null = null;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerCancel);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    this.endGesture();
  }

  willUpdate(changed: PropertyValues<this>) {
    // The mode went to CHANCE under the hand.
    if (changed.has("stepping") && !this.stepping) this.endGesture();
    if (changed.has("patternIndex")) this.onPointerCancel();
  }

  private endGesture() {
    this.gesture = null;
    this.bubble = null;
  }

  // --- the gesture ---

  private onCellDown(e: PointerEvent, blade: BladeName, step: number) {
    if (e.button !== 0 || !this.stepping || step >= this.pattern.steps) return;
    // Not prevented: the press gives the zone the focus, and the keys with it.
    capturePointer(e.currentTarget as HTMLElement, e);
    const depth = this.depthAt(blade, step);
    this.gesture = {
      kind: e.shiftKey ? "select" : "tap",
      blade,
      erase: depth > 0,
      from: step,
      to: step,
      x: e.clientX,
      y: e.clientY,
      depth: depth || FULL_DEPTH,
    };
    this.emit("step-press", { step, select: e.shiftKey });
  }

  private onPointerMove = (e: PointerEvent) => {
    let g = this.gesture;
    if (!g || (e.buttons & 1) === 0) return;
    if (g.kind === "tap") {
      const axis = classifyDrag(e.clientX - g.x, e.clientY - g.y);
      if (axis === "none") return;
      this.gesture = g = { ...g, kind: axis === "vertical" ? "depth" : "run" };
      if (g.kind === "depth" && !g.erase) this.emit("block-draw", { blade: g.blade, start: g.from, end: g.from });
    }
    if (g.kind === "depth") this.dragDepth(g, e);
    else this.reach(g, this.stepUnder(e));
  };

  private dragDepth({ blade, from, depth, y }: Gesture, e: PointerEvent) {
    const value = dragVelocity(depth, y, e.clientY, e.shiftKey);
    this.emit("depth-drag", { blade, step: from, depth: value });
    if (e.pointerType === "mouse") return;
    const zone = this.renderRoot.querySelector(".zone")!.getBoundingClientRect();
    this.bubble = { x: e.clientX - zone.left, y: e.clientY - zone.top - 18, text: `DEPTH ${value}` };
  }

  private reach(g: Gesture, to: number) {
    if (to === g.to) return;
    this.gesture = { ...g, to };
    if (g.kind === "select") this.emit("step-sweep", { step: to });
  }

  /** By the pointer's x alone: a drag belongs to its row however far the hand
   * strays from it. */
  private stepUnder(e: PointerEvent): number {
    const cells = this.renderRoot.querySelectorAll(".row .cell");
    const left = cells[0].getBoundingClientRect().left;
    const right = cells[PAGE_STEPS - 1].getBoundingClientRect().right;
    const column = Math.floor(((e.clientX - left) / (right - left)) * PAGE_STEPS);
    const first = this.page * PAGE_STEPS;
    const last = Math.min(first + PAGE_STEPS, this.pattern.steps) - 1;
    return Math.max(first, Math.min(last, first + column));
  }

  private onPointerUp = () => {
    const g = this.gesture;
    if (!g) return;
    this.endGesture();
    if (g.kind === "depth") this.emit("depth-release");
    else if (g.kind !== "select") {
      this.emit(g.erase ? "cells-erase" : "block-draw", { blade: g.blade, ...normalizedRange(g.from, g.to) });
    }
  };

  /** Taken away mid-press: nothing is drawn; a DEPTH already set stays. */
  private onPointerCancel = () => {
    const g = this.gesture;
    if (!g) return;
    this.endGesture();
    if (g.kind === "depth") this.emit("depth-release");
  };

  /** Only the canvas itself: a focused row name or odds knob keeps its keys.
   * What the grid takes never reaches an armed device's shortcuts. */
  private onKeyDown(e: KeyboardEvent) {
    if (!this.stepping || e.target !== e.currentTarget) return;
    const command = gridCommand(e);
    if (!command) return;
    e.preventDefault();
    e.stopPropagation();
    this.emit("grid-command", command);
  }

  // --- the cells ---

  /** What a release here and now would write. A press on a lit cell shows
   * nothing yet: it may still become a DEPTH drag. */
  private get preview(): Gesture | null {
    const g = this.gesture;
    return g && (g.kind === "run" || (g.kind === "tap" && !g.erase)) ? g : null;
  }

  /** A cell as it stands, the preview included. */
  private cellAt(blade: BladeName, step: number): number {
    const g = this.preview;
    if (g) {
      const range = normalizedRange(g.from, g.to);
      if (inRange(range, step)) {
        if (blade === g.blade) return g.erase ? 0 : step === range.start ? FULL_DEPTH : FULL_DEPTH | TIE;
        if (!g.erase && isCut(blade) && isCut(g.blade)) return 0;
      }
    }
    return this.pattern.rows[blade]?.[step] ?? 0;
  }

  private headOf(blade: BladeName, step: number): number | undefined {
    return blockSteps((s) => this.cellAt(blade, s), this.pattern.steps, step)[0];
  }

  /** The DEPTH a cell plays at, its block's head's; 0 = empty. */
  private depthAt(blade: BladeName, step: number): number {
    const head = this.headOf(blade, step);
    return head === undefined ? 0 : depthOf(this.cellAt(blade, head));
  }

  private emit(type: string, detail?: object) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  // --- render ---

  render() {
    const first = this.page * PAGE_STEPS;
    const columns = Array.from({ length: PAGE_STEPS }, (_, i) => first + i);
    return html`
      <div
        class=${classMap({ zone: true, deepening: this.gesture?.kind === "depth" })}
        tabindex=${this.stepping ? "0" : "-1"}
        @keydown=${this.onKeyDown}
      >
        <div class="head">
          <span></span>
          <span class=${classMap({ ghost: !this.stepping, ruler: true })}>
            ${columns.map((step) => html`<span class="tick">${step % 4 === 0 ? step + 1 : nothing}</span>`)}
          </span>
        </div>
        ${BUILT_BLADES.map((blade) => this.renderRow(blade, columns))}
        ${this.bubble
          ? html`<div class="value-bubble" style="left: ${this.bubble.x}px; top: ${this.bubble.y}px">${this.bubble.text}</div>`
          : nothing}
      </div>
      <div class="odds" title=${this.stepping ? "Odds roll in CHANCE" : ""}>
        <div class=${classMap({ head: true, ghost: this.stepping })}><label class="zone-label">ODDS</label></div>
        ${BUILT_BLADES.map((blade) => this.renderOdds(blade))}
      </div>
    `;
  }

  private renderRow(blade: BladeSpec, columns: number[]) {
    const { name } = blade;
    const selected = name === this.selected;
    const sounding = (this.active & (1 << BLADES.indexOf(name))) !== 0;
    return html`
      <div class="row">
        <button
          class=${classMap({ name: true, selected })}
          title=${`Show ${blade.label}'s settings`}
          @click=${() => this.emit("blade-select", { blade: name })}
        ><span class=${classMap({ led: true, lit: sounding })}></span>${blade.label}</button>
        <div
          class=${classMap({ cells: true, ghost: !this.stepping })}
          title=${this.stepping ? "" : "Steps play in STEP"}
          @pointermove=${this.onPointerMove}
        >
          ${columns.map((step) => this.renderCell(name, step))}
        </div>
      </div>
    `;
  }

  private renderCell(blade: BladeName, step: number) {
    // Past the end nothing plays: what is stored there shows as plain cells.
    const out = step >= this.pattern.steps;
    const head = out ? step : this.headOf(blade, step);
    const depth = head === undefined ? 0 : depthOf(this.cellAt(blade, head));
    return html`<div
      data-blade=${blade}
      data-step=${step}
      class=${classMap({
        cell: true,
        alt: Math.floor(step / 4) % 2 === 1,
        out,
        lit: depth > 0,
        tied: depth > 0 && head !== step,
        playing: step === this.playing,
        sel: inRange(this.selection, step),
      })}
      style=${depth > 0 ? `--depth: ${depth / FULL_DEPTH}` : nothing}
      title=${depth > 0 && this.stepping ? `DEPTH ${depth}` : nothing}
      @pointerdown=${(e: PointerEvent) => this.onCellDown(e, blade, step)}
    ></div>`;
  }

  private renderOdds(blade: BladeSpec) {
    return html`
      <div class="row">
        <control-learn-wrapper .controlID=${blade.chance}>
          <knob-element
            .value=${this.blades[blade.name].chance.value}
            .range=${{ min: 0, max: 127 }}
            .step=${1}
            .label=${`${blade.label} CHANCE`}
            .defaultValue=${DEFAULTS.blades[blade.name].chance.value}
            ?disabled=${this.stepping}
            title=${this.stepping ? "Odds roll in CHANCE" : `${blade.label}'s odds at every step`}
            @change=${(e: CustomEvent) => this.emit("chance-change", { blade: blade.name, value: e.detail.value })}
          ></knob-element>
        </control-learn-wrapper>
      </div>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: flex;
      gap: var(--space-md);
      --row-height: calc(var(--leatherface-row-height) * var(--density));
      --cell-gap: 2px;
    }

    .zone,
    .odds {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 0.6em 0.8em;
      border-radius: 0.4rem;
      box-sizing: border-box;
    }

    .zone {
      position: relative;
      flex: 1 1 0;
      min-width: 0;
      background: var(--leatherface-cut-panel-color);
    }

    /* The keys' home: the U7 focus ring, zone-shaped. */
    .zone:focus {
      outline: none;
    }

    .zone:focus-visible {
      outline: 2px solid var(--control-focus-ring);
    }

    /* The odds sit beside the zone, on its rows. */
    .odds {
      width: calc(var(--leatherface-odds-width) * var(--density));
      padding-inline: 0;
      align-items: center;
    }

    .head,
    .row {
      display: grid;
      grid-template-columns: calc(var(--leatherface-name-width) * var(--density)) minmax(0, 1fr);
      gap: 0.5em;
      align-items: center;
    }

    .odds .head,
    .odds .row {
      grid-template-columns: auto;
    }

    .head {
      height: 1em;
    }

    .row {
      height: var(--row-height, 22px);
    }

    .zone-label {
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .ruler,
    .cells {
      display: grid;
      grid-template-columns: repeat(16, minmax(0, 1fr));
      gap: var(--cell-gap, 2px);
    }

    .tick {
      font-size: 0.55em;
      line-height: 1;
      color: var(--light-secondary);
      white-space: nowrap;
    }

    .name {
      display: flex;
      align-items: center;
      gap: 0.5em;
      height: 100%;
      padding: 0 0.5em;
      border: 1px solid transparent;
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--light-secondary);
      font-size: 0.62em;
      font-weight: bold;
      letter-spacing: 0.05em;
      cursor: pointer;
    }

    .name.selected {
      color: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
    }

    /* Lit while the blade sounds, whichever decider chose it. */
    .led {
      flex: none;
      width: calc(7px * var(--density));
      height: calc(7px * var(--density));
      border-radius: 50%;
      background: var(--mixer-meter-bg);
      border: 1px solid var(--medium);
      box-sizing: border-box;
      transition: box-shadow 0.08s;
    }

    .led.lit {
      background: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
      box-shadow: 0 0 6px var(--leatherface-accent);
    }

    .cells {
      height: 100%;
      touch-action: none;
      user-select: none;
    }

    /* A lit cell fills from the bottom by its block's DEPTH, and fades a
       little with it; the lowest still shows. The selection's veil lies behind
       that bar, never on it. */
    .cell {
      --cell-ground: var(--leatherface-cell-color);
      --cell-fill: color-mix(in srgb, var(--leatherface-accent) calc(65% + 35% * var(--depth, 1)), var(--dark-secondary));
      --cell-level: 0%;
      --cell-veil: transparent;
      position: relative;
      border-radius: 2px;
      background:
        linear-gradient(
          to top,
          var(--cell-fill, transparent) var(--cell-level, 0%),
          var(--cell-veil, transparent) var(--cell-level, 0%)
        ),
        var(--cell-ground, transparent);
      cursor: pointer;
    }

    .cell.alt {
      --cell-ground: var(--leatherface-cell-alt-color);
    }

    .cell.lit {
      --cell-level: calc(18% + 82% * var(--depth, 1));
    }

    /* A tied cell is the same block at a lower weight, closed up against the
       cell it continues. */
    .cell.tied {
      --cell-fill: color-mix(in srgb, var(--leatherface-accent) calc(35% + 20% * var(--depth, 1)), var(--dark-secondary));
      border-radius: 0 2px 2px 0;
    }

    .cell.tied::before {
      content: "";
      position: absolute;
      inset: 0 100% 0 auto;
      width: var(--cell-gap, 2px);
      background: inherit;
    }

    .cell:hover {
      filter: brightness(var(--pressable-hover-brightness));
    }

    /* The selection: the shared grid-selection hue — ring plus veil. */
    .cell.sel {
      --cell-veil: var(--grid-selection-veil);
      box-shadow: inset 0 0 0 2px var(--grid-selection-color);
    }

    /* Parted from the bar, whose hue is close to it. */
    .cell.sel.lit {
      box-shadow:
        inset 0 0 0 2px var(--grid-selection-color),
        inset 0 0 0 3px var(--leatherface-cell-color);
    }

    .deepening .cell {
      cursor: ns-resize;
    }

    .cell.playing {
      outline: 1px solid var(--lighter);
      outline-offset: -1px;
    }

    .cell.out {
      opacity: 0.25;
    }

    .cell.out,
    .ghost .cell {
      cursor: default;
      filter: none;
    }

    .ghost {
      opacity: 0.4;
    }

    /* The DEPTH drag's live value — the touch-only bubble of the step grids. */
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

    .odds knob-element {
      display: block;
      --knob-size: 20px;
      /* The row names the knob; its own label only feeds the readout. */
      --control-label-font-size: 0;
      --knob-label-gap: 0px;
    }
  `];
}
