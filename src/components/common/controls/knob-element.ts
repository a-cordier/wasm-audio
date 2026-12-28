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
import { classMap } from "lit/directives/class-map.js";
import { clamp } from "./clamp";
import type { KnobSkin } from "./skins/types";
import { knobDefaultSkin } from "./skins/knob-default-skin";

const MIDI_RANGE = {
  min: 0,
  max: 127,
};

// The fluency grammar's modifiers (U7): Shift is THE fine-drag modifier
// (10x finer), everywhere; Alt keeps its historical 4x as a secondary.
const FINE_SHIFT = 0.1;
const FINE_ALT = 0.25;

// How long the value readout lingers after a gesture ends — long enough
// to read AND to click it to type, short enough to never feel parked.
// The readout is TOUCH-ONLY (the owner's call): mere mouse travel across
// a panel must never sprout chrome.
const LINGER_MS = 1200;

export interface ValueRange {
  min: number;
  max: number;
}

@customElement("knob-element")
export class Knob extends LitElement {
  @property({ type: Object })
  public range = MIDI_RANGE;

  @property({ type: Number })
  public value = 64;

  @property({ type: Number })
  public step = 1;

  /** Double-click resets to this. Declared where the control is declared
   * (the device's default state), never baked into the primitive. */
  @property({ type: Number, attribute: "default-value" })
  public defaultValue?: number;

  /** Maps the knob's value to the readout text (real units where the
   * declaring site knows them); unset, the readout shows the raw value. */
  @property({ attribute: false })
  public format?: (value: number) => string;

  /** Inverse of `format` for typed entry: display text -> knob value, or
   * null to reject. Unset, typed entry parses as a plain number. */
  @property({ attribute: false })
  public parse?: (text: string) => number | null;

  @property({ type: String })
  private label: string;

  @property({ type: String, attribute: "label-position" })
  labelPosition: "bottom" | "left" = "bottom";

  @property({ attribute: false })
  public skin: KnobSkin = knobDefaultSkin;

  // Marks the knob as having no effect in the current context. It stops
  // responding to drag and wheel rather than just looking inert.
  @property({ type: Boolean, reflect: true })
  public disabled = false;

  // Readout visibility: touching (drag in progress), a linger window after
  // any gesture (also the click-to-type window), and inline editing.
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

