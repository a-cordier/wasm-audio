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
import type { Plugin } from "../../../core/types";
import { ControlID } from "../../../control/types";
import { TapeController } from "../tape-controller";
import { TapeState, createTapeState } from "../types/tape-state";
import { TapeEvent } from "../types/tape-event";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";

/**
 * The tape panel: three zones tinted by function (the camaïeu), seven
 * MIDI-learnable knobs. 100% wet by design — the mix lives on the mixer
 * strips (per-channel SEND = amount, this device's own strip = return
 * level).
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createTapeState();

@customElement("tape-element")
export class TapeElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private deck: TapeState["deck"] | null = null;

  /** The dry/wet blend, and whether routing has the device inserted (MIX
   * ghosts on a SEND loop — the controller keeps the gate). */
  @state()
  private blend: TapeState["blend"] | null = null;

  @state()
  private inserted = false;

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private get controller(): TapeController {
    return this.plugin as TapeController;
  }

  // Stable handler identity — symmetric add/remove, as everywhere.
  private onDeck = (e: Event) => { this.deck = { ...(e as CustomEvent).detail }; };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.deck = this.controller.getState().deck;
    this.controller.addEventListener(TapeEvent.DECK, this.onDeck);
    this.blend = this.controller.getState().blend;
    this.inserted = this.controller.inserted;
    this.controller.addEventListener(TapeEvent.BLEND, this.onBlend);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(TapeEvent.DECK, this.onDeck);
    this.controller.removeEventListener(TapeEvent.BLEND, this.onBlend);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  render() {
    if (!this.deck) return html``;
    return html`
      <div class="effect">
        <div class="zone motor">
          <label class="zone-label">MOTOR</label>
          <div class="knobs">
            ${this.knob("WOW", ControlID.TAPE_WOW, this.deck.wow.value, DEFAULTS.deck.wow.value, (v) => this.controller.setWow(v))}
            ${this.knob("FLUTTER", ControlID.TAPE_FLUTTER, this.deck.flutter.value, DEFAULTS.deck.flutter.value, (v) => this.controller.setFlutter(v))}
          </div>
        </div>
        <div class="zone sampler">
          <label class="zone-label">SAMPLER</label>
          <div class="knobs">
            ${this.knob("RATE", ControlID.TAPE_RATE, this.deck.rate.value, DEFAULTS.deck.rate.value, (v) => this.controller.setRate(v))}
            ${this.knob("CRUSH", ControlID.TAPE_CRUSH, this.deck.crush.value, DEFAULTS.deck.crush.value, (v) => this.controller.setCrush(v))}
          </div>
        </div>
        <div class="zone head">
          <label class="zone-label">HEAD</label>
          <div class="knobs">
            ${this.knob("SAT", ControlID.TAPE_SAT, this.deck.sat.value, DEFAULTS.deck.sat.value, (v) => this.controller.setSat(v))}
            ${this.knob("AGE", ControlID.TAPE_AGE, this.deck.age.value, DEFAULTS.deck.age.value, (v) => this.controller.setAge(v))}
            ${this.knob("HISS", ControlID.TAPE_HISS, this.deck.hiss.value, DEFAULTS.deck.hiss.value, (v) => this.controller.setHiss(v))}
          </div>
        </div>
        ${renderInsertZone({
          controlID: ControlID.TAPE_MIX,
          value: this.blend?.mix.value ?? DEFAULTS.blend.mix.value,
          defaultValue: DEFAULTS.blend.mix.value,
          inserted: this.inserted,
          onChange: (v) => { this.controller.setMix(v); this.notifyChanged(); },
        })}
      </div>
    `;
  }

  private knob(label: string, controlID: ControlID, value: number, defaultValue: number, onChange: (v: number) => void) {
    return html`
      <control-learn-wrapper .controlID=${controlID}>
        <knob-element
          .value=${value}
          .range=${{ min: 0, max: 127 }}
          .step=${1}
          .label=${label}
          .defaultValue=${defaultValue}
          @change=${(e: CustomEvent) => { onChange(e.detail.value); this.notifyChanged(); }}
        ></knob-element>
      </control-learn-wrapper>
    `;
  }

  static styles = [css`
    :host {
      display: block;
      /* One Pantone accent per device; tints the controls. */
      --control-cursor-color: var(--tape-accent);
      --control-label-color: var(--light-secondary);
    }

    .effect {
      display: flex;
      justify-content: center;
      gap: 0.6em;
      background: var(--main-panel-color);
      border-radius: 0 0 0.5rem 0.5rem;
      padding: 1em;
      box-sizing: border-box;
    }

    /* Neutral charcoal zones, nudged toward the function — the camaïeu. */
    .zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
      padding: 0.7em 1.2em;
      border-radius: 0.4rem;
    }

    .zone.motor {
      background: var(--tape-motor-panel-color);
    }

    .zone.sampler {
      background: var(--tape-sampler-panel-color);
    }

    .zone.head {
      background: var(--tape-head-panel-color);
    }

    .zone-label {
      align-self: flex-start;
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .knobs {
      display: flex;
      gap: 0.8em;
      --knob-size: 30px;
      --control-label-font-size: 0.62em;
      --knob-label-gap: var(--knob-label-gap-loose);
    }
  `, insertZoneStyles];
}
