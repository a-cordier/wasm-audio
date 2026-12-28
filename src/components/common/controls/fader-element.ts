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
import { customElement, property, state, query } from "lit/decorators.js";
import { clamp } from "./clamp";
import type { FaderSkin } from "./skins/types";
import { faderChannelStripSkin } from "./skins/fader-channel-strip-skin";

// The fluency grammar's fine modifier (U7): Shift = 10x finer, everywhere.
const FINE_SHIFT = 0.1;
// Keyboard step on the 0..127 throw; Shift+arrow divides it by ten.
const KEY_STEP = 1;
// How long the value readout lingers after a gesture ends — long enough
// to read AND to click it to type. The readout is TOUCH-ONLY (the owner's
// call): mere mouse travel across a panel must never sprout chrome.
const LINGER_MS = 1200;

@customElement("fader-element")
export class Fader extends LitElement {
  @property({ type: String })
  public label = String();

  @property({ type: Number })
  public value = 127;

  /** Double-click resets to this (0..127 throw units). Declared where the
   * control is declared, never baked into the primitive. */
  @property({ type: Number, attribute: "default-value" })
  public defaultValue?: number;

  /** Maps the throw (0..127) to the readout text (real units where the
   * declaring site knows them); unset, the readout shows the raw throw. */
  @property({ attribute: false })
  public format?: (value: number) => string;

  /** Inverse of `format` for typed entry: display text -> throw, or null
   * to reject. Unset, typed entry parses as a plain number. */
  @property({ attribute: false })
  public parse?: (text: string) => number | null;

  @property({ attribute: false })
  public skin: FaderSkin = faderChannelStripSkin;

  @state() private touching = false;
  @state() private lingering = false;
  @state() private editing = false;

