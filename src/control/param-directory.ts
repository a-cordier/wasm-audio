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

import { Plugin, Learnable, LearnableParam, isLearnable, CONTROL_MAP_CHANGED } from "../core/types";

/**
 * The automation address book: every mounted Learnable device, keyed by slot
 * id (an automatable address is the pair slotId + ControlID — the same
 * addresses MIDI-learn dispatches to). The shell feeds it on mount/unmount —
 * and the mixer engine feeds it per STRIP (ids "mix:<channelId>", item 25),
 * registered in addChannel and withdrawn in removeChannel, so strip
 * addresses live and die with routing, not with plugin mounts;
 * automation modules enumerate targets here and dispatch straight into
 * `plugin.handleControlChange`, which moves the engine AND the panel — no
 * learn ceremony, no event fan-out, and the session-save hook stays out of
 * the per-tick path (automation wiggle is not user intent). Modules write
 * through `automate()`, which also keeps the HOLDS: the rest value of every
 * automated address, so snapshots never see the wiggle either. A device
 * whose control ids can change what they write (`CONTROL_MAP_CHANGED`) is
 * listened to from register to unregister: its holds learn again.
 */
export interface AutomationTargetEntry {
  slotId: string;
  /** Slot name ("MONOLOG 2") — unique per rack, same label as the header. */
  name: string;
  params: LearnableParam[];
  plugin: Plugin & Learnable;
}

/** One state leaf an automated address writes, and what it held at rest. */
interface HeldLeaf {
  path: (string | number)[];
  rest: unknown;
  /** Leaves one write moved together share a group: they are one setting. */
  group: number;
}

/**
 * An address under automation. Automation moves the target's engine, panel
 * AND stored state, but the swept value is motion, not a setting: the hold
 * remembers what the address held before the automation took it (its REST
 * value), and `restState` reports that to snapshots — so a running module
 * never dirties a preset, and a save never bakes a mid-sweep value.
 */
interface AutomationHold {
  slotId: string;
  controlId: number;
  /** Modules addressing this param / the ones currently writing it. */
  owners: Set<object>;
  driving: Set<object>;
  /** Where the address lives in the target's state — learnt by diffing the
   * state around a write (null until a write actually moves something). A
   * control that came to write elsewhere ADDS its new leaves: the old ones
   * stay held at their rest value, so the way back is already covered. */
  leaves: HeldLeaf[] | null;
  /** The device said its control map changed: the next write that moves
   * something is diffed again. */
  relearn: boolean;
  writes: number;
  /** Leaf values as the automation left them when it last stopped: a
   * different value later means someone else set the param — a real edit. */
  parked: unknown[] | null;
}

const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Leaf paths where two JSON values differ (a shape change is one leaf). */
function diffLeaves(before: unknown, after: unknown, path: (string | number)[], out: Omit<HeldLeaf, "group">[]) {
  if (isObject(before) && isObject(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = Object.keys(before);
    if (keys.length === Object.keys(after).length && keys.every((k) => k in after)) {
      for (const k of keys) diffLeaves(before[k], after[k], [...path, k], out);
      return;
    }
  }
  if (!same(before, after)) out.push({ path, rest: before });
}

function readPath(root: unknown, path: (string | number)[]): unknown {
  let node = root;
  for (const key of path) {
    if (!isObject(node)) return undefined;
    node = node[key as string];
  }
  return node;
}

function writePath(root: unknown, path: (string | number)[], value: unknown) {
  let node = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isObject(node)) return;
    node = node[path[i] as string];
  }
  const last = path[path.length - 1];
  if (isObject(node) && (last as string) in node) node[last as string] = value;
}

export class ParamDirectory extends EventTarget {
  /** Insertion order is mount order — the steppers walk it as-is. */
  private entries = new Map<string, AutomationTargetEntry>();
  /** Keyed `slotId:controlId`; each module holds at most one address. */
  private holds = new Map<string, AutomationHold>();
  private holdOf = new Map<object, AutomationHold>();
  /** Per registered slot: undoes its CONTROL_MAP_CHANGED subscription. */
  private unwatch = new Map<string, () => void>();

  /** No-op for non-learnable plugins: the shell registers every mount. A
   * slot that registers again (a strip whose label moved) keeps its holds. */
  register(slotId: string, name: string, plugin: Plugin): void {
    if (!isLearnable(plugin)) return;
    this.entries.set(slotId, { slotId, name, params: plugin.getLearnableParams(), plugin });
    this.watch(slotId, plugin);
    this.notify();
  }

  unregister(slotId: string): void {
    this.unwatch.get(slotId)?.();
    this.unwatch.delete(slotId);
    for (const [key, hold] of this.holds) {
      if (hold.slotId !== slotId) continue;
      this.holds.delete(key);
      for (const owner of hold.owners) this.holdOf.delete(owner);
    }
    if (this.entries.delete(slotId)) this.notify();
  }

  getTargets(): AutomationTargetEntry[] {
    return [...this.entries.values()];
  }

  /** Lazy resolution: a stored target may not be mounted (yet). */
  resolve(slotId: string | null): AutomationTargetEntry | null {
    if (!slotId) return null;
    return this.entries.get(slotId) ?? null;
  }

  // --- Automation writes (the only path a module dispatches through) ---

