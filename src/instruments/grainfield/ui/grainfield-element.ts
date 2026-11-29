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
import { customElement, property, state, query } from "lit/decorators.js";
import type { Plugin } from "../../../core/types";
import { ControlID } from "../../../control/types";
import { GrainfieldController, WaveformPeaks } from "../grainfield-controller";
import { GrainfieldState } from "../types/grainfield-state";
import { GrainfieldEvent, SampleStatus } from "../types/grainfield-event";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import "../../../components/common/lcd/lcd-element";
import "./waveform-element";

// UI twin of the processor's SIZE map (10..500 ms exp) — only for sizing
// the waveform's window band, never an audio-path value.
const sizeSeconds = (raw: number) => 0.01 * Math.pow(50, raw / 127);

/**
 * GRAINFIELD panel. Zones SAMPLE · GRAIN · FIELD · AMP. The LCD is the
 * sample slot's status display (name / NO SAMPLE / MISSING / TOO BIG);
 * LOAD is the gesture that opens the picker (the preset-bar IMPORT idiom).
 */
@customElement("grainfield-element")
export class GrainfieldElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private grain: GrainfieldState["grain"] | null = null;

  @state()
  private field: GrainfieldState["field"] | null = null;

  @state()
  private amp: GrainfieldState["amp"] | null = null;

  @state()
  private sampleStatus: SampleStatus = "empty";

  @state()
  private sampleName = "";

  @state()
  private peaks: WaveformPeaks | null = null;

  @state()
  private sampleDuration = 0;

  @query(".file-input")
  private fileInput?: HTMLInputElement;

  private get controller(): GrainfieldController {
    return this.plugin as GrainfieldController;
  }

  private onGrain = (e: Event) => { this.grain = { ...(e as CustomEvent).detail }; };
  private onField = (e: Event) => { this.field = { ...(e as CustomEvent).detail }; };
  private onAmp = (e: Event) => { this.amp = { ...(e as CustomEvent).detail }; };
  private onSample = (e: Event) => {
    const d = (e as CustomEvent).detail;
    this.sampleStatus = d.status;
    this.sampleName = d.name ?? "";
    this.peaks = d.peaks ?? null;
    this.sampleDuration = d.duration ?? 0;
  };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    const s = this.controller.getState();
    this.grain = s.grain;
    this.field = s.field;
    this.amp = s.amp;
    this.sampleStatus = this.controller.sampleStatus;
    this.sampleName = s.sample.name;
    this.peaks = this.controller.peaks;
    this.sampleDuration = this.controller.sampleDuration;
    this.controller.addEventListener(GrainfieldEvent.GRAIN, this.onGrain);
    this.controller.addEventListener(GrainfieldEvent.FIELD, this.onField);
    this.controller.addEventListener(GrainfieldEvent.AMP, this.onAmp);
    this.controller.addEventListener(GrainfieldEvent.SAMPLE, this.onSample);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.removeEventListener(GrainfieldEvent.GRAIN, this.onGrain);
    this.controller.removeEventListener(GrainfieldEvent.FIELD, this.onField);
    this.controller.removeEventListener(GrainfieldEvent.AMP, this.onAmp);
    this.controller.removeEventListener(GrainfieldEvent.SAMPLE, this.onSample);
  }

  private get lcdText(): string {
    switch (this.sampleStatus) {
      case "empty": return "NO SAMPLE";
      case "loading": return "WAIT";
      case "missing": return "MISSING";
      case "too-big": return "TOO BIG";
      case "error": return "ERROR";
      case "ready": {
        const base = this.sampleName.replace(/\.[^.]+$/, "");
        return (base || "SAMPLE").toUpperCase();
      }
    }
  }

  private async onFilePick(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    await this.controller.loadSampleFile(file);
    // Bubbling change: the shell debounces a session save on it.
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  private onWaveformPosition(e: CustomEvent) {
    this.controller.setPosition(e.detail.value);
  }

  render() {
    if (!this.grain || !this.field || !this.amp) return html``;
    const windowFrac =
      this.sampleDuration > 0 ? Math.min(1, sizeSeconds(this.grain.size.value) / this.sampleDuration) : 0;
    return html`
      <div class="synth">
        <div class="zone sample">
          <div class="sample-row">
            <label class="zone-label">SAMPLE</label>
            <button class="name-btn load-btn" title="load an audio file" @click=${() => this.fileInput?.click()}>
              LOAD
            </button>
            <lcd-element .text=${this.lcdText}></lcd-element>
            <input class="file-input" type="file" accept="audio/*" @change=${this.onFilePick} />
          </div>
          <grainfield-waveform
            .peaks=${this.peaks}
            .position=${this.field.position.value}
            .windowFrac=${windowFrac}
            @position-change=${this.onWaveformPosition}
          ></grainfield-waveform>
        </div>

        <div class="zone grain">
          <label class="zone-label">GRAIN</label>
          <div class="knobs">
            ${this.knob("SIZE", ControlID.GF_SIZE, this.grain.size.value, (v) => this.controller.setSize(v))}
            ${this.knob("DENS", ControlID.GF_DENSITY, this.grain.density.value, (v) => this.controller.setDensity(v))}
            ${this.knob("JITTER", ControlID.GF_JITTER, this.grain.jitter.value, (v) => this.controller.setJitter(v))}
            ${this.knob("REV", ControlID.GF_REVERSE, this.grain.reverse.value, (v) => this.controller.setReverse(v))}
          </div>
        </div>

        <div class="zone field">
          <label class="zone-label">FIELD</label>
          <div class="knobs">
            ${this.knob("POS", ControlID.GF_POSITION, this.field.position.value, (v) => this.controller.setPosition(v))}
            ${this.knob("SCAN", ControlID.GF_SCAN, this.field.scan.value, (v) => this.controller.setScan(v))}
            ${this.knob("SPREAD", ControlID.GF_SPREAD, this.field.spread.value, (v) => this.controller.setSpread(v))}
            ${this.knob("PITCH", ControlID.GF_PITCH, this.field.pitch.value, (v) => this.controller.setPitch(v))}
          </div>
        </div>

        <div class="zone amp">
          <label class="zone-label">AMP</label>
          <div class="knobs">
            ${this.knob("ATK", ControlID.GF_ATTACK, this.amp.attack.value, (v) => this.controller.setAttack(v))}
            ${this.knob("DEC", ControlID.GF_DECAY, this.amp.decay.value, (v) => this.controller.setDecay(v))}
            ${this.knob("SUS", ControlID.GF_SUSTAIN, this.amp.sustain.value, (v) => this.controller.setSustain(v))}
            ${this.knob("REL", ControlID.GF_RELEASE, this.amp.release.value, (v) => this.controller.setRelease(v))}
            ${this.knob("LVL", ControlID.GF_LEVEL, this.amp.level.value, (v) => this.controller.setLevel(v))}
          </div>
        </div>
      </div>
    `;
  }

  private knob(label: string, controlID: ControlID, value: number, onChange: (v: number) => void) {
    return html`
      <control-learn-wrapper .controlID=${controlID}>
        <knob-element
          .value=${value}
          .range=${{ min: 0, max: 127 }}
          .step=${1}
          .label=${label}
          @change=${(e: CustomEvent) => onChange(e.detail.value)}
        ></knob-element>
      </control-learn-wrapper>
    `;
  }

  static styles = css`
    :host {
      display: block;
      --control-cursor-color: var(--grainfield-accent, #a8c686);
      --control-label-color: var(--light-secondary);
    }

    .synth {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.5em;
      background: var(--main-panel-color);
      border-radius: 0 0 0.5rem 0.5rem;
      padding: 1em;
      box-sizing: border-box;
    }

    .zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
      padding: 0.7em 0.8em;
      border-radius: 0.4rem;
    }
    .zone.sample {
      background: var(--grainfield-sample-panel-color, #2d312e);
      grid-column: 1 / -1;
      align-items: stretch;
    }
    .zone.grain { background: var(--grainfield-grain-panel-color, #2f2f33); }
    .zone.field { background: var(--grainfield-field-panel-color, #32302e); }
    .zone.amp {
      background: var(--grainfield-amp-panel-color, #302e32);
      grid-column: 1 / -1;
      flex-direction: row;
      justify-content: space-between;
      flex-wrap: wrap;
    }
    .zone.amp .zone-label { align-self: center; }

    .zone-label {
      align-self: flex-start;
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .sample-row {
      display: flex;
      align-items: center;
      gap: 0.6em;
      --lcd-screen-width: 9em;
    }
    .sample-row .zone-label { align-self: center; margin-right: auto; }

    .name-btn {
      padding: 0.35em 0.9em;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.62em;
      font-weight: bold;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }
    .name-btn:hover { background: var(--medium); }

    .file-input { display: none; }

    .knobs {
      display: flex;
      gap: 0.8em;
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
    }
  `;
}
