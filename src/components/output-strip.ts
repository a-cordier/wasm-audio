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

import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { OutputStage, DEFAULT_OUTPUT_GAIN, faderToGain, gainToFader } from "../mixer";
import { pressableStyles } from "./common/controls/pressable-styles";
import "./common/controls/knob-element";

/** GR LED threshold: light once the limiter actually bites. */
const GR_LIT_DB = -0.5;

/** Popover width — the anchor clamp keeps it on screen. */
const PANEL_WIDTH = 180;

/**
 * OUTPUT — the permanent output stage's face (item 29): what stays on the
 * transport strip is pure STATUS, the master meter and the limiter's GR
 * LED, closing the strip's right corner. The level controls live one
 * gesture behind it: the status cluster is a button, and clicking it pops
 * the MASTER / CLICK knobs (the patchbay popover idiom — anchored to its
 * button, work only while open, outside click / Escape closes). Fixed
 * chrome like the transport itself: never scrolled away (the access-safe
 * rule's heir), no device, no sends, no EQ, no automation addresses.
 * Levels keep the desk fader law and persist on the session's mixer
 * block, exactly as the retired board's bus strips did.
 */
@customElement("output-strip")
export class OutputStrip extends LitElement {
  @property({ attribute: false })
  output?: OutputStage;

  @state() private masterLevel = 0;

  @state() private gainReduction = 0;

  @state() private renderTick = 0;

  /** The popover's clamped anchor — null = closed (the picker idiom). */
  @state() private panelAnchor: { x: number; top: number; bottom: number } | null = null;

  private rafId = 0;