  toggleActive() {
    if (this.disabled) return;
    this.touching = true;
    const drag = (event: MouseEvent) => {
      event.preventDefault();
      this.updateValue(this.computeStep(-event.movementY, event));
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
    if (this.disabled) return;
    event.preventDefault();
    this.updateValue(this.computeStep(event.deltaY, event));
    this.linger();
  }

  onDblClick() {
    if (this.disabled || this.defaultValue == null) return;
    this.setFromGesture(this.defaultValue);
    this.linger();
  }

  // Arrows step the FOCUSED control; Shift+arrow is the fine step. The
  // handler is focus-scoped (on the element, never the document) and stops
  // propagation, so armed-device document shortcuts never see these keys —
  // every other key still bubbles to the armed KB as before.
  onKeyDown(event: KeyboardEvent) {
    if (this.disabled || this.editing) return;
    const direction =
      event.key === "ArrowUp" || event.key === "ArrowRight" ? 1
      : event.key === "ArrowDown" || event.key === "ArrowLeft" ? -1
      : 0;
    if (direction === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.updateValue(direction * this.step * (event.shiftKey ? FINE_SHIFT : 1));
    this.linger();
  }

  // The ONE place `change` fires: user gestures (drag/wheel/keys/reset/typed
  // entry) land here. A programmatic `.value` set re-renders silently —
  // automation and MIDI-learn write through controllers, and echoing their
  // writes back as `change` looped panel handlers into redundant setter
  // calls and session saves (daw-element snapshots on composed change).
  updateValue(step) {
    this.setFromGesture(this.value + step);
  }

  private setFromGesture(raw: number) {
    const next = clamp(this.range, raw);
    if (next === this.value) return;
    this.value = next;
    this.dispatchEvent(new CustomEvent("change", { detail: { value: next } }));
  }

  computeStep(increment, event?: { shiftKey?: boolean; altKey?: boolean }) {
    return this.computeStepMultiplier(increment, event) * this.step;
  }

  computeStepMultiplier(increment, event?: { shiftKey?: boolean; altKey?: boolean }) {
    const multiplier = increment < 0 ? -1 : 1;
    if (event?.shiftKey) return multiplier * FINE_SHIFT;
    if (event?.altKey) return multiplier * FINE_ALT;
    return multiplier;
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
    return !this.disabled && (this.touching || this.lingering || this.editing);
  }

  private get displayText(): string {
    if (this.format) return this.format(this.value);
    if (this.step >= 1) return String(Math.round(this.value));
    const decimals = Math.min(2, Math.max(1, Math.ceil(-Math.log10(this.step))));
    return this.value.toFixed(decimals);
  }

  // --- Inline numeric entry: click the value to type it. -----------------

  private startEdit(event: Event) {
    if (this.disabled) return;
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
    this.setFromGesture(parsed);
    this.linger();
  }

  private cancelEdit() {
    this.editing = false;
  }

  // Typing happens INSIDE the control: no key may leak to the armed
  // device's document-level shortcuts (digits, space, letters are all
  // meaningful there), so every key event stops here.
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
    // The WHOLE bubble is the click-to-type target — a two-character span
    // is no target for a hand mid-travel.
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

  private get normalizedValue(): number {
    const { min, max } = this.range;
    return (this.value - min) / (max - min);
  }

  render() {
    const wrapperClasses = {
      "knob-wrapper": true,
      "label-left": this.labelPosition === "left",
    };
    return html`
      <div class=${classMap(wrapperClasses)}>
        ${this.labelPosition === "left" ? html`<span class="label">${this.label}</span>` : ""}
        <div
          class="knob-skin-wrapper"
          tabindex=${this.disabled ? -1 : 0}
          @mousedown="${this.toggleActive}"
          @wheel="${this.onWheel}"
          @dblclick="${this.onDblClick}"
          @keydown="${this.onKeyDown}"
        >
          ${this.skin.render({ value: this.normalizedValue, active: this.touching })}
        </div>
        ${this.renderReadout()}
        ${this.labelPosition !== "left" ? html`<span class="label">${this.label}</span>` : ""}
      </div>
    `;
  }

  static get styles() {
    return css`
      :host {
        user-select: none;
        outline: none;
      }

      :host([disabled]) .knob-skin-wrapper {
        opacity: 0.4;
        cursor: default;
      }

      :host([disabled]) .knob-svg {
        cursor: default;
      }

      :host([disabled]) .label {
        opacity: 0.5;
      }

      .knob-wrapper {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        max-width: calc(var(--knob-size, 100px) * var(--density));
      }

      .knob-wrapper.label-left {
        flex-direction: row;
        align-items: center;
        gap: 0.4em;
        max-width: none;
      }

      .knob-skin-wrapper {
        display: flex;
        align-items: center;
        justify-content: center;
        outline: none;
        border-radius: 50%;
      }

      /* Keyboard focus only — a mouse grab never draws the ring. */
      .knob-skin-wrapper:focus-visible {
        outline: 1px solid var(--control-focus-ring);
        outline-offset: 2px;
      }

      .knob-svg {
        height: calc(var(--knob-size, 100px) * var(--density));
        width: calc(var(--knob-size, 100px) * var(--density));
        cursor: ns-resize;
        outline: 1px solid var(--learn-outline-color, transparent);
        outline-offset: 2px;
        border-radius: 50%;
      }

      /* The live readout: LCD-grammar status, floated clear of the knob so
       * it never shifts the layout. Click it to type (U7). */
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

      .label-left .value-bubble {
        left: auto;
        right: 0;
        transform: none;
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

      .label {
        font-size: var(--control-label-font-size);
        color: var(--control-label-color);
        display: flex;
        justify-content: center;
        margin-top: var(--knob-label-gap, -5px);
      }

      .label-left .label {
        margin-top: 0;
      }
    `;
  }
}
