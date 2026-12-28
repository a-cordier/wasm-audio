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

import { TransportController } from "../midi/transport/transport-controller";
import { pressableStyles } from "./common/controls/pressable-styles";

import "./common/lcd/lcd-element";

const TAP_TIMEOUT_MS = 2000;
const TAP_AVERAGE = 4;
const BEATS_PER_BAR = 4;

/**
 * The master transport strip (the mother clock's face): PLAY/STOP, BPM, and
 * a bar.beat position readout in one thin full-width band pinned to the top
 * screen edge. The global menu (app presets…) docks on its right through
 * the "menu" slot. Devices follow it only when their slot's SYNC is on.
 */
@customElement("transport-bar")
export class TransportBar extends LitElement {
  @property({ attribute: false })
  transport?: TransportController;

  @property({ attribute: false })
  audioContext?: AudioContext;

  /** Connected MIDI input names — the SOURCE stepper's cycle after INT. */
  @property({ attribute: false })
  clockSources: string[] = [];

  /** Current clock source: an input name, or null = INT (internal clock). */
  @property({ attribute: false })
  clockSource: string | null = null;

  /** MIDI clock out: broadcast 0xF8/0xFA/0xFC to connected gear. */
  @property({ attribute: false })
  clockOut = false;

  /** Whether any MIDI output port exists — CLK ghosts without one. */
  @property({ attribute: false })
  hasOutputs = false;

  /** Hardware access state — the MIDI button lights when ready, ghosts when
   * the browser has no Web MIDI at all. */
  @property({ attribute: false })
  midiAccess: "off" | "ready" | "denied" | "unsupported" = "off";

  @state()
  private playing = false;

  @state()
  private bpm = 120;

  @state()
  private position = "1.1";

  private rafId = 0;
  private tapTimes: number[] = [];

  private onTransportState = (e: Event) => {
    this.playing = (e as CustomEvent).detail.playing;
    if (this.playing) this.startPositionLoop();
    else this.position = "1.1";
  };

  private onTransportTempo = (e: Event) => {
    this.bpm = (e as CustomEvent).detail.bpm;
  };

  private onVisibilityChange = () => {
    cancelAnimationFrame(this.rafId);
    if (!document.hidden && this.playing) this.startPositionLoop();
  };

