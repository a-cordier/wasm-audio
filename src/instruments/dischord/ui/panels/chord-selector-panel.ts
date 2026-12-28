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
import { BANK_COUNT, BANK_NAMES, BANK_SIZE, SwitchMode } from "../../types";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";

export const enum PatternEvent {
  SELECT_SLOT = "select-slot",
  SELECT_BANK = "select-bank",
  SWITCH_MODE = "switch-mode",
}

// Display order of the ten slots: 1-9 then 0, matching a keyboard number row.
// Each button still carries its own slot number (label, index and the number
// key that selects it), so this only changes on-screen position.
const SLOT_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

@customElement("chord-selector-panel")
export class ChordSelectorPanel extends LitElement {
  /** Bank currently on screen — not necessarily the one being played. */
  @property({ type: Number })
  bank = 0;

  @property({ type: Number })
  selectedPattern = 0;

  @property({ type: Number })
  switchMode: number = SwitchMode.IMMEDIATE;

  /** One flag per pattern index; drives the "has content" dot. */
  @property({ type: Array })
  filled: boolean[] = [];

  render() {
    return html`
      <div class="selector">
        <div class="panel bank-panel">
          <label class="ctrl-label">BANK</label>
          ${Array.from({ length: BANK_COUNT }, (_, i) => this.renderBank(i))}
          <div class="addr" title="Selected pattern — bank × pad, the address song mode cells use">
            <lcd-element
              .text=${`${BANK_NAMES[Math.floor(this.selectedPattern / BANK_SIZE)]}${this.selectedPattern % BANK_SIZE}`}
            ></lcd-element>
          </div>
        </div>
        <div class="panel mode-panel">
          <button
            class=${classMap({ "toggle-btn": true, active: this.switchMode === SwitchMode.IMMEDIATE })}
            title="Switch pattern at the next step"
            @click=${() => this.emit(PatternEvent.SWITCH_MODE, SwitchMode.IMMEDIATE)}
          >
            IMM
          </button>
          <button
            class=${classMap({ "toggle-btn": true, active: this.switchMode === SwitchMode.CYCLE })}
            title="Switch pattern at the end of the cycle"
            @click=${() => this.emit(PatternEvent.SWITCH_MODE, SwitchMode.CYCLE)}
          >
            CYC
          </button>
        </div>
        <div class="panel slot-panel">
          ${SLOT_ORDER.map((slot) => this.renderSlot(slot))}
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
        title=${`Pattern ${index} (key ${slot})`}
        @click=${() => this.emit(PatternEvent.SELECT_SLOT, slot)}
      >
        ${slot}
      </button>
    `;
  }

  private emit<T extends string>(type: T, value: number | string) {
    this.dispatchEvent(
      new CustomEvent<ChangeDetail<T>>("change", {
        detail: { type, value },
        bubbles: true,
        composed: true,
      })
    );
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      container-type: inline-size;
      --control-label-color: var(--light-secondary);
    }

    /* Bank and mode share the top row; the ten pattern slots get a full row
       to themselves so they stay large enough to hit. */
    .selector {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-areas:
        "bank  mode"
        "slots slots";
      gap: 0.4em;
      align-items: stretch;
    }

    .lcd-row {
      display: flex;
      align-items: center;
      gap: 0.2em;
    }

    .bank-panel {
      grid-area: bank;
    }

    /* The selected pattern's address (bank × pad) — the same name song-mode
     * cells display, so the two panels visibly share one vocabulary. */
    .addr {
      --lcd-screen-width: 26px;
      --lcd-font-size: 9px;
      margin-left: 0.2em;
    }

    .mode-panel {
      grid-area: mode;
      justify-content: flex-start;
    }

    .slot-panel {
      grid-area: slots;
      gap: 0.25em;
    }

    .panel {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.3em;
      padding: 0.5em 0.6em;
      background: var(--dischord-pattern-panel-color, var(--dischord-panel-color));
      border-radius: 0.4rem;
    }

    .ctrl-label {
      font-size: var(--control-label-font-size);
      color: var(--light-secondary);
      margin-right: 0.2em;
    }

    .toggle-btn {
      padding: 0.25em 0.4em;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.65em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }

    .toggle-btn:hover:not(:disabled) {
      background: var(--medium);
    }

    .toggle-btn.active {
      background: var(--dischord-accent);
      color: var(--darker);
      border-color: var(--dischord-accent);
    }

    /* Marks the bank holding the selected pattern while another is on screen. */
    .toggle-btn.playing:not(.active) {
      border-color: var(--dischord-accent);
    }

    .slot-btn {
      flex: 1;
      min-width: 22px;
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
      bottom: 3px;
      left: 50%;
      transform: translateX(-50%);
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: var(--dischord-accent);
    }

    .slot-btn.active {
      background: var(--dischord-accent);
      color: var(--darker);
      border-color: var(--dischord-accent);
    }

    .slot-btn.active.filled::after {
      background: var(--darker);
    }

    @container (max-width: 35em) {
      .selector {
        grid-template-columns: minmax(0, 1fr);
        grid-template-areas:
          "bank"
          "mode"
          "slots";
      }
    }
  `];
}