  /**
   * Write an automation value: `plugin.handleControlChange`, plus the hold
   * bookkeeping. `owner` is the writing module (any stable object). The
   * per-tick cost is a map lookup — the state is only read to learn the
   * address's leaves (first writes, backing off while nothing moves) and
   * when a parked hold resumes.
   */
  automate(owner: object, slotId: string | null, controlId: number, raw: number): void {
    const entry = this.resolve(slotId);
    if (!entry) return;
    const key = `${entry.slotId}:${controlId}`;
    let hold = this.holdOf.get(owner);
    if (hold && hold !== this.holds.get(key)) {
      this.release(owner);
      hold = undefined;
    }
    if (!hold) {
      hold = this.holds.get(key) ?? {
        slotId: entry.slotId,
        controlId,
        owners: new Set(),
        driving: new Set(),
        leaves: null,
        relearn: false,
        writes: 0,
        parked: null,
      };
      this.holds.set(key, hold);
      hold.owners.add(owner);
      this.holdOf.set(owner, hold);
    }
    // Resuming: an edit made while parked is the new rest value.
    if (hold.parked) this.reconcile(hold, entry.plugin.getState());
    hold.parked = null;
    hold.driving.add(owner);

    hold.writes++;
    const learn = (!hold.leaves || hold.relearn) && (hold.writes & (hold.writes - 1)) === 0;
    if (!learn) {
      entry.plugin.handleControlChange(controlId, raw);
      return;
    }
    const before = clone(entry.plugin.getState());
    entry.plugin.handleControlChange(controlId, raw);
    const moved: Omit<HeldLeaf, "group">[] = [];
    diffLeaves(before, clone(entry.plugin.getState()), [], moved);
    if (moved.length === 0) return;
    // A leaf already held keeps its rest value (`before` holds the sweep
    // there); the leaves this write reached for the first time are a new
    // group, unless they moved with a held one.
    const known = hold.leaves ?? [];
    const held = (leaf: { path: (string | number)[] }) => known.find((k) => same(k.path, leaf.path));
    const group = moved.map(held).find((k) => k)?.group ?? known.reduce((max, k) => Math.max(max, k.group + 1), 0);
    hold.leaves = [...known, ...moved.filter((leaf) => !held(leaf)).map((leaf) => ({ ...leaf, group }))];
    hold.relearn = false;
  }

  /**
   * What the device's control ids write has changed (`CONTROL_MAP_CHANGED`):
   * every hold on it diffs its next writes again, from the first one, so a
   * control that moved to another leaf takes that leaf's value BEFORE the
   * automation reaches it as the rest value. Nothing is read here — a hold
   * whose control writes where it always did learns nothing new.
   */
  relearn(slotId: string): void {
    for (const hold of this.holds.values()) {
      if (hold.slotId !== slotId) continue;
      hold.relearn = true;
      hold.writes = 0;
    }
  }

  /** The module stopped writing (run off, master stopped) but still
   * addresses the param: the hold stays, and remembers where it left it. */
  park(owner: object): void {
    const hold = this.holdOf.get(owner);
    if (!hold || !hold.driving.delete(owner) || hold.driving.size > 0) return;
    const state = this.entries.get(hold.slotId)?.plugin.getState();
    hold.parked = hold.leaves ? hold.leaves.map((leaf) => clone(readPath(state, leaf.path))) : null;
  }

  /** The module let go of its address (retarget, eject): the param is an
   * ordinary setting again, wherever the motion left it. */
  release(owner: object): void {
    const hold = this.holdOf.get(owner);
    if (!hold) return;
    this.holdOf.delete(owner);
    hold.owners.delete(owner);
    hold.driving.delete(owner);
    if (hold.owners.size === 0) this.holds.delete(`${hold.slotId}:${hold.controlId}`);
  }

  /**
   * A device's state as it is at REST: every held address reads its
   * pre-automation value. What snapshots (dirty check, session, presets,
   * export) must store instead of `plugin.getState()`. Untouched states
   * pass through by reference.
   */
  restState<T>(slotId: string, state: T): T {
    let out: T | null = null;
    for (const hold of this.holds.values()) {
      if (hold.slotId !== slotId || !hold.leaves) continue;
      out ??= clone(state);
      if (hold.parked) this.reconcile(hold, out);
      for (const leaf of hold.leaves) writePath(out, leaf.path, clone(leaf.rest));
    }
    return out ?? state;
  }

  /** Parked and the value moved since → someone else set it (panel knob,
   * MIDI-learn, a device preset): adopt it as the rest value. Group by
   * group — an edit to what the control writes now says nothing about the
   * leaves it wrote before its map changed. */
  private reconcile(hold: AutomationHold, state: unknown) {
    if (!hold.leaves || !hold.parked) return;
    const parked = hold.parked;
    const now = hold.leaves.map((leaf) => clone(readPath(state, leaf.path)));
    const edited = new Set(hold.leaves.filter((_, i) => !same(now[i], parked[i])).map((leaf) => leaf.group));
    if (edited.size === 0) return;
    hold.leaves.forEach((leaf, i) => {
      if (!edited.has(leaf.group)) return;
      leaf.rest = now[i];
      parked[i] = now[i];
    });
  }

  /** Follow the plugin's CONTROL_MAP_CHANGED for as long as it is registered
   * (strip adapters are not EventTargets and never announce one). */
  private watch(slotId: string, plugin: Plugin) {
    this.unwatch.get(slotId)?.();
    this.unwatch.delete(slotId);
    if (!(plugin instanceof EventTarget)) return;
    const onChange = () => this.relearn(slotId);
    plugin.addEventListener(CONTROL_MAP_CHANGED, onChange);
    this.unwatch.set(slotId, () => plugin.removeEventListener(CONTROL_MAP_CHANGED, onChange));
  }

  private notify() {
    this.dispatchEvent(new CustomEvent("directory-change"));
  }
}

let directory: ParamDirectory | null = null;

export function getParamDirectory(): ParamDirectory {
  if (!directory) directory = new ParamDirectory();
  return directory;
}
