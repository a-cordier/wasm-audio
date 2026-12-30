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
import { html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { UnisonEvent } from "../../../types/routing-event";
import {
  UnisonState,
  createVoiceState,
  UNISON_MAX_VOICES,
  UNISON_MAX_CENTS,
} from "../../../types/voice";
import { ControlID } from "../../../../../control/types";
import { SynthPanel } from "../../../../../components/common/synth-panel";
import { pressableStyles } from "../../../../../components/common/controls/pressable-styles";

import "../../../../../components/common/lcd/lcd-element";

// Control defaults (U7: double-click resets to them) come from the
// instrument's default voice state — the no-arg factory IS the default patch.
const DEFAULTS = createVoiceState();

// The engine's detune taper (voice-kernel.h): squared, so most of the throw
// sits in the first few cents. The readout and typed entry speak cents.
const detuneCents = (raw: number) => (raw / 127) ** 2 * UNISON_MAX_CENTS;
const formatDetune = (raw: number) => `±${detuneCents(raw).toFixed(1)} ct`;
const parseDetune = (text: string) => {
  const cents = Number.parseFloat(text.replace(",", ".").replace(/[^0-9.]/g, ""));
  if (Number.isNaN(cents)) return null;
  return 127 * Math.sqrt(Math.min(UNISON_MAX_CENTS, Math.max(0, cents)) / UNISON_MAX_CENTS);
};
const formatSpread = (raw: number) => `${Math.round((raw / 127) * 100)}%`;
const parseSpread = (text: string) => {
  const percent = Number.parseFloat(text.replace(",", "."));
  if (Number.isNaN(percent)) return null;
  return (Math.min(100, Math.max(0, percent)) / 100) * 127;
};

@customElement("unison-element")
export class Unison extends SynthPanel {
  @property({ type: Object })
  state: UnisonState;

  private step(direction: number) {
    const voices = this.state.voices.value as number;
    const next = Math.max(1, Math.min(UNISON_MAX_VOICES, voices + direction));
    if (next !== voices) this.dispatchChange(UnisonEvent.VOICES, next);
  }

  render() {
    const voices = this.state.voices.value as number;
    const off = voices <= 1;
    // Conditional relevance: with one copy there is nothing to detune or
    // to fan out — the knobs stay in place and ghost.
    const idle = off ? "Needs a stack — step the voices above OFF" : "";

    return html`
      <panel-wrapper-element label=${this.label}>
        <div class="unison-controls">
          <div class="stepper" title="Copies of the oscillators stacked on every note">
            <button class="inc-btn" ?disabled=${off} @click=${() => this.step(-1)}>-</button>
            <lcd-element .text=${off ? "OFF" : String(voices)}></lcd-element>
            <button class="inc-btn" ?disabled=${voices >= UNISON_MAX_VOICES}
              @click=${() => this.step(1)}>+</button>
          </div>
          <div class="knob-control">
            <control-learn-wrapper controlID=${ControlID.UNISON_DETUNE}>
              <knob-element label="detune"
                .value=${this.state.detune.value as number}
                .defaultValue=${DEFAULTS.unison.detune.value}
                .format=${formatDetune}
                .parse=${parseDetune}
                ?disabled=${off}
                title=${idle}
                @change=${(e: CustomEvent) => this.dispatchChange(UnisonEvent.DETUNE, e.detail.value)}
              ></knob-element>
            </control-learn-wrapper>
          </div>
          <div class="knob-control">
            <control-learn-wrapper controlID=${ControlID.UNISON_SPREAD}>
              <knob-element label="stereo"
                .value=${this.state.spread.value as number}
                .defaultValue=${DEFAULTS.unison.spread.value}
                .format=${formatSpread}
                .parse=${parseSpread}
                ?disabled=${off}
                title=${idle}
                @change=${(e: CustomEvent) => this.dispatchChange(UnisonEvent.SPREAD, e.detail.value)}
              ></knob-element>
            </control-learn-wrapper>
          </div>
        </div>
      </panel-wrapper-element>
    `;
  }

  static get styles() {
    return [pressableStyles, css`
      :host {
        /* The stack is part of the voice: it shares the Voice panel's tint. */
        --panel-wrapper-background-color: var(--oscillator-mix-panel-color);
        --knob-size: var(--control-size-sm, 30px);
        container-type: inline-size;
      }

      .unison-controls {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: space-evenly;
        gap: 0.3em;
        width: 100%;
        min-height: 94px;
      }

      .stepper {
        display: flex;
        align-items: center;
        gap: 1px;
        /* Three characters ("OFF") plus the screen's own padding; the
           screen scales this with --density, so the buttons do too. */
        --lcd-screen-width: var(--unison-lcd-width, 36px);
        --lcd-font-size: 9px;
      }

      .inc-btn {
        width: calc(13px * var(--density));
        height: calc(19px * var(--density));
        padding: 0;
        font-size: 0.55em;
        font-weight: 700;
        background: var(--dark-secondary);
        color: var(--light-secondary);
        border: 1px solid var(--medium);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        transition: background 0.15s, color 0.15s;
      }

      /* Conditional relevance: ghost in place, never drop from the layout. */
      .inc-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }

      .knob-control {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
      }

      @container (max-width: 4.2em) {
        :host { --knob-size: 25px; }
      }
    `];
  }
}
