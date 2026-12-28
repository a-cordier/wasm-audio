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

import { html, css, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

import "./common/lcd/lcd-element";
import { themes, ThemeId } from "../theme/tokens.css";
import { DENSITY_STEPS } from "../theme/theme-controller";
import { pressableStyles } from "./common/controls/pressable-styles";

const THEME_IDS = Object.keys(themes) as ThemeId[];

/**
 * Workspace look chrome (UI-ROADMAP U2): THEME and SIZE steppers, docked in
 * the transport strip's global menu next to the presets. Both are ui chrome —
 * they persist on the session, never travel with presets, never dirty. Dumb
 * by design: daw-element owns the state and applies the effects (adopted
 * sheet swap, --density on the document root).
 */
@customElement("theme-bar")
export class ThemeBar extends LitElement {
  @property({ type: String }) theme: ThemeId = "dark";
  @property({ type: Number }) density = 1;

  private stepTheme(delta: number) {
    const index = THEME_IDS.indexOf(this.theme);
    const next = THEME_IDS[(index + delta + THEME_IDS.length) % THEME_IDS.length];
    this.dispatchEvent(new CustomEvent("theme-change", {
      detail: { theme: next }, bubbles: true, composed: true,
    }));
  }

  private stepDensity(delta: number) {
    const index = DENSITY_STEPS.findIndex((d) => Math.abs(d - this.density) < 1e-3);
    const at = index === -1 ? 0 : index;
    const next = DENSITY_STEPS[Math.max(0, Math.min(DENSITY_STEPS.length - 1, at + delta))];
    if (next === DENSITY_STEPS[at] && index !== -1) return;
    this.dispatchEvent(new CustomEvent("density-change", {
      detail: { density: next }, bubbles: true, composed: true,
    }));
  }

  render() {
    const densityIndex = DENSITY_STEPS.findIndex((d) => Math.abs(d - this.density) < 1e-3);
    return html`
      <div class="group" title="Workspace theme">
        <span class="label">THEME</span>
        <button class="inc-btn" @click=${() => this.stepTheme(-1)}>-</button>
        <lcd-element class="theme-lcd" .text=${this.theme.toUpperCase()}></lcd-element>
        <button class="inc-btn" @click=${() => this.stepTheme(1)}>+</button>
      </div>
      <div class="group" title="Workspace size — density of every zone">
        <span class="label">SIZE</span>
        <button
          class="inc-btn"
          ?disabled=${densityIndex >= DENSITY_STEPS.length - 1}
          @click=${() => this.stepDensity(1)}
        >-</button>
        <lcd-element class="size-lcd" .text=${String(Math.round(this.density * 100))}></lcd-element>
        <button
          class="inc-btn"
          ?disabled=${densityIndex <= 0}
          @click=${() => this.stepDensity(-1)}
        >+</button>
      </div>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: flex;
      align-items: center;
      gap: 14px;
      height: var(--preset-bar-height, 22px);
      --lcd-font-size: 11px;
    }

    .group {
      display: flex;
      align-items: center;
      gap: 4px;
      height: 100%;
      white-space: nowrap;
    }

    .label {
      margin-right: 3px;
      font-size: 0.55em;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: var(--text-dim);
      user-select: none;
      -webkit-user-select: none;
    }

    .theme-lcd { --lcd-screen-width: 52px; }
    .size-lcd { --lcd-screen-width: 40px; }

    lcd-element {
      height: 100%;
    }

    .inc-btn {
      height: 100%;
      padding: 0 8px;
      font-size: 0.6em;
      font-weight: 700;
      background: var(--dark-secondary);
      color: var(--lighter);
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      cursor: pointer;
      user-select: none;
      -webkit-user-select: none;
    }

    .inc-btn:disabled {
      opacity: var(--preset-ghost-opacity, 0.35);
      cursor: default;
    }
  `];
}

declare global {
  interface HTMLElementTagNameMap {
    "theme-bar": ThemeBar;
  }
}