  connectedCallback() {
    super.connectedCallback();
    if (this.transport) {
      this.transport.addEventListener("transport-state", this.onTransportState);
      this.transport.addEventListener("transport-tempo", this.onTransportTempo);
      this.playing = this.transport.isPlaying;
      this.bpm = this.transport.bpm;
    }
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.transport) {
      this.transport.removeEventListener("transport-state", this.onTransportState);
      this.transport.removeEventListener("transport-tempo", this.onTransportTempo);
    }
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    cancelAnimationFrame(this.rafId);
  }

  private startPositionLoop() {
    cancelAnimationFrame(this.rafId);
    const update = () => {
      if (!this.playing || !this.transport || !this.audioContext) return;
      const beats = Math.max(0, this.transport.beatsAt(this.audioContext.currentTime));
      const bar = Math.floor(beats / BEATS_PER_BAR) + 1;
      const beat = (Math.floor(beats) % BEATS_PER_BAR) + 1;
      const text = `${bar}.${beat}`;
      if (text !== this.position) this.position = text;
      this.rafId = requestAnimationFrame(update);
    };
    this.rafId = requestAnimationFrame(update);
  }

  private togglePlay() {
    if (!this.transport) return;
    if (this.transport.isPlaying) this.transport.stop();
    else this.transport.start();
  }

  private setBpm(bpm: number) {
    this.transport?.setBpm(bpm);
  }

  /** Following = an external source is chosen AND its port is present. */
  private get following(): boolean {
    return this.clockSource !== null && this.clockSources.includes(this.clockSource);
  }

  /** A stored source whose port vanished: shown ghosted, follower inert. */
  private get sourceMissing(): boolean {
    return this.clockSource !== null && !this.clockSources.includes(this.clockSource);
  }

  private stepSource(dir: 1 | -1) {
    // INT first, then every connected input. A vanished stored name is not
    // in the cycle: stepping away from it drops it.
    const cycle: (string | null)[] = [null, ...this.clockSources];
    const idx = this.clockSource === null ? 0 : cycle.indexOf(this.clockSource);
    const next = idx === -1
      ? dir === 1 ? cycle[cycle.length > 1 ? 1 : 0] : null
      : cycle[(idx + dir + cycle.length) % cycle.length];
    this.dispatchEvent(new CustomEvent("clock-source", {
      detail: { source: next },
      bubbles: true,
      composed: true,
    }));
  }

  private openMidiPanel = (e: Event) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.dispatchEvent(new CustomEvent("midi-panel", {
      detail: { rect },
      bubbles: true,
      composed: true,
    }));
  };

  private toggleClockOut = () => {
    this.dispatchEvent(new CustomEvent("clock-out", {
      detail: { enabled: !this.clockOut },
      bubbles: true,
      composed: true,
    }));
  };

  private onTap = () => {
    const now = performance.now();
    if (this.tapTimes.length > 0 && now - this.tapTimes[this.tapTimes.length - 1] > TAP_TIMEOUT_MS) {
      this.tapTimes = [];
    }
    this.tapTimes.push(now);
    if (this.tapTimes.length > TAP_AVERAGE + 1) this.tapTimes.shift();
    if (this.tapTimes.length >= 2) {
      const gaps = [];
      for (let i = 1; i < this.tapTimes.length; i++) {
        gaps.push(this.tapTimes[i] - this.tapTimes[i - 1]);
      }
      const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      this.setBpm(Math.round(60000 / avg));
    }
  };

  render() {
    return html`
      <div class="bar">
        <div class="side"></div>
        <div class="transport">
        <button
          class=${classMap({ "round-btn": true, active: this.playing })}
          title=${this.playing ? "Stop all synced devices" : "Start all synced devices"}
          @click=${this.togglePlay}
        >${this.playing ? "■" : "▶"}</button>
        <div class="bpm-group">
          <button
            class="inc-btn"
            ?disabled=${this.following}
            title=${this.following ? "following external clock" : ""}
            @click=${() => this.setBpm(this.bpm - 1)}
          >-</button>
          <lcd-element .text=${String(this.bpm)}></lcd-element>
          <button
            class="inc-btn"
            ?disabled=${this.following}
            title=${this.following ? "following external clock" : ""}
            @click=${() => this.setBpm(this.bpm + 1)}
          >+</button>
          <button
            class="tap-btn"
            ?disabled=${this.following}
            title=${this.following ? "following external clock" : "Tap tempo"}
            @click=${this.onTap}
          >TAP</button>
        </div>
        <div class="position">
          <lcd-element .text=${this.position}></lcd-element>
        </div>
        <div
          class=${classMap({ "source-group": true, ghost: this.sourceMissing })}
          title=${this.sourceMissing
            ? "device not connected"
            : "clock source — INT or an external MIDI clock"}
        >
          <button class="inc-btn" @click=${() => this.stepSource(-1)}>-</button>
          <lcd-element .text=${this.clockSource ?? "INT"}></lcd-element>
          <button class="inc-btn" @click=${() => this.stepSource(1)}>+</button>
        </div>
        <button
          class=${classMap({ "tap-btn": true, "clk-btn": true, active: this.clockOut && this.hasOutputs })}
          ?disabled=${!this.hasOutputs}
          title=${this.hasOutputs ? "send MIDI clock to connected gear" : "no MIDI outputs"}
          @click=${this.toggleClockOut}
        >CLK</button>
        <button
          class=${classMap({ "tap-btn": true, "clk-btn": true, active: this.midiAccess === "ready" })}
          ?disabled=${this.midiAccess === "unsupported"}
          title=${this.midiAccess === "unsupported" ? "Web MIDI not supported" : "MIDI ports — the patchbay"}
          @click=${this.openMidiPanel}
        >MIDI</button>
        </div>
        <div class="side menu"><slot name="menu"></slot></div>
      </div>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      width: 100%;
      border-bottom: 1px solid var(--medium);
      background: var(--transport-bar-bg);
      --lcd-screen-width: 46px;
      --lcd-font-size: 11px;
    }

    /* Transport centred; the global menu (presets…) docks right. The two
     * sides share the free space equally while the menu fits its half; a
     * narrower bar collapses the left spacer first, then wraps the menu
     * onto its own line — nothing ever leaves the viewport.
     * Height budget (U3): one row ≈ 38px, wrapped ≈ 62px — the strip is
     * chrome, the rack gets the rest. */
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
      padding: 4px 1em;
    }

    .side {
      flex: 1 1 0;
      min-width: 0;
    }

    .transport {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    /* The menu dock holds chrome groups (theme-bar, preset-bar, the OUTPUT
     * strip): the gap between groups must beat their internal stepper
     * gaps, or adjacent ghosted +/- buttons read as one run-on group. The
     * max-content BASIS keeps the whole menu wrapping onto its own line as
     * one unit; min-width 0 + its own wrap let the groups stack further on
     * windows narrower than the menu itself — chrome never leaves the
     * viewport. */
    .side.menu {
      display: flex;
      flex: 1 1 max-content;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 4px 26px;
      min-width: 0;
    }

    .round-btn {
      width: 26px;
      height: 26px;
      border-radius: 4px;
      border: 1px solid var(--light-secondary);
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.7em;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
    }

    .round-btn.active {
      background: var(--transport-active-color);
      color: var(--darker);
      border-color: var(--transport-active-color);
    }

    .bpm-group {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .inc-btn,
    .tap-btn {
      height: 22px;
      padding: 0 7px;
      font-size: 0.6em;
      font-weight: 700;
      background: var(--dark-secondary);
      color: var(--lighter);
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      cursor: pointer;
    }

    .inc-btn:disabled,
    .tap-btn:disabled {
      opacity: var(--transport-ghost-opacity, 0.35);
      cursor: default;
    }

    .position {
      --lcd-screen-width: 56px;
    }

    .source-group {
      display: flex;
      align-items: center;
      gap: 4px;
      --lcd-screen-width: var(--transport-source-lcd-width, 96px);
    }

    .source-group.ghost lcd-element {
      opacity: var(--transport-ghost-opacity, 0.35);
    }

    .clk-btn.active {
      background: var(--transport-active-color);
      color: var(--darker);
      border-color: var(--transport-active-color);
    }
  `];
}
