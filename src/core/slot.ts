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

import { Channel } from "../midi/types";

export interface SlotConfig {
  id: string;
  name: string;
  mode: "leaf" | "branch";

  pluginId?: string;
  inputDevice?: string | "all" | "internal";
  midiChannel?: Channel | "omni";
  outputChannel?: Channel;
  /** Folded to its header strip; the device keeps running and stays wired. */
  collapsed?: boolean;
  /** Follows the master transport (child clock mode). */
  sync?: boolean;
  /** Hardware MIDI out: a named output port (null = OFF). Routing, not
   * chrome — it travels with presets and ghosts where the gear is absent. */
  hwPort?: string | null;
  /** The hardware channel the route rewrites onto (defaults to mirror the
   * slot's OUT channel the first time a port is picked). */
  hwChannel?: Channel;
  /** Which mixer this device's audio feeds (item 29): a mixer slot id,
   * null = OUT (straight to the output stage, raw), absent = the default
   * mixer (the first in desk order). Routing, not chrome — travels with
   * presets, like hwPort. */
  feeds?: string | null;

  children?: SlotConfig[];
}

export function createLeafSlot(
  id: string,
  name: string,
  pluginId: string,
  options: Partial<Pick<SlotConfig, "inputDevice" | "midiChannel" | "outputChannel" | "collapsed" | "sync" | "hwPort" | "hwChannel" | "feeds">> = {}
): SlotConfig {
  return {
    id,
    name,
    mode: "leaf",
    pluginId,
    inputDevice: options.inputDevice ?? "internal",
    midiChannel: options.midiChannel ?? "omni",
    outputChannel: options.outputChannel ?? (0 as Channel),
    ...options,
  };
}

export function createBranchSlot(id: string, name: string, children: SlotConfig[]): SlotConfig {
  return {
    id,
    name,
    mode: "branch",
    children,
  };
}

export function collectLeafSlots(slot: SlotConfig): SlotConfig[] {
  return slot.mode === "leaf" ? [slot] : (slot.children ?? []).flatMap(collectLeafSlots);
}
