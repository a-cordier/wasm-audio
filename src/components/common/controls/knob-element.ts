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
import { LitElement, html, css, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { clamp } from "./clamp";
import type { KnobSkin } from "./skins/types";
import { knobDefaultSkin } from "./skins/knob-default-skin";
import { controlReadout, findAncestorSlotName } from "./control-readout";

const MIDI_RANGE = {
  min: 0,
  max: 127,
};

// The fluency grammar's modifiers (U7): Shift is THE fine-drag modifier
// (10x finer), everywhere; Alt keeps its historical 4x as a secondary.
const FINE_SHIFT = 0.1;
const FINE_ALT = 0.25;

// The window after a gesture in which a programmatic `.value` set is the
// panel's own echo of that gesture, not an external writer — the flash
// stays quiet inside it. (The U7 touch bubble that used to show here was
// RETIRED on the owner's call once the central readout LCD landed, U9.)
const LINGER_MS = 1200;

// How long the external-write flash holds after the last write (U9): long
// enough to catch the eye, short enough to read as an event — a sustained
// automation sweep keeps re-arming it, so a moving control stays marked.
const FLASH_MS = 450;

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

  /** Overrides the central readout's CONTEXT ("DRUMS" for a strip…);
   * unset, the ancestor device-slot's name is the context. */
  @property({ type: String, attribute: "readout-label" })
  public readoutLabel?: string;

  // touching = drag in progress (skin feedback); lingering = the own-echo
  // window after any gesture (see LINGER_MS).
  @state() private touching = false;
  private lingering = false;

  // External-write flash (U9): a programmatic `.value` move (MIDI-learn,
  // automation) briefly rings the knob so the eye catches what the hand
  // didn't do. Gesture writes set `gestureWrite` first, so they never flash.
  @state() private flashing = false;

  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  private gestureWrite = false;

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = null;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = null;
  }

  // The flash hooks HERE, not on `change`: knob-element fires `change` only
  // on user gestures, and external writers (controller setters, the
  // ParamDirectory) land as silent `.value` sets — exactly the ones to mark.
  // The first binding (mount/preset restore) is not an event: hasUpdated
  // gates it out; a write during the user's own gesture window stays quiet.
  protected willUpdate(changed: PropertyValues) {
    if (
      changed.has("value") &&
      this.hasUpdated &&
      !this.gestureWrite &&
      !this.touching &&
      !this.lingering
    ) {
      this.flashing = true;
      if (this.flashTimer) clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flashing = false;
        this.flashTimer = null;
      }, FLASH_MS);
    }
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
    if (this.disabled) return;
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
    this.gestureWrite = true;
    this.value = next;
    this.dispatchEvent(new CustomEvent("change", { detail: { value: next } }));
    this.publishReadout();
  }

  /** Commit display-unit text through `parse` (or as a plain number) —
   * the central readout LCD's typed-entry path (U9). */
  public applyTypedText(text: string): boolean {
    const parsed = this.parse
      ? this.parse(text)
      : Number.parseFloat(text.replace(",", "."));
    if (parsed == null || Number.isNaN(parsed)) return false;
    this.setFromGesture(parsed);
    this.linger();
    return true;
  }

  // Every gesture tells the central readout LCD it is the last-touched
  // control; context = ancestor device-slot name (or readout-label).
  private publishReadout() {
    controlReadout.publish({
      context: this.readoutLabel ?? findAncestorSlotName(this),
      name: this.label ?? "",
      text: this.displayText,
      source: this,
    });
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
    this.publishReadout();
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => {
      this.lingering = false;
      this.lingerTimer = null;
    }, LINGER_MS);
  }

  private get displayText(): string {
    if (this.format) return this.format(this.value);
    if (this.step >= 1) return String(Math.round(this.value));
    const decimals = Math.min(2, Math.max(1, Math.ceil(-Math.log10(this.step))));
    return this.value.toFixed(decimals);
  }

  updated() {
    this.gestureWrite = false;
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
          class=${classMap({ "knob-skin-wrapper": true, "ext-flash": this.flashing })}
          tabindex=${this.disabled ? -1 : 0}
          @mousedown="${this.toggleActive}"
          @wheel="${this.onWheel}"
          @dblclick="${this.onDblClick}"
          @keydown="${this.onKeyDown}"
        >
          ${this.skin.render({ value: this.normalizedValue, active: this.touching })}
        </div>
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
        /* The external-write flash decays slowly; it strikes fast (below). */
        transition: box-shadow 0.35s ease-out;
      }

      /* U9: an external writer (MIDI-learn, automation) moved this knob —
       * ring it in the lit color so the eye catches the machine's hand. */
      .knob-skin-wrapper.ext-flash {
        box-shadow: 0 0 0 2px var(--control-flash-color);
        transition: box-shadow 0.05s ease-in;
      }

      /* U9: touchable answers the hover — the same proportional delta every
       * pressable rides; ghosted knobs stay inert. */
      .knob-skin-wrapper:hover .knob-svg {
        filter: brightness(var(--pressable-hover-brightness));
      }

      :host([disabled]) .knob-skin-wrapper:hover .knob-svg {
        filter: none;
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

      .label {
        font-size: var(--control-label-font-size);
        color: var(--control-label-color);
        display: flex;
        justify-content: center;
        margin-top: var(--knob-label-gap, 2px);
      }

      .label-left .label {
        margin-top: 0;
      }
    `;
  }
}
