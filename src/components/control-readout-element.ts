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
import { customElement, state, query } from "lit/decorators.js";

import { controlReadout } from "./common/controls/control-readout";

/**
 * U9 — the central control readout (the U7 hand-over's parked sketch): one
 * hardware display in the transport strip's menu (the OUTPUT pill's
 * neighborhood) showing the LAST touched continuous control — slot-name
 * context, control name, live value. Pure status chrome, nothing persists.
 *
 * It is also a typing target (the fluency grammar's click-to-type, one
 * gesture from fixed chrome): click the screen → inline entry, Enter
 * commits through the source control's own parse (units and clamping stay
 * the control's), Escape cancels, blur commits. A control that left the
 * rack since (eject, preset switch) makes the entry inert, not an error.
 */
@customElement("control-readout")
export class ControlReadout extends LitElement {
  @state() private editing = false;

  @query(".value-input")
  private valueInput?: HTMLInputElement;

  private focusEditing = false;

  private onReadoutChanged = () => {
    if (!this.editing) this.requestUpdate();
  };

  connectedCallback() {
    super.connectedCallback();
    controlReadout.addEventListener("readout-changed", this.onReadoutChanged);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    controlReadout.removeEventListener("readout-changed", this.onReadoutChanged);
  }

  private startEdit() {
    const entry = controlReadout.current;
    if (!entry || !entry.source.isConnected) return;
    this.editing = true;
    this.focusEditing = true;
  }

  updated() {
    if (this.focusEditing && this.valueInput) {
      this.focusEditing = false;
      this.valueInput.focus();
      this.valueInput.select();
    }
  }

  private commitEdit() {
    if (!this.editing) return;
    const text = this.valueInput?.value ?? "";
    this.editing = false;
    const entry = controlReadout.current;
    if (!entry || !entry.source.isConnected) return;
    entry.source.applyTypedText(text);
  }

  private cancelEdit() {
    this.editing = false;
  }

  // Typing happens INSIDE the chrome: no key may leak to an armed device's
  // document-level shortcuts (the U7 inline-entry law).
  private onInputKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Enter") this.commitEdit();
    else if (event.key === "Escape") this.cancelEdit();
  }

  private stopKey(event: KeyboardEvent) {
    event.stopPropagation();
  }

  render() {
    const entry = controlReadout.current;
    // Label left (ellipsized — context is expendable), value right (never
    // clipped — the value is the point); the edit state swaps the value
    // span for the input inside the same screen, so nothing moves.
    return html`
      <div
        class=${entry ? "readout" : "readout idle"}
        title=${entry ? "last touched control — click to type a value" : "shows the last touched control"}
        @click=${this.editing ? nothing : this.startEdit}
      >
        <div class="screen">
          ${entry
            ? html`
                ${entry.context ? html`<span class="screen-context">${entry.context}</span>` : nothing}
                <span class="screen-name">${entry.name}</span>
                ${this.editing
                  ? html`<input
                      class="value-input"
                      .value=${entry.text}
                      spellcheck="false"
                      @keydown=${this.onInputKeyDown}
                      @keyup=${this.stopKey}
                      @keypress=${this.stopKey}
                      @blur=${this.commitEdit}
                    />`
                  : html`<span class="screen-value">${entry.text}</span>`}
              `
            : html`<span class="screen-hint">TOUCH A CONTROL</span>`}
        </div>
      </div>
    `;
  }

  static styles = css`
    :host {
      display: block;
      /* The menu row's LCD size (transport/theme/preset all run 11px) —
       * anything smaller reads dull next to them. */
      --lcd-font-size: 11px;
    }

    .readout {
      height: 22px;
      cursor: text;
    }

    /* Nothing touched yet: no value to type into. */
    .readout.idle {
      cursor: default;
    }

    /* The LCD chrome (same tokens as lcd-element; the layout differs:
     * two spans, so a long context never eats the value). */
    .screen {
      display: flex;
      align-items: center;
      gap: calc(5px * var(--density));
      box-sizing: border-box;
      width: calc(var(--control-readout-width, 140px) * var(--density));
      max-width: 100%;
      height: 100%;
      padding: calc(4px * var(--density)) calc(6px * var(--density));
      border: 1px solid var(--lcd-screen-border-color);
      border-radius: var(--lcd-screen-border-radius, 0);
      background-color: var(--lcd-screen-background);
    }

    /* The row's LCDs all speak uppercase Silkscreen at full glow. When
     * the glass runs out the CONTEXT ellipsizes first (it dims a step for
     * hierarchy); the control's NAME and the value never give way. */
    .screen-context,
    .screen-name,
    .screen-value,
    .screen-hint,
    .value-input {
      font-family: "Silkscreen", monospace;
      font-size: calc(var(--lcd-font-size, 10px) * var(--density));
      letter-spacing: calc(0.5px * var(--density));
      text-transform: uppercase;
      color: var(--lcd-text-color);
      white-space: nowrap;
    }

    .screen-context {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0.7;
    }

    .screen-name {
      flex: none;
    }

    .screen-value {
      flex: none;
      margin-left: auto;
    }

    /* The empty state teaches the gesture, in the display's own voice —
     * lit like every other legend, never ghosted (a dark screen reads as
     * broken gear, not as an invitation). */
    .screen-hint {
      flex: 1;
      text-align: center;
      overflow: hidden;
    }

    .value-input {
      flex: 1 1 3ch;
      min-width: 3ch;
      text-align: right;
      background: transparent;
      border: none;
      outline: none;
      padding: 0;
    }
  `;
}
