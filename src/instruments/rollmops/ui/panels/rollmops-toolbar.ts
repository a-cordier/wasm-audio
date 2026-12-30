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
import { ControlID } from "../../../../control/types";
import { ChangeDetail } from "../../../../types/events";
import { DEFAULT_CONFIG, MAX_STRUM_MS, SwitchMode, TransportState } from "../../types";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";
import { panelStyles } from "./panel-styles";
import "../../../../components/common/controls/knob-element";
import "../../../../components/common/controls/control-learn-wrapper";
import "../../../../components/common/lcd/lcd-element";

export const enum ToolbarEvent {
  PLAY_PAUSE = "play-pause",
  STOP = "stop",
  RECORD = "record",
  RECORD_MODE = "record-mode",
  BPM = "bpm",
  METRONOME = "metronome",
  SWITCH_MODE = "switch-mode",
  SWING = "swing",
  HUMAN = "human",
  STRUM = "strum",
}

/** Taps further apart than this start a new count. */
const TAP_TIMEOUT_MS = 2000;
/** Number of intervals averaged together. */
const TAP_AVERAGE = 4;

const SYNC_TITLE = "the master transport drives this device (SYNC on)";

@customElement("rollmops-toolbar")
export class RollmopsToolbar extends LitElement {
  @property({ type: Number })
  bpm = DEFAULT_CONFIG.bpm;

  @property({ type: Number })
  transport: number = TransportState.STOPPED;

  @property({ type: Boolean })
  recording = false;

  /** Live-record mode: true = overdub (the default), false = replace. */
  @property({ type: Boolean })
  dub = true;

  @property({ type: Boolean })
  metronome = false;

  @property({ type: Number })
  switchMode: number = DEFAULT_CONFIG.switchMode;

  @property({ type: Number })
  swing = DEFAULT_CONFIG.swing;

  @property({ type: Number })
  human = DEFAULT_CONFIG.human;

  /** Strum gap between raked notes, ms. */
  @property({ type: Number })
  strum = DEFAULT_CONFIG.strum;

  // Tempo follows the master transport; local BPM controls are ghosted.
  @property({ attribute: false })
  synced = false;

  private taps: number[] = [];

