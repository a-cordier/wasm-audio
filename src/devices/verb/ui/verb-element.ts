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
import { VerbController } from "../verb-controller";
import { VerbState, createVerbState } from "../types/verb-state";
import { VerbEvent } from "../types/verb-event";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";

/**
 * The verb panel: one zone, three MIDI-learnable knobs. 100% wet by design —
 * the mix lives on the mixer strips (per-channel SEND = amount, this
 * device's own strip = return level).
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createVerbState();

@customElement("verb-element")
export class VerbElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private tank: VerbState["tank"] | null = null;

  /** The dry/wet blend, and whether routing has the device inserted (MIX
   * ghosts on a SEND loop — the controller keeps the gate). */
  @state()
  private blend: VerbState["blend"] | null = null;

  @state()
  private inserted = false;

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private get controller(): VerbController {
    return this.plugin as VerbController;
  }

  // Stable handler identity — symmetric add/remove, as everywhere.
  private onTank = (e: Event) => { this.tank = { ...(e as CustomEvent).detail }; };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.tank = this.controller.getState().tank;
    this.controller.addEventListener(VerbEvent.TANK, this.onTank);
    this.blend = this.controller.getState().blend;
    this.inserted = this.controller.inserted;
    this.controller.addEventListener(VerbEvent.BLEND, this.onBlend);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(VerbEvent.TANK, this.onTank);
    this.controller.removeEventListener(VerbEvent.BLEND, this.onBlend);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  render() {
    if (!this.tank) return html``;
    return html`
      <div class="effect">
        <div class="zone">
          <label class="zone-label">TANK</label>
          <div class="knobs">
            ${this.knob("SIZE", ControlID.VERB_SIZE, this.tank.size.value, DEFAULTS.tank.size.value, (v) => this.controller.setSize(v))}
            ${this.knob("DECAY", ControlID.VERB_DECAY, this.tank.decay.value, DEFAULTS.tank.decay.value, (v) => this.controller.setDecay(v))}
            ${this.knob("DAMP", ControlID.VERB_DAMP, this.tank.damp.value, DEFAULTS.tank.damp.value, (v) => this.controller.setDamp(v))}
          </div>
        </div>
        ${renderInsertZone({
          controlID: ControlID.VERB_MIX,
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
      --control-cursor-color: var(--verb-accent);
      --control-label-color: var(--light-secondary);
    }

    .effect {
      display: flex;
      justify-content: center;
      background: var(--main-panel-color);
      border-radius: 0 0 0.5rem 0.5rem;
      padding: 1em;
      box-sizing: border-box;
    }

    /* Neutral charcoal zone, nudged toward the device hue — the camaïeu. */
    .zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
      padding: 0.7em 1.2em;
      border-radius: 0.4rem;
      background: var(--verb-tank-panel-color);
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
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
    }
  `, insertZoneStyles];
}
