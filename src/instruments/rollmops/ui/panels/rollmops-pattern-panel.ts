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
import { customElement, property } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { ChangeDetail } from "../../../../types/events";
import { noteName } from "../../../dischord/chords";
import {
  BANK_COUNT,
  BANK_NAMES,
  BANK_SIZE,
  DEFAULT_CONFIG,
  DEFAULT_PATTERN_BARS,
  GRID_NAMES,
  MAX_BARS,
  NOTE_MAX,
  NOTE_MIN,
  VIEW_BARS,
} from "../../types";
import { ROLL_ROWS, pageCount, pageStartBar } from "../roll-geometry";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";
import { panelStyles } from "./panel-styles";
import "../../../../components/common/lcd/lcd-element";

export const enum PatternEvent {
  SELECT_SLOT = "select-slot",
  SELECT_BANK = "select-bank",
  BARS = "bars",
  GRID = "grid",
  VIEW = "view",
  PAGE = "page",
  OCTAVE = "octave",
  ROTATE = "rotate",
  COPY = "copy",
  PASTE = "paste",
  CLEAR = "clear",
}

// Display order of the ten slots: 1-9 then 0, matching a keyboard number row.
// Each button still carries its own slot number (label, index and the number
// key that selects it), so this only changes on-screen position.
const SLOT_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

@customElement("rollmops-pattern-panel")
export class RollmopsPatternPanel extends LitElement {
  /** Bank currently on screen — not necessarily the one being played. */
  @property({ type: Number })
  bank = 0;

  @property({ type: Number })
  selectedPattern = 0;

  /** One flag per pattern index; drives the "has content" dot. */
  @property({ attribute: false })
  filled: boolean[] = [];

  @property({ type: Number })
  bars = DEFAULT_PATTERN_BARS;

  /** Index into GRID_NAMES. */
  @property({ type: Number })
  grid = DEFAULT_CONFIG.grid;

  /** Index into VIEW_BARS. */
  @property({ type: Number })
  view = DEFAULT_CONFIG.view;

  @property({ type: Number })
  page = 0;

  /** The page follows the playhead: stepping it would not hold. */
  @property({ type: Boolean })
  playing = false;

  /** Bottom row of the pitch window. */
  @property({ type: Number })
  lowPitch = NOTE_MIN;

  @property({ type: Boolean })
  hasSelection = false;

  @property({ type: Boolean })
  hasClipboard = false;