  render() {
    const playing = this.transport === TransportState.PLAYING;
    return html`
      <div class="rows">
        <div class="line">
          <div class="panel transport">
            <button
              class=${classMap({ "round-btn": true, active: playing })}
              title=${this.synced ? SYNC_TITLE : playing ? "Pause (Space)" : "Play (Space)"}
              ?disabled=${this.synced}
              @click=${() => this.emit(ToolbarEvent.PLAY_PAUSE, 0)}
            >
              ${playing ? "❚❚" : "▶"}
            </button>
            <button
              class="round-btn"
              title=${this.synced ? SYNC_TITLE : "Stop (Shift+Space)"}
              ?disabled=${this.transport === TransportState.STOPPED || this.synced}
              @click=${() => this.emit(ToolbarEvent.STOP, 0)}
            >
              ■
            </button>
            <button
              class=${classMap({ "round-btn": true, "rec-btn": true, active: this.recording })}
              title="Record (Enter)"
              @click=${() => this.emit(ToolbarEvent.RECORD, this.recording ? 0 : 1)}
            >
              ●
            </button>
            <button
              class=${classMap({ "toggle-btn": true, active: this.dub })}
              title=${this.dub
                ? "overdub — captured notes layer over the pattern"
                : "replace — while recording, the playhead erases the notes it passes"}
              @click=${() => this.emit(ToolbarEvent.RECORD_MODE, this.dub ? 0 : 1)}
            >
              DUB
            </button>
          </div>
          <div class="panel">
            <button
              class=${classMap({ "toggle-btn": true, active: this.metronome })}
              title="Metronome"
              @click=${() => this.emit(ToolbarEvent.METRONOME, this.metronome ? 0 : 1)}
            >
              CLICK
            </button>
          </div>
          <div
            class=${classMap({ panel: true, grow: true, ghosted: this.synced })}
            title=${this.synced ? "tempo follows the master transport (SYNC on)" : ""}
          >
            <control-learn-wrapper .controlID=${ControlID.ROLL_BPM}>
              <div class="lcd-row">
                <button class="inc-btn" ?disabled=${this.synced} @click=${() => this.setBpm(this.bpm - 1)}>-</button>
                <lcd-element .text=${String(Math.round(this.bpm))}></lcd-element>
                <button class="inc-btn" ?disabled=${this.synced} @click=${() => this.setBpm(this.bpm + 1)}>+</button>
              </div>
            </control-learn-wrapper>
            <button class="toggle-btn tap-btn" title="Tap tempo" ?disabled=${this.synced} @click=${this.onTap}>TAP</button>
            <button class="toggle-btn" title="Halve the tempo" ?disabled=${this.synced} @click=${() => this.setBpm(this.bpm / 2)}>÷2</button>
            <button class="toggle-btn" title="Double the tempo" ?disabled=${this.synced} @click=${() => this.setBpm(this.bpm * 2)}>×2</button>
          </div>
        </div>
        <div class="line">
          <div class="panel">
            <div class="pair">
              <button
                class=${classMap({ "toggle-btn": true, active: this.switchMode === SwitchMode.BAR })}
                title="Switch pattern at the next bar"
                @click=${() => this.emit(ToolbarEvent.SWITCH_MODE, SwitchMode.BAR)}
              >
                BAR
              </button>
              <button
                class=${classMap({ "toggle-btn": true, active: this.switchMode === SwitchMode.CYCLE })}
                title="Switch pattern at the end of the cycle"
                @click=${() => this.emit(ToolbarEvent.SWITCH_MODE, SwitchMode.CYCLE)}
              >
                CYCLE
              </button>
            </div>
          </div>
          <div class="panel grow feel">
            <control-learn-wrapper .controlID=${ControlID.ROLL_SWING}>
              <knob-element
                .value=${this.swing}
                .range=${{ min: 0, max: 100 }}
                .step=${1}
                .label=${"SWING"}
                .defaultValue=${DEFAULT_CONFIG.swing}
                label-position="left"
                title="Offbeat 16ths land late"
                @change=${(e: CustomEvent) => this.emit(ToolbarEvent.SWING, e.detail.value)}
              ></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ROLL_HUMAN}>
              <knob-element
                .value=${this.human}
                .range=${{ min: 0, max: 100 }}
                .step=${1}
                .label=${"HUMAN"}
                .defaultValue=${DEFAULT_CONFIG.human}
                label-position="left"
                title="Micro-timing: notes land a touch early or late"
                @change=${(e: CustomEvent) => this.emit(ToolbarEvent.HUMAN, e.detail.value)}
              ></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ROLL_STRUM}>
              <knob-element
                .value=${this.strum}
                .range=${{ min: 0, max: MAX_STRUM_MS }}
                .step=${1}
                .label=${"STRUM"}
                .defaultValue=${DEFAULT_CONFIG.strum}
                .format=${formatMs}
                .parse=${parseMs}
                label-position="left"
                title="Rake notes that start together: gap between them, in milliseconds"
                @change=${(e: CustomEvent) => this.emit(ToolbarEvent.STRUM, e.detail.value)}
              ></knob-element>
            </control-learn-wrapper>
          </div>
        </div>
      </div>
    `;
  }

  private setBpm(value: number) {
    this.emit(ToolbarEvent.BPM, Math.max(20, Math.min(300, Math.round(value))));
  }

  /**
   * Averages the gaps between the last few taps. A gap over TAP_TIMEOUT_MS
   * is treated as the start of a new count rather than a very slow tempo.
   */
  private onTap = () => {
    const now = performance.now();
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && now - last > TAP_TIMEOUT_MS) this.taps = [];

    this.taps.push(now);
    if (this.taps.length > TAP_AVERAGE + 1) this.taps.shift();
    if (this.taps.length < 2) return;

    this.setBpm((60000 * (this.taps.length - 1)) / (now - this.taps[0]));
  };

  private emit(type: ToolbarEvent, value: number) {
    this.dispatchEvent(
      new CustomEvent<ChangeDetail<ToolbarEvent>>("change", {
        detail: { type, value },
        bubbles: true,
        composed: true,
      })
    );
  }

  static styles = [pressableStyles, panelStyles, css`
    :host {
      --zone-color: var(--rollmops-transport-panel-color);
    }

    .transport {
      gap: 0.35em;
    }

    .feel {
      justify-content: space-evenly;
    }

    .tap-btn {
      min-width: 2.6em;
    }

    .round-btn {
      width: calc(28px * var(--density));
      height: calc(28px * var(--density));
      border-radius: 4px;
      border: 2px solid var(--light-secondary);
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.7em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      padding: 0;
    }

    .round-btn.active {
      background: var(--rollmops-accent);
      color: var(--darker);
    }

    .round-btn:disabled {
      opacity: 0.35;
      cursor: default;
    }

    .rec-btn.active {
      background: var(--rec-color);
      border-color: var(--rec-color);
    }
  `];
}

function formatMs(value: number): string {
  return `${Math.round(value)} ms`;
}

function parseMs(text: string): number | null {
  const value = Number.parseFloat(text.replace(",", "."));
  return Number.isNaN(value) ? null : value;
}
