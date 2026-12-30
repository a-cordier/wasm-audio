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
import { css } from "lit";

/** What the control panels of the roll share: zones, steppers, buttons.
 * Each panel adds its own zone tint and layout on top. */
export const panelStyles = css`
  :host {
    display: block;
    container-type: inline-size;
    --control-label-color: var(--light-secondary);
    --knob-size: 26px;
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: 0.4em;
  }

  .line {
    display: flex;
    align-items: stretch;
    gap: 0.4em;
    flex-wrap: wrap;
  }

  .panel {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.6em;
    padding: 0.5em 0.6em;
    background: var(--zone-color, var(--rollmops-panel-color));
    border-radius: 0.4rem;
    flex-wrap: wrap;
  }

  .grow {
    flex: 1 1 auto;
  }

  .stepper,
  .pair {
    display: flex;
    align-items: center;
    gap: 0.3em;
  }

  .lcd-row {
    display: flex;
    align-items: center;
    gap: 0.2em;
    --lcd-screen-width: 3.2em;
    outline: 1px solid var(--learn-outline-color, transparent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .ctrl-label {
    font-size: var(--control-label-font-size);
    color: var(--light-secondary);
  }

  .inc-btn {
    width: calc(20px * var(--density));
    height: calc(20px * var(--density));
    border: 1px solid var(--light-secondary);
    border-radius: 3px;
    background: var(--dark-secondary);
    color: var(--lighter);
    font-size: 0.8em;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }

  .toggle-btn {
    padding: 0.25em 0.4em;
    border: 1px solid var(--light-secondary);
    border-radius: 3px;
    background: var(--dark-secondary);
    color: var(--lighter);
    font-size: 0.65em;
    cursor: pointer;
    transition: background var(--ui-transition-time);
  }

  .inc-btn:hover:not(:disabled),
  .toggle-btn:hover:not(:disabled):not(.active) {
    background: var(--medium);
  }

  .toggle-btn.active {
    background: var(--rollmops-accent);
    color: var(--darker);
    border-color: var(--rollmops-accent);
  }

  /* Ghosted: no effect in the current mode, kept in place. */
  .ghosted {
    opacity: 0.45;
  }

  .inc-btn:disabled,
  .toggle-btn:disabled {
    cursor: default;
  }

  .inc-btn:disabled,
  :not(.ghosted) > .toggle-btn:disabled {
    opacity: 0.4;
  }

  .ghosted .inc-btn:disabled {
    opacity: 1;
  }
`;