  render() {
    const viewBars = Math.min(this.bars, VIEW_BARS[this.view]);
    const pages = pageCount(this.bars, viewBars);
    const first = pageStartBar(this.page, this.bars, viewBars) + 1;
    const last = first + viewBars - 1;
    const viewGhost = VIEW_BARS[this.view] > this.bars ? "longer than the pattern — all of it is shown" : "";
    const pageGhost =
      pages < 2 ? "the whole pattern is in view" : this.playing ? "the page follows the playhead" : "";
    const subject = this.hasSelection ? "the selected notes" : "this pattern";
    return html`
      <div class="rows">
        <div class="line">
          <div class="panel bank">
            <label class="ctrl-label">BANK</label>
            ${Array.from({ length: BANK_COUNT }, (_, i) => this.renderBank(i))}
            <div class="addr" title="Selected pattern — bank × pad, the address song mode cells use">
              <lcd-element
                .text=${`${BANK_NAMES[Math.floor(this.selectedPattern / BANK_SIZE)]}${this.selectedPattern % BANK_SIZE}`}
              ></lcd-element>
            </div>
          </div>
          <div class="panel slots">${SLOT_ORDER.map((slot) => this.renderSlot(slot))}</div>
        </div>
        <div class="line">
          <div class="panel grow">
            ${this.stepper("BARS", String(this.bars), PatternEvent.BARS, {
              title: "Pattern length",
              atMin: this.bars <= 1,
              atMax: this.bars >= MAX_BARS,
            })}
            ${this.stepper("GRID", GRID_NAMES[this.grid], PatternEvent.GRID, {
              title: "Drawing grid",
              wide: true,
              atMin: this.grid <= 0,
              atMax: this.grid >= GRID_NAMES.length - 1,
            })}
            ${this.stepper("VIEW", String(VIEW_BARS[this.view]), PatternEvent.VIEW, {
              title: viewGhost || "Bars on screen",
              ghosted: viewGhost !== "",
              atMin: this.view <= 0 || viewBars <= VIEW_BARS[0],
              atMax: VIEW_BARS[this.view] >= this.bars || this.view >= VIEW_BARS.length - 1,
            })}
            ${this.stepper("PAGE", first === last ? String(first) : `${first}-${last}`, PatternEvent.PAGE, {
              title: pageGhost || "Bars in view",
              ghosted: pageGhost !== "",
              atMin: pageGhost !== "" || this.page <= 0,
              atMax: pageGhost !== "" || this.page >= pages - 1,
            })}
          </div>
          <div class="panel grow">
            ${this.stepper("OCT", noteName(this.lowPitch), PatternEvent.OCTAVE, {
              title: "Lowest row in view — steps by an octave, or wheel over the keys",
              atMin: this.lowPitch <= NOTE_MIN,
              atMax: this.lowPitch >= NOTE_MAX - ROLL_ROWS + 1,
            })}
            <div class="stepper">
              <label class="ctrl-label">ROT</label>
              <button class="inc-btn" title="Rotate the pattern one grid cell left (Alt+←)" @click=${() => this.emit(PatternEvent.ROTATE, -1)}>◀</button>
              <button class="inc-btn" title="Rotate the pattern one grid cell right (Alt+→)" @click=${() => this.emit(PatternEvent.ROTATE, 1)}>▶</button>
            </div>
            <div class="pair">
              <button class="toggle-btn" title=${`Copy ${subject} (Ctrl/Cmd+C)`} @click=${() => this.emit(PatternEvent.COPY, 0)}>CPY</button>
              <button
                class="toggle-btn"
                title="Paste (Ctrl/Cmd+V)"
                ?disabled=${!this.hasClipboard}
                @click=${() => this.emit(PatternEvent.PASTE, 0)}
              >
                PST
              </button>
              <button class="toggle-btn" title=${`Clear ${subject} (Backspace)`} @click=${() => this.emit(PatternEvent.CLEAR, 0)}>CLEAR</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /** Emits a DELTA (±1): the element owns every range and side effect. */
  private stepper(
    label: string,
    text: string,
    event: PatternEvent,
    o: { title: string; ghosted?: boolean; wide?: boolean; atMin: boolean; atMax: boolean }
  ) {
    return html`
      <div class=${classMap({ stepper: true })} title=${o.title}>
        <label class=${classMap({ "ctrl-label": true, ghosted: o.ghosted === true })}>${label}</label>
        <div class=${classMap({ "lcd-row": true, wide: o.wide === true })}>
          <button class="inc-btn" ?disabled=${o.atMin} @click=${() => this.emit(event, -1)}>-</button>
          <lcd-element class=${classMap({ ghosted: o.ghosted === true })} .text=${text}></lcd-element>
          <button class="inc-btn" ?disabled=${o.atMax} @click=${() => this.emit(event, 1)}>+</button>
        </div>
      </div>
    `;
  }

  private renderBank(index: number) {
    const holdsSelection = Math.floor(this.selectedPattern / BANK_SIZE) === index;
    return html`
      <button
        class=${classMap({ "toggle-btn": true, active: this.bank === index, playing: holdsSelection })}
        title=${`Bank ${BANK_NAMES[index]} (Shift+${index})`}
        @click=${() => this.emit(PatternEvent.SELECT_BANK, index)}
      >
        ${BANK_NAMES[index]}
      </button>
    `;
  }

  private renderSlot(slot: number) {
    const index = this.bank * BANK_SIZE + slot;
    return html`
      <button
        class=${classMap({
          "slot-btn": true,
          active: this.selectedPattern === index,
          filled: this.filled[index] === true,
        })}
        title=${`Pattern ${BANK_NAMES[this.bank]}${slot} (key ${slot})`}
        @click=${() => this.emit(PatternEvent.SELECT_SLOT, slot)}
      >
        ${slot}
      </button>
    `;
  }

  private emit(type: PatternEvent, value: number) {
    this.dispatchEvent(
      new CustomEvent<ChangeDetail<PatternEvent>>("change", {
        detail: { type, value },
        bubbles: true,
        composed: true,
      })
    );
  }

  static styles = [pressableStyles, panelStyles, css`
    :host {
      --zone-color: var(--rollmops-pattern-panel-color);
    }

    .bank {
      gap: 0.3em;
    }

    /* The selected pattern's address (bank × pad) — the same name song-mode
     * cells display, so the two panels visibly share one vocabulary. */
    /* "1/16T" is the longest value any stepper here shows. */
    .lcd-row.wide {
      --lcd-screen-width: 4.4em;
    }

    .addr {
      --lcd-screen-width: 30px;
      --lcd-font-size: 9px;
      margin-left: 0.2em;
    }

    .slots {
      flex: 1 1 18em;
      flex-wrap: nowrap;
      gap: 0.25em;
    }

    /* Marks the bank holding the selected pattern while another is on screen. */
    .toggle-btn.playing:not(.active) {
      border-color: var(--rollmops-accent);
    }

    .slot-btn {
      flex: 1;
      min-width: 1.6em;
      padding: 0.3em 0;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.7em;
      font-weight: bold;
      cursor: pointer;
      position: relative;
      transition: background var(--ui-transition-time);
    }

    .slot-btn:hover {
      background: var(--medium);
    }

    .slot-btn.filled::after {
      content: "";
      position: absolute;
      bottom: 2px;
      left: 50%;
      transform: translateX(-50%);
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: var(--rollmops-accent);
    }

    .slot-btn.active {
      background: var(--rollmops-accent);
      color: var(--darker);
      border-color: var(--rollmops-accent);
    }

    .slot-btn.active.filled::after {
      background: var(--darker);
    }
  `];
}
