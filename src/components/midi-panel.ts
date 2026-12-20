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
import { LitElement, html, css, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

import type { Midi } from "../midi/api";
import type { AccessState } from "../midi/device/manager";
import type { PickerAnchor } from "./device-picker";
import "./common/lcd/lcd-element";

/** A port LED stays lit this long after its last message. */
const ACTIVITY_HOLD_MS = 150;

/**
 * The patchbay: the device-picker popover pattern (fixed position, host owns
 * the open state via `anchor`) listing every MIDI port with an activity LED
 * and a patch toggle. Access is gesture-driven — before the grant the panel
 * is one ENABLE button (the AUDIO IN idiom; DENIED + RETRY after a refusal).
 * Pure view: the shell answers `midi-enable` and
 * `port-toggle {kind, name, enabled}`; `panel-close` asks it to close.
 * The LED rAF loop runs ONLY while the panel is open (the meter discipline).
 */
@customElement("midi-panel")
export class MidiPanel extends LitElement {
  @property({ attribute: false })
  midi?: Midi;

  @property({ attribute: false })
  accessState: AccessState = "off";

  @property({ attribute: false })
  disabledInputs: Set<string> = new Set();

  @property({ attribute: false })
  disabledOutputs: Set<string> = new Set();

  @property({ attribute: false })
  anchor: PickerAnchor | null = null;

  /** Port ids with recent traffic — rAF-fed while open. */
  @state()
  private activeIds: Set<string> = new Set();

  private rafId = 0;
  private portChangeCleanup: (() => void) | null = null;

  private requestClose = () => {
    if (this.anchor === null) return;
    this.dispatchEvent(new CustomEvent("panel-close", { bubbles: true, composed: true }));
  };

  private onDocumentPointerDown = (e: PointerEvent) => {
    if (!e.composedPath().includes(this)) this.requestClose();
  };

  private onDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.requestClose();
  };

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("anchor")) {
      if (this.anchor !== null) {
        document.addEventListener("pointerdown", this.onDocumentPointerDown);
        document.addEventListener("keydown", this.onDocumentKeyDown);
        window.addEventListener("resize", this.requestClose);
        document.addEventListener("scroll", this.requestClose, true);
        this.startLedLoop();
      } else {
        this.removeDocumentListeners();
        this.stopLedLoop();
      }
    }
    if (changed.has("midi")) {
      this.portChangeCleanup?.();
      this.portChangeCleanup = this.midi
        ? this.midi.onPortChange(() => this.requestUpdate())
        : null;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeDocumentListeners();
    this.stopLedLoop();
    this.portChangeCleanup?.();
    this.portChangeCleanup = null;
  }

  private removeDocumentListeners() {
    document.removeEventListener("pointerdown", this.onDocumentPointerDown);
    document.removeEventListener("keydown", this.onDocumentKeyDown);
    window.removeEventListener("resize", this.requestClose);
    document.removeEventListener("scroll", this.requestClose, true);
  }

  private startLedLoop() {
    cancelAnimationFrame(this.rafId);
    const tick = () => {
      if (this.anchor === null) return;
      const now = performance.now();
      const next = new Set<string>();
      if (this.midi) {
        for (const port of this.midi.devices.inputs.values()) {
          if (now - port.lastActivity < ACTIVITY_HOLD_MS) next.add(port.id);
        }
        for (const port of this.midi.devices.outputs.values()) {
          if (now - port.lastActivity < ACTIVITY_HOLD_MS) next.add(port.id);
        }
      }
      // Only re-render on a change — the loop itself is just reads.
      if (next.size !== this.activeIds.size || [...next].some((id) => !this.activeIds.has(id))) {
        this.activeIds = next;
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLedLoop() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  private onEnable() {
    this.dispatchEvent(new CustomEvent("midi-enable", { bubbles: true, composed: true }));
  }

  private onToggle(kind: "input" | "output", name: string, enabled: boolean) {
    this.dispatchEvent(new CustomEvent("port-toggle", {
      detail: { kind, name, enabled },
      bubbles: true,
      composed: true,
    }));
  }

  private renderRows(kind: "input" | "output") {
    if (!this.midi) return nothing;
    const ports = kind === "input"
      ? [...this.midi.devices.inputs.values()]
      : [...this.midi.devices.outputs.values()];
    const disabled = kind === "input" ? this.disabledInputs : this.disabledOutputs;
    if (ports.length === 0) {
      return html`<div class="row none"><lcd-element .text=${"NONE"}></lcd-element></div>`;
    }
    return ports.map((port) => {
      const patched = !disabled.has(port.name);
      return html`
        <div class="row">
          <span class=${classMap({ led: true, lit: this.activeIds.has(port.id) })}></span>
          <span class=${classMap({ name: true, ghost: !patched })} title=${port.name}>${port.name}</span>
          <button
            class=${classMap({ "toggle-btn": true, active: patched })}
            title=${kind === "input" ? "feeds the main bus" : "available to HW out and clock"}
            @click=${() => this.onToggle(kind, port.name, !patched)}
          >ON</button>
        </div>
      `;
    });
  }

  render() {
    if (!this.anchor) return nothing;
    const openUp = this.anchor.top > window.innerHeight / 2;
    // Re-clamp for THIS panel's width (the anchor was clamped for the
    // device-picker's) so a strip-edge button never clips the popover.
    const half = 230 / 2 + 8;
    const x = Math.min(Math.max(this.anchor.x, half), window.innerWidth - half);
    const style = openUp
      ? `left: ${x}px; top: ${this.anchor.top}px; transform: translate(-50%, calc(-100% - 8px))`
      : `left: ${x}px; top: ${this.anchor.bottom + 8}px; transform: translateX(-50%)`;
    return html`
      <div class="panel" style=${style}>
        <div class="panel-title">MIDI</div>
        ${this.accessState === "ready"
          ? html`
              <div class="section-label">INPUTS</div>
              ${this.renderRows("input")}
              <div class="section-label">OUTPUTS</div>
              ${this.renderRows("output")}
            `
          : html`
              <div class="gate">
                <lcd-element .text=${this.accessState === "denied" ? "DENIED" : this.accessState === "unsupported" ? "NO MIDI" : "OFF"}></lcd-element>
                <button
                  class="name-btn"
                  ?disabled=${this.accessState === "unsupported"}
                  @click=${this.onEnable}
                >${this.accessState === "denied" ? "RETRY" : "ENABLE"}</button>
              </div>
            `}
      </div>
    `;
  }

  static styles = css`
    :host {
      display: contents;
    }

    .panel {
      position: fixed;
      width: var(--midi-panel-width, 230px);
      max-height: 60vh;
      overflow-y: auto;
      scrollbar-width: thin;
      padding: 8px;
      box-sizing: border-box;
      background: var(--browser-rail-bg, #181818);
      border: 1px solid var(--browser-rail-border, #2b3844);
      border-radius: 6px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      z-index: 10;
      --lcd-font-size: 10px;
    }

    .panel-title {
      font-size: 0.6em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--browser-rail-label-color, #e8eef2);
      padding: 0 4px 6px;
    }

    .section-label {
      font-size: 0.55em;
      font-weight: 600;
      letter-spacing: 0.08em;
      color: var(--light-secondary, #cbe2f3);
      padding: 6px 4px 2px;
    }

    .row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 3px 4px;
    }

    .row.none {
      justify-content: center;
      opacity: var(--transport-ghost-opacity, 0.35);
    }

    .led {
      width: 8px;
      height: 8px;
      flex: none;
      border-radius: 50%;
      background: var(--mixer-meter-bg, #0d1117);
      border: 1px solid var(--medium, #2b3844);
      box-sizing: border-box;
    }

    .led.lit {
      background: var(--lcd-led-on-color, #b4d455);
      border-color: var(--lcd-led-on-color, #b4d455);
      box-shadow: 0 0 4px var(--lcd-led-on-color, #b4d455);
    }

    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.65em;
      color: var(--lighter, #fff);
    }

    .name.ghost {
      opacity: var(--transport-ghost-opacity, 0.35);
    }

    .toggle-btn {
      flex: none;
      height: 18px;
      padding: 0 6px;
      font-size: 0.55em;
      font-weight: 700;
      background: var(--dark-secondary, #192734);
      color: var(--lighter, #fff);
      border: 1px solid var(--light-secondary, #cbe2f3);
      border-radius: 3px;
      cursor: pointer;
      opacity: var(--transport-ghost-opacity, 0.35);
    }

    .toggle-btn.active {
      opacity: 1;
      background: var(--transport-active-color, #b4d455);
      color: var(--darker, #15202b);
      border-color: var(--transport-active-color, #b4d455);
    }

    .gate {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 8px 4px;
      --lcd-screen-width: 72px;
    }

    .name-btn {
      height: 24px;
      padding: 0 10px;
      font-size: 0.6em;
      font-weight: 700;
      background: var(--dark-secondary, #192734);
      color: var(--lighter, #fff);
      border: 1px solid var(--light-secondary, #cbe2f3);
      border-radius: 3px;
      cursor: pointer;
    }

    .name-btn:disabled {
      opacity: var(--transport-ghost-opacity, 0.35);
      cursor: default;
    }
  `;
}
