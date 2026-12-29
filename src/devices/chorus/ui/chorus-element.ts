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
import { ChorusController } from "../chorus-controller";
import { ChorusState, VOICE_COUNTS, createChorusState } from "../types/chorus-state";
import { ChorusEvent } from "../types/chorus-event";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";
import "../../../components/common/lcd/lcd-element";

/**
 * The chorus panel: MODULATION (the original three knobs) and ENSEMBLE
 * (VOICES stepper + WANDER). 100% wet by design — the mix lives on the
 * mixer strips (per-channel SEND = amount, this device's own strip =
 * return level).
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createChorusState();

@customElement("chorus-element")
export class ChorusElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private mod: ChorusState["mod"] | null = null;

  /** The dry/wet blend, and whether routing has the device inserted (MIX
   * ghosts on a SEND loop — the controller keeps the gate). */
  @state()
  private blend: ChorusState["blend"] | null = null;

  @state()
  private inserted = false;

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private get controller(): ChorusController {
    return this.plugin as ChorusController;
  }

  // Stable handler identity — symmetric add/remove, as everywhere.
  private onMod = (e: Event) => { this.mod = { ...(e as CustomEvent).detail }; };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.mod = this.controller.getState().mod;
    this.controller.addEventListener(ChorusEvent.MOD, this.onMod);
    this.blend = this.controller.getState().blend;
    this.inserted = this.controller.inserted;
    this.controller.addEventListener(ChorusEvent.BLEND, this.onBlend);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(ChorusEvent.MOD, this.onMod);
    this.controller.removeEventListener(ChorusEvent.BLEND, this.onBlend);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  render() {
    if (!this.mod) return html``;
    const stepVoices = (delta: number) => {
      const counts = VOICE_COUNTS as readonly number[];
      const i = Math.max(0, Math.min(counts.length - 1, counts.indexOf(this.mod!.voices.value) + delta));
      this.controller.setVoices(counts[i]);
      this.notifyChanged();
    };
    return html`
      <div class="effect">
        <div class="zone">
          <label class="zone-label">MODULATION</label>
          <div class="knobs">
            ${this.knob("RATE", ControlID.CHORUS_RATE, this.mod.rate.value, DEFAULTS.mod.rate.value, (v) => this.controller.setRate(v))}
            ${this.knob("DEPTH", ControlID.CHORUS_DEPTH, this.mod.depth.value, DEFAULTS.mod.depth.value, (v) => this.controller.setDepth(v))}
            ${this.knob("SPREAD", ControlID.CHORUS_SPREAD, this.mod.spread.value, DEFAULTS.mod.spread.value, (v) => this.controller.setSpread(v))}
          </div>
        </div>
        <div class="zone ensemble">
          <label class="zone-label">ENSEMBLE</label>
          <div class="stepper" title="Doubling voices, fanned across the spread">
            <label class="ctrl-label">VOICES</label>
            <button class="inc-btn" @click=${() => stepVoices(-1)}>-</button>
            <lcd-element .text=${String(this.mod.voices.value)}></lcd-element>
            <button class="inc-btn" @click=${() => stepVoices(1)}>+</button>
          </div>
          <div class="knobs">
            ${this.knob("WANDER", ControlID.CHORUS_WANDER, this.mod.wander.value, DEFAULTS.mod.wander.value, (v) => this.controller.setWander(v))}
          </div>
        </div>
        ${renderInsertZone({
          controlID: ControlID.CHORUS_MIX,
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

  static styles = [pressableStyles, css`
    :host {
      display: block;
      /* One Pantone accent per device; tints the controls. */
      --control-cursor-color: var(--chorus-accent);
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

    /* Neutral charcoal zones, nudged toward the device hue — the camaïeu. */
    .zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
      padding: 0.7em 1.2em;
      border-radius: 0.4rem;
      background: var(--chorus-mod-panel-color);
    }

    .zone.ensemble {
      background: var(--chorus-ensemble-panel-color);
    }

    .stepper {
      display: flex;
      align-items: center;
      gap: 0.3em;
      --lcd-screen-width: 2.2em;
      --control-label-font-size: 0.62em;
    }

    .ctrl-label {
      font-size: var(--control-label-font-size);
      color: var(--light-secondary);
      margin-right: 0.2em;
    }

    .inc-btn {
      width: 20px;
      height: 20px;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.8em;
      cursor: pointer;
    }

    .inc-btn:hover {
      background: var(--medium);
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
