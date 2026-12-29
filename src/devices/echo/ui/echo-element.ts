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
import { classMap } from "lit/directives/class-map.js";
import type { Plugin } from "../../../core/types";
import { ControlID } from "../../../control/types";
import { EchoController } from "../echo-controller";
import { EchoState, createEchoState } from "../types/echo-state";
import { EchoEvent } from "../types/echo-event";
import { DIVISIONS, stepDivision } from "../../../core/divisions";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";
import "../../../components/common/lcd/lcd-element";

/**
 * The echo panel: one zone — SYNC + DIV (the delay time on the master clock)
 * over three MIDI-learnable knobs. 100% wet by design —
 * the mix lives on the mixer strips (per-channel SEND = amount, this
 * device's own strip = return level).
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createEchoState();

@customElement("echo-element")
export class EchoElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private delay: EchoState["delay"] | null = null;

  /** The dry/wet blend, and whether routing has the device inserted (MIX
   * ghosts on a SEND loop — the controller keeps the gate). */
  @state()
  private blend: EchoState["blend"] | null = null;

  @state()
  private inserted = false;

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private get controller(): EchoController {
    return this.plugin as EchoController;
  }

  // Stable handler identity — symmetric add/remove, as everywhere.
  private onDelay = (e: Event) => { this.delay = { ...(e as CustomEvent).detail }; };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.delay = this.controller.getState().delay;
    this.controller.addEventListener(EchoEvent.DELAY, this.onDelay);
    this.blend = this.controller.getState().blend;
    this.inserted = this.controller.inserted;
    this.controller.addEventListener(EchoEvent.BLEND, this.onBlend);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(EchoEvent.DELAY, this.onDelay);
    this.controller.removeEventListener(EchoEvent.BLEND, this.onBlend);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  render() {
    if (!this.delay) return html``;
    const synced = this.delay.sync.value >= 64;
    const stepDiv = (delta: number) => {
      this.controller.setDiv(stepDivision(this.delay!.div.value, delta));
      this.notifyChanged();
    };
    return html`
      <div class="effect">
        <div class="zone">
          <label class="zone-label">DELAY</label>
          <div class="sync-row">
            <button
              class=${classMap({ "sync-btn": true, active: synced })}
              title="follow the master clock"
              @click=${() => { this.controller.setSync(synced ? 0 : 127); this.notifyChanged(); }}
            >SYNC</button>
            <div class="stepper" title=${synced ? "Delay time — follows the master tempo" : "Free time — SYNC hands the delay to the master clock"}>
              <label class="ctrl-label">DIV</label>
              <button class="inc-btn" ?disabled=${!synced} @click=${() => stepDiv(-1)}>-</button>
              <lcd-element .text=${DIVISIONS[this.delay.div.value]?.label ?? "?"}></lcd-element>
              <button class="inc-btn" ?disabled=${!synced} @click=${() => stepDiv(1)}>+</button>
            </div>
          </div>
          <div class="knobs">
            ${this.knob(
              "TIME",
              ControlID.ECHO_TIME,
              this.delay.time.value,
              DEFAULTS.delay.time.value,
              (v) => this.controller.setTime(v),
              synced,
              "Free delay time — the master clock sets it while SYNC is on"
            )}
            ${this.knob("FDBK", ControlID.ECHO_FEEDBACK, this.delay.feedback.value, DEFAULTS.delay.feedback.value, (v) => this.controller.setFeedback(v))}
            ${this.knob("TONE", ControlID.ECHO_TONE, this.delay.tone.value, DEFAULTS.delay.tone.value, (v) => this.controller.setTone(v))}
          </div>
        </div>
        ${renderInsertZone({
          controlID: ControlID.ECHO_MIX,
          value: this.blend?.mix.value ?? DEFAULTS.blend.mix.value,
          defaultValue: DEFAULTS.blend.mix.value,
          inserted: this.inserted,
          onChange: (v) => { this.controller.setMix(v); this.notifyChanged(); },
        })}
      </div>
    `;
  }

  private knob(
    label: string,
    controlID: ControlID,
    value: number,
    defaultValue: number,
    onChange: (v: number) => void,
    disabled = false,
    title = ""
  ) {
    return html`
      <control-learn-wrapper .controlID=${controlID}>
        <knob-element
          .value=${value}
          .range=${{ min: 0, max: 127 }}
          .step=${1}
          .label=${label}
          .defaultValue=${defaultValue}
          ?disabled=${disabled}
          title=${title}
          @change=${(e: CustomEvent) => { onChange(e.detail.value); this.notifyChanged(); }}
        ></knob-element>
      </control-learn-wrapper>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      /* One Pantone accent per device; tints the controls. */
      --control-cursor-color: var(--echo-accent);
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
      background: var(--echo-delay-panel-color);
    }

    .zone-label {
      align-self: flex-start;
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .sync-row {
      display: flex;
      align-items: center;
      gap: 0.6em;
      --control-label-font-size: 0.62em;
    }

    .sync-btn {
      padding: 0.35em 0.8em;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.62em;
      font-weight: bold;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }
    .sync-btn:hover { background: var(--medium); }
    .sync-btn.active {
      background: var(--echo-accent);
      border-color: var(--echo-accent);
      color: var(--darker);
    }

    .stepper {
      display: flex;
      align-items: center;
      gap: 0.3em;
      --lcd-screen-width: 2.6em;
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
    .inc-btn:hover { background: var(--medium); }
    /* Conditional relevance: DIV ghosts while the delay runs free. */
    .inc-btn:disabled {
      opacity: 0.35;
      cursor: default;
    }
    .inc-btn:disabled:hover { background: var(--dark-secondary); }

    .knobs {
      display: flex;
      gap: 0.8em;
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
    }
  `, insertZoneStyles];
}
