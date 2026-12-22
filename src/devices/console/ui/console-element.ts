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
import type { Plugin } from "../../../core/types";
import { MAX_CHANNELS } from "../../../mixer";
import { ConsoleController } from "../console-controller";

import "../../../components/common/lcd/lcd-element";

/**
 * The console's rack panel — stage-2 minimal: the device is gear on the
 * desk, but its strips still render on the shared board dock (the desk
 * board is item 29 stage 3). An LCD states the channel load; the board's
 * console group carries the strips.
 */
@customElement("console-element")
export class ConsoleElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  private get controller(): ConsoleController {
    return this.plugin as ConsoleController;
  }

  private onChannelsChanged = () => this.requestUpdate();

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    this.controller.core.addEventListener("channels-changed", this.onChannelsChanged);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    this.controller.core.removeEventListener("channels-changed", this.onChannelsChanged);
  }

  render() {
    if (!this.plugin) return html``;
    const used = this.controller.core.channels.length;
    return html`
      <div class="console-panel">
        <div class="stepper" title="strips in use — the board carries them">
          <label class="ctrl-label">CH</label>
          <lcd-element .text=${`${used}/${MAX_CHANNELS}`}></lcd-element>
        </div>
      </div>
    `;
  }

  static styles = css`
    :host {
      display: block;
    }

    .console-panel {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.8em;
      padding: 1em 1.6em;
      background: var(--main-panel-color);
      border-top: 2px solid var(--console-accent);
    }

    .stepper {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      --lcd-screen-width: 48px;
      --lcd-font-size: 9px;
    }

    .ctrl-label {
      font-size: 0.55em;
      font-weight: 600;
      color: var(--light-secondary);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
  `;
}
