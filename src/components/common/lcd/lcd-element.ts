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

@customElement("lcd-element")
export class LCD extends LitElement {
  @property({ type: String })
  public text;

  render() {
    return html`
      <div class="lcd">
        <span class="lcd-text">${this.text}</span>
      </div>
    `;
  }

  static get styles() {
    return css`
      :host {
        display: block;
        height: 100%;
        /* Never exceed the host container: keeps the screen (and its side
           borders) inside clipping ancestors instead of being cropped away. */
        max-width: 100%;
      }

      .lcd {
        width: calc(var(--lcd-screen-width, 120px) * var(--density));
        max-width: 100%;
        height: 100%;
        box-sizing: border-box;

        display: flex;
        align-items: center;
        justify-content: center;

        border: 1px solid gray;

        background-color: var(--lcd-screen-background, darkslategray);
        border-color: var(--lcd-screen-border-color);
        /* Square by default. A device opts into rounded corners by setting
           --lcd-screen-border-radius at its own root (poly-ticks sets 4px);
           the device-slot chrome and other instruments stay square. */
        border-radius: var(--lcd-screen-border-radius, 0);

        /* Scales with the screen: fixed padding would eat the shrunken
           width from inside and clip the text at low density. */
        padding: calc(4px * var(--density)) calc(6px * var(--density));
      }

      .lcd-text {
        font-family: "Silkscreen", monospace;
        font-size: calc(var(--lcd-font-size, 10px) * var(--density));
        color: var(--lcd-text-color);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: clip;
        letter-spacing: calc(0.5px * var(--density));
      }
    `;
  }
}
