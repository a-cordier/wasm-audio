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
import { customElement, property } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { ChangeDetail } from "../../../../types/events";
import { KEY_NAMES, QUALITY_NAMES, SCALE_NAMES } from "../../../dischord/chords";
import { DEFAULT_CONFIG, EmitOrder, Voicing } from "../../types";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";
import { panelStyles } from "./panel-styles";
import "../../../../components/common/lcd/lcd-element";

export const enum HarmonyEvent {
  KEY = "key",
  SCALE = "scale",
  SNAP = "snap",
  BRUSH = "brush",
  QUALITY = "quality",
  VOICES = "voices",
  VOICING = "voicing",
  ORDER = "order",
}

/** What a press on the roll does. Volatile: never persisted. */
export const enum Brush {
  NOTE = 0,
  CHORD = 1,
  CHANCE = 2,
}

const BRUSHES = [
  { brush: Brush.NOTE, name: "NOTE", title: "Note brush: press to place, drag to lengthen, click a note to remove it" },
  { brush: Brush.CHORD, name: "CHORD", title: "Chord brush: press to stamp a chord on that root, drag to lengthen" },
  { brush: Brush.CHANCE, name: "CHNC", title: "Chance brush: click a note to cycle its odds of firing (100 → 75 → 50 → 25)" },
];

/** VOICES 3/4/5 in musician's words. */
const VOICES_NAMES: Record<number, string> = { 3: "TRI", 4: "7TH", 5: "9TH" };

@customElement("rollmops-harmony-panel")
export class RollmopsHarmonyPanel extends LitElement {
  /** Key root, 0 = C .. 11 = B. */
  @property({ type: Number })
  keyRoot = DEFAULT_CONFIG.key;

  /** Index into SCALE_NAMES. */
  @property({ type: Number })
  scale = DEFAULT_CONFIG.scale;

  @property({ type: Boolean })
  snap = DEFAULT_CONFIG.snap;

  @property({ type: Number })
  brush: number = Brush.NOTE;

  /** Index into QUALITY_NAMES, 0 = DIA. */
  @property({ type: Number })
  quality = 0;

  /** Diatonic stack height, 3-5. */
  @property({ type: Number })
  voices = DEFAULT_CONFIG.voices;

  @property({ type: Number })
  voicing: number = DEFAULT_CONFIG.voicing;

  @property({ type: Number })
  order: number = DEFAULT_CONFIG.order;

  render() {
    const chordGhost = this.brush === Brush.CHORD ? "" : "applies to the CHORD brush";
    const voicesGhost = chordGhost || (this.quality === 0 ? "" : "applies to QUAL DIA — other qualities set their own notes");
    return html`
      <div class="rows">
        <div class="line">
          <div class="panel">
            ${this.stepper("KEY", KEY_NAMES[this.keyRoot] ?? "C", HarmonyEvent.KEY, this.keyRoot)}
            ${this.stepper("SCALE", SCALE_NAMES[this.scale] ?? "MAJ", HarmonyEvent.SCALE, this.scale)}
            <button
              class=${classMap({ "toggle-btn": true, active: this.snap })}
              title="Snap drawn, moved and recorded pitches to the scale"
              @click=${() => this.emit(HarmonyEvent.SNAP, this.snap ? 0 : 1)}
            >
              SNAP
            </button>
          </div>
          <div class="panel grow brushes">
            ${BRUSHES.map(
              ({ brush, name, title }) => html`
                <button
                  class=${classMap({ "toggle-btn": true, active: this.brush === brush })}
                  title=${title}
                  @click=${() => this.emit(HarmonyEvent.BRUSH, brush)}
                >
                  ${name}
                </button>
              `
            )}
          </div>
        </div>
        <div class="line">
          <div class="panel grow">
            ${this.stepper("QUAL", QUALITY_NAMES[this.quality] ?? "DIA", HarmonyEvent.QUALITY, this.quality, chordGhost)}
            ${this.stepper("VOICES", VOICES_NAMES[this.voices] ?? "TRI", HarmonyEvent.VOICES, this.voices, voicesGhost)}
            <div
              class=${classMap({ pair: true, ghosted: chordGhost !== "" })}
              title=${chordGhost || "Chord voicing: literal root position, or the inversion that moves least from the previous chord"}
            >
              ${this.choice("ROOT", HarmonyEvent.VOICING, Voicing.ROOT, this.voicing, chordGhost !== "")}
              ${this.choice("SMOOTH", HarmonyEvent.VOICING, Voicing.SMOOTH, this.voicing, chordGhost !== "")}
            </div>
            <div
              class="pair"
              title="Note-emission order — a mono target plays the last note: LEAD = top voice, BASS = lowest"
            >
              ${this.choice("LEAD", HarmonyEvent.ORDER, EmitOrder.LEAD, this.order)}
              ${this.choice("BASS", HarmonyEvent.ORDER, EmitOrder.BASS, this.order)}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /** Label + [-] value [+]; a ghost reason disables it and says why. */
  private stepper(label: string, text: string, event: HarmonyEvent, value: number, ghost = "") {
    const off = ghost !== "";
    return html`
      <div class=${classMap({ stepper: true, ghosted: off })} title=${ghost}>
        <label class="ctrl-label">${label}</label>
        <div class="lcd-row">
          <button class="inc-btn" ?disabled=${off} @click=${() => this.emit(event, value - 1)}>-</button>
          <lcd-element .text=${text}></lcd-element>
          <button class="inc-btn" ?disabled=${off} @click=${() => this.emit(event, value + 1)}>+</button>
        </div>
      </div>
    `;
  }

  private choice(name: string, event: HarmonyEvent, value: number, current: number, off = false) {
    return html`
      <button
        class=${classMap({ "toggle-btn": true, active: current === value })}
        ?disabled=${off}
        @click=${() => this.emit(event, value)}
      >
        ${name}
      </button>
    `;
  }

  private emit(type: HarmonyEvent, value: number) {
    this.dispatchEvent(
      new CustomEvent<ChangeDetail<HarmonyEvent>>("change", {
        detail: { type, value },
        bubbles: true,
        composed: true,
      })
    );
  }

  static styles = [pressableStyles, panelStyles, css`
    :host {
      --zone-color: var(--rollmops-harmony-panel-color);
    }

    .brushes {
      flex-wrap: nowrap;
      gap: 0.3em;
    }

    /* The mode selector: name buttons sharing the width. */
    .brushes .toggle-btn {
      flex: 1 1 0;
      padding: 0.45em 0.4em;
      font-weight: bold;
      letter-spacing: 0.05em;
    }
  `];
}
