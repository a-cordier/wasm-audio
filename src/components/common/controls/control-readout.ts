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

/**
 * U9 — the central control readout (the U7 hand-over's parked sketch): one
 * hardware display in fixed chrome showing the LAST touched continuous
 * control. Knobs and faders publish {label, text, source} on every user
 * gesture; the transport strip's readout LCD subscribes and keeps the last
 * entry, doubling as the click-to-type target (it writes back through the
 * source control's own parse, so units and clamping stay the control's).
 *
 * A singleton bus, volatile by design: what the hand touched is a moment,
 * not a setting — nothing here persists or dirties anything.
 */

/** What a publishing control must offer the readout's typed entry. */
export interface ReadoutSource extends EventTarget {
  /** Commit display-unit text exactly as the control's own inline entry
   * would; false = rejected (unparseable). */
  applyTypedText(text: string): boolean;
  readonly isConnected: boolean;
}

export interface ReadoutEntry {
  /** Where the control lives — the hosting device-slot's name (or a
   * declaring site's `readout-label`); null for chrome-level controls.
   * Kept apart from `name` so the display can shed the context first
   * when the glass runs out — the control's name never ellipsizes. */
  context: string | null;
  /** The control's own name, e.g. "CUTOFF" or "LEVEL". */
  name: string;
  /** The value as the control displays it (real units where known). */
  text: string;
  /** The live control, for typed write-back; may since have left the DOM. */
  source: ReadoutSource;
}

class ControlReadoutBus extends EventTarget {
  private entry: ReadoutEntry | null = null;

  get current(): ReadoutEntry | null {
    return this.entry;
  }

  publish(entry: ReadoutEntry): void {
    this.entry = entry;
    this.dispatchEvent(new CustomEvent("readout-changed"));
  }
}

export const controlReadout = new ControlReadoutBus();

/** The slot-name context a control publishes under: the hosting
 * device-slot's name, walked through the shadow tree like the learn
 * wrapper's scope — or nothing for chrome-level controls (MASTER/CLICK). */
export function findAncestorSlotName(el: Element): string | null {
  let node: Node | null = el;
  while (node) {
    const root = node.getRootNode();
    if (root instanceof ShadowRoot) {
      const host = root.host;
      if (host.tagName === "DEVICE-SLOT") {
        const name = (host as { config?: { name?: string } }).config?.name;
        if (name) return name;
      }
      node = host;
    } else {
      break;
    }
  }
  return null;
}