  @query(".value-input")
  private valueInput?: HTMLInputElement;

  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private focusEditing = false;

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = null;
  }

  toggleActive(event: MouseEvent) {
    this.touching = true;
    // Shift = fine: pick the fader up where it IS (no jump to the click
    // point — a jump is the opposite of a fine adjustment).
    if (!event.shiftKey) {
      const svgEl = this.shadowRoot.querySelector(".fader-svg") as SVGElement;
      const rect = svgEl.getBoundingClientRect();
      const position = (event.clientY - rect.top) / rect.height;
      this.updateValue((1 - position) * 127);
    }

    const drag = (e: MouseEvent) => {
      e.preventDefault();
      this.updateValue(this.value - e.movementY * (e.shiftKey ? FINE_SHIFT : 1));
    };

    const destroy = () => {
      this.touching = false;
      // The click-to-type window: the readout survives the release.
      this.linger();
      document.removeEventListener("mouseup", destroy);
      document.removeEventListener("mousemove", drag);
    };

    document.addEventListener("mousemove", drag);
    document.addEventListener("mouseup", destroy);
  }

  onWheel(event: WheelEvent) {
    event.preventDefault();
    this.updateValue(this.value + event.deltaY * (event.shiftKey ? FINE_SHIFT : 1));
    this.linger();
  }

  onDblClick() {
    if (this.defaultValue == null) return;
    this.updateValue(this.defaultValue);
    this.linger();
  }

  // Arrows move the FOCUSED fader; Shift+arrow is the fine step. Focus-
  // scoped and propagation-stopped, so armed-device document shortcuts
  // never see these keys; every other key still bubbles as before.
  onKeyDown(event: KeyboardEvent) {
    if (this.editing) return;
    const direction =
      event.key === "ArrowUp" || event.key === "ArrowRight" ? 1
      : event.key === "ArrowDown" || event.key === "ArrowLeft" ? -1
      : 0;
    if (direction === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.updateValue(this.value + direction * KEY_STEP * (event.shiftKey ? FINE_SHIFT : 1));
    this.linger();
  }

  // The ONE place `change` fires: user gestures land here. A programmatic
  // `.value` set re-renders silently — same contract as knob-element.
  updateValue(value) {
    this.value = clamp({ min: 0, max: 127 }, value);
    this.dispatchEvent(
      new CustomEvent("change", { detail: { value: this.value } })
    );
  }

  private linger() {
    this.lingering = true;
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => {
      this.lingering = false;
      this.lingerTimer = null;
    }, LINGER_MS);
  }

  private get showReadout(): boolean {
    return this.touching || this.lingering || this.editing;
  }

  private get displayText(): string {
    if (this.format) return this.format(this.value);
    return String(Math.round(this.value));
  }

  // --- Inline numeric entry: click the value to type it. -----------------

  private startEdit(event: Event) {
    event.stopPropagation();
    this.editing = true;
    this.focusEditing = true;
  }

  updated() {
    if (this.focusEditing && this.valueInput) {
      this.focusEditing = false;
      this.valueInput.focus();
      this.valueInput.select();
    }
  }

  private commitEdit() {
    if (!this.editing) return;
    const text = this.valueInput?.value ?? "";
    this.editing = false;
    const parsed = this.parse
      ? this.parse(text)
      : Number.parseFloat(text.replace(",", "."));
    if (parsed == null || Number.isNaN(parsed)) return;
    this.updateValue(parsed);
    this.linger();
  }

  private cancelEdit() {
    this.editing = false;
  }

  // Typing happens INSIDE the control: no key may leak to the armed
  // device's document-level shortcuts, so every key event stops here.
  private onInputKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Enter") this.commitEdit();
    else if (event.key === "Escape") this.cancelEdit();
  }

  private stopKey(event: KeyboardEvent) {
    event.stopPropagation();
  }

  private renderReadout() {
    if (!this.showReadout) return nothing;
    return html`
      <div
        class="value-bubble"
        title=${this.editing ? nothing : "click to type a value"}
        @mousedown=${(e: Event) => e.stopPropagation()}
        @dblclick=${(e: Event) => e.stopPropagation()}
        @click=${this.editing ? nothing : this.startEdit}
      >
        ${this.editing
          ? html`<input
              class="value-input"
              .value=${this.displayText}
              spellcheck="false"
              @keydown=${this.onInputKeyDown}
              @keyup=${this.stopKey}
              @keypress=${this.stopKey}
              @blur=${this.commitEdit}
            />`
          : html`<span class="value-text">${this.displayText}</span>`}
      </div>
    `;
  }

  render() {
    const normalizedValue = this.value / 127;
    return html`
      <div
        class="fader"
        tabindex="0"
        @mousedown="${this.toggleActive}"
        @wheel="${this.onWheel}"
        @dblclick="${this.onDblClick}"
        @keydown="${this.onKeyDown}"
      >
        ${this.skin.render({ value: normalizedValue, active: this.touching })}
        ${this.renderReadout()}
        <label>${this.label}</label>
      </div>
    `;
  }

  static get styles() {
    return css`
      :host {
        user-select: none;
      }

      .fader {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        outline: none;
      }

      /* Keyboard focus only — a mouse grab never draws the ring. */
      .fader:focus-visible {
        outline: 1px solid var(--control-focus-ring);
        outline-offset: 2px;
        border-radius: 4px;
      }

      .fader-svg {
        width: calc(var(--fader-width, 50px) * var(--density));
        height: calc(var(--fader-height, 140px) * var(--density));
        cursor: ns-resize;
        outline: 1px solid var(--learn-outline-color, transparent);
        outline-offset: 2px;
        border-radius: 4px;
      }

      /* The live readout: LCD-grammar status, floated clear of the fader.
       * Click it to type (U7). */
      .value-bubble {
        position: absolute;
        bottom: calc(100% + calc(2px * var(--density)));
        left: 50%;
        transform: translateX(-50%);
        z-index: 30;
        background: var(--lcd-screen-background);
        color: var(--lcd-text-color);
        border: 1px solid var(--lcd-screen-border-color);
        border-radius: 2px;
        padding: calc(1px * var(--density)) calc(4px * var(--density));
        font-family: "Space Mono", monospace;
        font-size: calc(9px * var(--density));
        line-height: 1.4;
        white-space: nowrap;
        pointer-events: auto;
        cursor: text;
      }

      .value-input {
        width: 6ch;
        background: transparent;
        color: inherit;
        border: none;
        outline: none;
        font: inherit;
        text-align: center;
        padding: 0;
      }

      label {
        display: block;
        color: var(--control-label-color);
        font-size: var(--control-label-font-size, 0.8em);
        margin-top: 0.3em;
      }
    `;
  }
}
