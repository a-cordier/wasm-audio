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
import { html, css, nothing, TemplateResult } from "lit";
import type { ControlID } from "../../../control/types";

import "./knob-element";
import "./control-learn-wrapper";

/**
 * The BLEND zone an INSERTED effect's panel closes with (item 30): one MIX
 * knob, the device's dry/wet blend. One function on every effect, so one
 * template and one tint — panels drop it in after their own zones and
 * append `insertZoneStyles` to their sheet.
 *
 * Not conditional relevance: an effect is a SEND loop or a strip's insert
 * for its whole life (nothing flips), so on a loop — full wet, blend lives
 * on the strips' SEND knobs — the zone is simply not part of the panel.
 */
export interface InsertZoneOptions {
  controlID: ControlID;
  /** MIX, raw 0..127. */
  value: number;
  defaultValue: number;
  /** The device sits in series on a feeder (false = on its SEND loop). */
  inserted: boolean;
  onChange: (value: number) => void;
}

export function renderInsertZone(o: InsertZoneOptions): TemplateResult | typeof nothing {
  if (!o.inserted) return nothing;
  return html`
    <div class="zone insert">
      <label class="zone-label">BLEND</label>
      <div class="knobs">
        <control-learn-wrapper .controlID=${o.controlID}>
          <knob-element
            .value=${o.value}
            .range=${{ min: 0, max: 127 }}
            .step=${1}
            .label=${"MIX"}
            .defaultValue=${o.defaultValue}
            title="dry/wet blend"
            @change=${(e: CustomEvent) => o.onChange(e.detail.value)}
          ></knob-element>
        </control-learn-wrapper>
      </div>
    </div>
  `;
}

export const insertZoneStyles = css`
  /* Single-zone panels had no gap to give — an insert's panel has two zones. */
  .effect {
    gap: 0.6em;
  }

  /* Label up, knob down: MIX lands on the panel's shared knob baseline even
   * beside a zone with a stepper row above its knobs. */
  .zone.insert {
    justify-content: space-between;
    background: var(--effect-insert-panel-color);
  }
`;