  private onVisibilityChange = () => {
    cancelAnimationFrame(this.rafId);
    if (!document.hidden) this.startMetering();
  };

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (!document.hidden) this.startMetering();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    cancelAnimationFrame(this.rafId);
    this.removePanelListeners();
  }

  private startMetering() {
    const update = () => {
      const output = this.output;
      if (output) {
        const [l, r] = output.getMasterMeterLevel();
        const level = Math.max(l, r);
        if (level !== this.masterLevel) this.masterLevel = level;
        const gr = output.getLimiterReduction();
        if (gr !== this.gainReduction) this.gainReduction = gr;
      }
      this.rafId = requestAnimationFrame(update);
    };
    this.rafId = requestAnimationFrame(update);
  }

  // --- The popover (the patchbay idiom: outside click / Escape / resize /
  // scroll close it; its listeners live only while it is open) ---

  private closePanel = () => {
    if (this.panelAnchor === null) return;
    this.panelAnchor = null;
    this.removePanelListeners();
  };

  private onDocumentPointerDown = (e: PointerEvent) => {
    if (!e.composedPath().includes(this)) this.closePanel();
  };

  private onDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.closePanel();
  };

  private addPanelListeners() {
    document.addEventListener("pointerdown", this.onDocumentPointerDown);
    document.addEventListener("keydown", this.onDocumentKeyDown);
    window.addEventListener("resize", this.closePanel);
    document.addEventListener("scroll", this.closePanel, true);
  }

  private removePanelListeners() {
    document.removeEventListener("pointerdown", this.onDocumentPointerDown);
    document.removeEventListener("keydown", this.onDocumentKeyDown);
    window.removeEventListener("resize", this.closePanel);
    document.removeEventListener("scroll", this.closePanel, true);
  }

  private onStatusClick(e: MouseEvent) {
    if (this.panelAnchor !== null) {
      this.closePanel();
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const half = PANEL_WIDTH / 2 + 8;
    this.panelAnchor = {
      x: Math.max(half, Math.min(window.innerWidth - half, rect.left + rect.width / 2)),
      top: rect.top,
      bottom: rect.bottom,
    };
    this.addPanelListeners();
  }

  // Level edits land on the stage, then bubble a composed "change" so the
  // shell snapshots the session (master/click persist on its mixer block).
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    this.renderTick++;
  }

  private onMasterKnob = (e: CustomEvent) => {
    this.output?.setMasterGain(faderToGain(e.detail.value));
    this.notifyChanged();
  };

  private onClickKnob = (e: CustomEvent) => {
    this.output?.setClickGain(faderToGain(e.detail.value));
    this.notifyChanged();
  };

  private dbDisplay(gain: number): string {
    if (gain <= 0) return "-∞";
    const db = 20 * Math.log10(gain);
    return db >= 0.05 ? `+${db.toFixed(1)}` : db.toFixed(1);
  }

  /** Level-knob readout (U7): throw -> dB through the desk law. */
  private throwDb = (v: number) => `${this.dbDisplay(faderToGain(v))} dB`;

  /** Typed entry: dB -> throw ("-inf"/"-∞" is all the way down). */
  private parseDb = (text: string): number | null => {
    const cleaned = text.replace(/db/i, "").trim();
    if (cleaned === "-∞" || /-inf/i.test(cleaned)) return 0;
    const db = Number.parseFloat(cleaned.replace(",", "."));
    if (Number.isNaN(db)) return null;
    return gainToFader(Math.pow(10, db / 20));
  };

  private renderPanel() {
    const output = this.output;
    const anchor = this.panelAnchor;
    if (!output || !anchor) return nothing;
    const openUp = anchor.top > window.innerHeight / 2;
    const style = openUp
      ? `left: ${anchor.x}px; top: ${anchor.top}px; transform: translate(-50%, calc(-100% - 8px))`
      : `left: ${anchor.x}px; top: ${anchor.bottom + 8}px; transform: translateX(-50%)`;
    return html`
      <div class="panel" style=${style}>
        <div class="panel-title">OUTPUT</div>
        <div class="row" title="master level">
          <span class="row-label">MASTER</span>
          <knob-element
            .range=${{ min: 0, max: 1 }}
            .step=${0.01}
            .value=${gainToFader(output.masterGain)}
            .defaultValue=${gainToFader(DEFAULT_OUTPUT_GAIN)}
            .format=${this.throwDb}
            .parse=${this.parseDb}
            @change=${this.onMasterKnob}
          ></knob-element>
          <span class="db">${this.dbDisplay(output.masterGain)} dB</span>
        </div>
        <div class="row" title="metronome bus level">
          <span class="row-label">CLICK</span>
          <knob-element
            .range=${{ min: 0, max: 1 }}
            .step=${0.01}
            .value=${gainToFader(output.clickGain)}
            .defaultValue=${gainToFader(DEFAULT_OUTPUT_GAIN)}
            .format=${this.throwDb}
            .parse=${this.parseDb}
            @change=${this.onClickKnob}
          ></knob-element>
          <span class="db">${this.dbDisplay(output.clickGain)} dB</span>
        </div>
      </div>
    `;
  }

  render() {
    const output = this.output;
    if (!output) return nothing;
    return html`
      <button
        class=${classMap({ status: true, active: this.panelAnchor !== null })}
        title="output — master ${this.dbDisplay(output.masterGain)} dB, click ${this.dbDisplay(output.clickGain)} dB"
        @click=${this.onStatusClick}
      >
        <span class="meter">
          <span class="meter-fill" style="transform: scaleX(${Math.min(1, this.masterLevel)})"></span>
        </span>
        <span
          class=${classMap({ "gr-led": true, lit: this.gainReduction < GR_LIT_DB })}
          title="limiter gain reduction"
        ></span>
      </button>
      ${this.renderPanel()}
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      user-select: none;
    }

    /* The status cluster is a transport-strip button (the CLK/MIDI chrome
     * look): meter + GR LED inside, the level popover behind it. */
    .status {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 22px;
      padding: 0 7px;
      background: var(--dark-secondary);
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      cursor: pointer;
    }

    .status.active {
      border-color: var(--transport-active-color);
    }

    /* U9: the pill is a button in all but tag — it answers like one (the
     * shared sheet only reaches <button>s). */
    .status:hover {
      filter: brightness(var(--pressable-hover-brightness));
    }

    .status:active {
      filter: brightness(var(--pressable-active-brightness));
      transform: translateY(0.5px);
    }

    .meter {
      display: block;
      width: calc(64px * var(--density));
      height: 6px;
      border-radius: 2px;
      background: var(--mixer-meter-bg);
      overflow: hidden;
    }

    .meter-fill {
      display: block;
      width: 100%;
      height: 100%;
      transform-origin: left;
      background: linear-gradient(
        to right,
        var(--mixer-meter-green) 0 60%,
        var(--mixer-meter-yellow) 80%,
        var(--mixer-meter-red) 100%
      );
    }

    .gr-led {
      width: 8px;
      height: 8px;
      flex: none;
      border-radius: 50%;
      background: var(--mixer-meter-bg);
      border: 1px solid var(--mixer-btn-bg);
      box-sizing: border-box;
    }

    .gr-led.lit {
      background: var(--mixer-limiter-led);
      border-color: var(--mixer-limiter-led);
      box-shadow: 0 0 4px var(--mixer-limiter-led);
    }

    /* The popover: the patchbay panel's chrome. */
    .panel {
      position: fixed;
      width: 180px;
      padding: 8px;
      box-sizing: border-box;
      background: var(--browser-rail-bg);
      border: 1px solid var(--browser-rail-border);
      border-radius: 6px;
      box-shadow: 0 8px 24px var(--shadow-color);
      z-index: 10;
      --knob-size: 26px;
      --control-cursor-color: var(--mixer-fader-thumb);
    }

    .panel-title {
      font-size: 0.6em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--browser-rail-label-color);
      padding: 0 4px 6px;
    }

    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 3px 4px;
    }

    .row-label {
      flex: 1;
      font-size: 0.55em;
      font-weight: 600;
      color: var(--light-secondary);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .db {
      width: 52px;
      text-align: right;
      font-family: "Space Mono", monospace;
      font-size: 8px;
      color: var(--mixer-db-color);
      white-space: nowrap;
    }
  `];
}
