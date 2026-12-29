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
import { DIVISIONS, stepDivision } from "../../../core/divisions";
import { StutterController } from "../stutter-controller";
import { StutterState, createStutterState } from "../types/stutter-state";
import { StutterEvent } from "../types/stutter-event";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";
import "../../../components/common/lcd/lcd-element";

/**
 * The stutter panel: CLOCK (where on the grid, how often — with the burst
 * LED), BURST (what a burst does), PERFORM (the momentary TRIG). 100% wet —
 * the mix lives on the mixer strips. TRIG fires on pointerdown (the
 * drumlin-pad idiom) and never notifies a session change: a trigger isn't
 * a setting.
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createStutterState();

@customElement("stutter-element")
export class StutterElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private repeat: StutterState["repeat"] | null = null;

  @state()
  private bursting = false;

  /** The dry/wet blend, and whether routing has the device inserted (MIX
   * ghosts on a SEND loop — the controller keeps the gate). */
  @state()
  private blend: StutterState["blend"] | null = null;

  @state()
  private inserted = false;

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private get controller(): StutterController {
    return this.plugin as StutterController;
  }

  // Stable handler identities — symmetric add/remove, as everywhere.
  private onParams = (e: Event) => {
    this.repeat = { ...(e as CustomEvent).detail };
  };
  private onBurst = (e: Event) => {
    this.bursting = (e as CustomEvent).detail.on === true;
  };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.repeat = this.controller.getState().repeat;
    this.controller.addEventListener(StutterEvent.PARAMS, this.onParams);
    this.blend = this.controller.getState().blend;
    this.inserted = this.controller.inserted;
    this.controller.addEventListener(StutterEvent.BLEND, this.onBlend);
    this.controller.addEventListener(StutterEvent.BURST, this.onBurst);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(StutterEvent.PARAMS, this.onParams);
    this.controller.removeEventListener(StutterEvent.BLEND, this.onBlend);
    this.controller.removeEventListener(StutterEvent.BURST, this.onBurst);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  render() {
    if (!this.repeat) return html``;
    const stepDiv = (delta: number) => {
      this.controller.setDiv(stepDivision(this.repeat!.div.value, delta));
      this.notifyChanged();
    };
    const stepReps = (delta: number) => {
      this.controller.setReps(this.repeat!.reps.value + delta);
      this.notifyChanged();
    };
    return html`
      <div class="effect">
        <div class="zone clock">
          <div class="zone-head">
            <label class="zone-label">CLOCK</label>
            <span class=${classMap({ "burst-led": true, lit: this.bursting })}></span>
          </div>
          <div class="stepper" title="Grid division — a repeat may arm at every boundary">
            <label class="ctrl-label">DIV</label>
            <button class="inc-btn" @click=${() => stepDiv(-1)}>-</button>
            <lcd-element .text=${DIVISIONS[this.repeat.div.value]?.label ?? "?"}></lcd-element>
            <button class="inc-btn" @click=${() => stepDiv(1)}>+</button>
          </div>
          <div class="knobs">
            ${this.knob("CHANCE", ControlID.ST_CHANCE, this.repeat.chance.value, DEFAULTS.repeat.chance.value, (v) =>
              this.controller.setChance(v)
            )}
          </div>
        </div>
        <div class="zone burst">
          <label class="zone-label">BURST</label>
          <div class="stepper" title="Repeats per burst">
            <label class="ctrl-label">REPS</label>
            <button class="inc-btn" @click=${() => stepReps(-1)}>-</button>
            <lcd-element .text=${String(this.repeat.reps.value)}></lcd-element>
            <button class="inc-btn" @click=${() => stepReps(1)}>+</button>
          </div>
          <div class="knobs">
            ${this.knob("DECAY", ControlID.ST_DECAY, this.repeat.decay.value, DEFAULTS.repeat.decay.value, (v) => this.controller.setDecay(v))}
            ${this.knob("PITCH", ControlID.ST_PITCH, this.repeat.pitch.value, DEFAULTS.repeat.pitch.value, (v) => this.controller.setPitch(v))}
            ${this.knob("REV", ControlID.ST_REV, this.repeat.rev.value, DEFAULTS.repeat.rev.value, (v) => this.controller.setRev(v))}
          </div>
        </div>
        <div class="zone perform">
          <label class="zone-label">PERFORM</label>
          <control-learn-wrapper .controlID=${ControlID.ST_TRIG}>
            <button
              class="trig-btn"
              title="Seize the last division and repeat it now"
              @pointerdown=${() => this.controller.trigger()}
            >TRIG</button>
          </control-learn-wrapper>
        </div>
        ${renderInsertZone({
          controlID: ControlID.ST_MIX,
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
      --control-cursor-color: var(--stutter-accent);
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

    .zone.clock {
      background: var(--stutter-clock-panel-color);
    }

    .zone.burst {
      background: var(--stutter-burst-panel-color);
    }

    .zone.perform {
      background: var(--stutter-perform-panel-color);
      justify-content: flex-start;
    }

    .zone-head {
      align-self: stretch;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .zone-label {
      align-self: flex-start;
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    /* Burst activity LED — lit while a capture is repeating. */
    .burst-led {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--mixer-meter-bg);
      border: 1px solid var(--medium);
      box-sizing: border-box;
      transition: box-shadow 0.08s;
    }

    .burst-led.lit {
      background: var(--stutter-accent);
      border-color: var(--stutter-accent);
      box-shadow: 0 0 8px var(--stutter-accent);
    }

    .stepper {
      display: flex;
      align-items: center;
      gap: 0.3em;
      --lcd-screen-width: 2.6em;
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

    .knobs {
      display: flex;
      gap: 0.8em;
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
    }

    /* Momentary pad — fires on press (pointerdown), lights while held. */
    .trig-btn {
      flex: 1;
      min-height: 52px;
      min-width: 64px;
      border: 1px solid var(--stutter-accent);
      border-radius: 4px;
      background: var(--dark-secondary);
      color: var(--stutter-accent);
      font-size: 0.72em;
      font-weight: bold;
      letter-spacing: 0.1em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }

    .trig-btn:hover {
      background: var(--medium);
    }

    .trig-btn:active {
      background: var(--stutter-accent);
      color: var(--darker);
    }
  `, insertZoneStyles];
}
