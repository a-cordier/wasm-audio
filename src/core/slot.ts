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
  /** Effects only (item 30): the feeder channel key this effect is INSERTED
   * on (a slot id, or `slot:voice` for a separate out) — in series on that
   * feeder's signal, no bus, no return strip. Absent = SEND (the loop).
   * Routing, not chrome — travels with presets, like `feeds`. */
  insert?: string;

  children?: SlotConfig[];
}

export function createLeafSlot(
  id: string,
  name: string,
  pluginId: string,
  options: Partial<Pick<SlotConfig, "inputDevice" | "midiChannel" | "outputChannel" | "collapsed" | "sync" | "hwPort" | "hwChannel" | "feeds" | "insert">> = {}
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

/**
 * A mixer's LOCAL MASTER as an insert key (`slot-1:master`): the chain on
 * the console's own mix, before it leaves the device — ahead of, and
 * separate from, the chain its strip on a parent console carries
 * (`slot-1`). Same key grammar as an aux voice, so it pins, cascades and
 * persists like any strip's inserts.
 */
export function masterKey(slotId: string): string {
  return `${slotId}:master`;
}

/** The device an insert key (`slot-3`, `slot-3:kick`) belongs to. */
export function insertHostId(key: string): string {
  return key.split(":")[0];
}

/**
 * Inserts live with their device: every effect whose `insert` names a
 * strip of a mounted device sits right after that device on the desk, in
 * the inserts' existing relative order (desk order IS chain order). Pure —
 * returns fresh rows. An insert never hosts inserts of its own (it has no
 * strip); a damaged file that says otherwise leaves the slot where it is.
 */
export function pinInserts(rows: SlotConfig[]): SlotConfig[] {
  const leaves = rows.flatMap((row) => row.children ?? []);
  const byId = new Map(leaves.map((slot) => [slot.id, slot]));
  const hostOf = (slot: SlotConfig): string | null => {
    if (!slot.insert) return null;
    const host = insertHostId(slot.insert);
    return host !== slot.id && byId.has(host) ? host : null;
  };
  const pinnedTo = (slot: SlotConfig): string | null => {
    const host = hostOf(slot);
    return host !== null && hostOf(byId.get(host)!) === null ? host : null;
  };
  const pinned = new Map<string, SlotConfig[]>();
  for (const slot of leaves) {
    const host = pinnedTo(slot);
    if (host === null) continue;
    const list = pinned.get(host);
    if (list) list.push(slot);
    else pinned.set(host, [slot]);
  }
  return rows.map((row) => ({
    ...row,
    children: (row.children ?? [])
      .filter((slot) => pinnedTo(slot) === null)
      .flatMap((slot) => [slot, ...(pinned.get(slot.id) ?? [])]),
  }));
}
