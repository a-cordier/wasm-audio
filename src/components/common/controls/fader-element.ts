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
import { controlReadout, findAncestorSlotName } from "./control-readout";
import type { FaderSkin } from "./skins/types";
import { faderChannelStripSkin } from "./skins/fader-channel-strip-skin";

// The fluency grammar's fine modifier (U7): Shift = 10x finer, everywhere.
const FINE_SHIFT = 0.1;
// Keyboard step on the 0..127 throw; Shift+arrow divides it by ten.
const KEY_STEP = 1;
// The own-echo window after a gesture: a programmatic `.value` set inside
// it is the panel echoing the gesture, not an external writer, so the
// flash stays quiet. (The U7 touch bubble was RETIRED on the owner's call
// once the central readout LCD landed, U9.)
const LINGER_MS = 1200;

// How long the external-write flash holds after the last write (U9) — a
// sustained automation sweep keeps re-arming it (same law as knob-element).
const FLASH_MS = 450;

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

  /** Overrides the central readout's CONTEXT ("DRUMS" for a strip…);
   * unset, the ancestor device-slot's name is the context. */
  @property({ type: String, attribute: "readout-label" })
  public readoutLabel?: string;

  @state() private touching = false;
  private lingering = false;

  // External-write flash (U9): a programmatic `.value` move (MIDI-learn,
  // strip automation) briefly rings the fader — same contract as the knob.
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

  // The flash hooks HERE, not on `change`: `change` fires only on user
  // gestures, and external writers land as silent `.value` sets — exactly
  // the ones to mark (see knob-element for the full law).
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
    this.gestureWrite = true;
    this.value = clamp({ min: 0, max: 127 }, value);
    this.dispatchEvent(
      new CustomEvent("change", { detail: { value: this.value } })
    );
    this.publishReadout();
  }

  /** Commit display-unit text through `parse` (or as a plain number) —
   * the central readout LCD's typed-entry path (U9). */
  public applyTypedText(text: string): boolean {
    const parsed = this.parse
      ? this.parse(text)
      : Number.parseFloat(text.replace(",", "."));
    if (parsed == null || Number.isNaN(parsed)) return false;
    this.updateValue(parsed);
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
    return String(Math.round(this.value));
  }

  updated() {
    this.gestureWrite = false;
  }

  render() {
    const normalizedValue = this.value / 127;
    return html`
      <div
        class=${classMap({ fader: true, "ext-flash": this.flashing })}
        tabindex="0"
        @mousedown="${this.toggleActive}"
        @wheel="${this.onWheel}"
        @dblclick="${this.onDblClick}"
        @keydown="${this.onKeyDown}"
      >
        ${this.skin.render({ value: normalizedValue, active: this.touching })}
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
        /* The external-write flash decays slowly; it strikes fast (below). */
        transition: box-shadow 0.35s ease-out;
      }

      /* U9: an external writer (MIDI-learn, strip automation) moved this
       * fader — ring it in the lit color so the eye catches it. */
      .fader.ext-flash .fader-svg {
        box-shadow: 0 0 0 2px var(--control-flash-color);
        transition: box-shadow 0.05s ease-in;
      }

      /* U9: touchable answers the hover — the shared pressable delta. */
      .fader:hover .fader-svg {
        filter: brightness(var(--pressable-hover-brightness));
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
