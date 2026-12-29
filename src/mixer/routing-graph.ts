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

import type { AudioEffect } from "../core/types";

/**
 * The unified routing DAG (item 29, fork F) — ONE graph for every audio
 * edge that can close a loop. Nodes are the cycle-capable devices: mixers
 * (fed by `feeds` routing) and effect send buses (fed by strip send taps).
 * Edges are per FEEDER device:
 *
 *   - a feed edge `device → mixer` (the slot's `feeds` routing, resolved);
 *     OUT (straight to the output stage) is a sink and never an edge.
 *   - a send edge `device → effect` — a live send tap on that device's
 *     strip, wherever the strip lives. A tap carries only its own strip's
 *     post-pan signal, so the edge belongs to the strip's OWNER (the
 *     feeder), never to the mixer hosting the strip.
 *
 * `canRoute(from, to)` is the one law (canSend generalized): the edge may
 * open iff `to` cannot already reach `from`. Instruments and inputs are
 * never reachable (nothing feeds them), so their sends are always legal —
 * the old "plain channels keep eager taps" rule falls out of the model.
 *
 * SEND BUSES ARE GLOBAL (fork E): one bus per mounted effect, owned here;
 * every MixerCore grows SEND knobs for the whole list and taps into the
 * same bus inputs. The tap-existence-is-the-edge law carries over: cores
 * report tap builds/deletes through noteSendTap/dropSendTap (aux `slot:voice`
 * channels collapse onto their owner, refcounted).
 */

/**
 * One effect loop: every strip's send gain sums into `input`, which feeds
 * the effect device; the effect's output returns on its own channel, on
 * whichever mixer the effect feeds. One bus per mounted effect.
 */
export interface SendBus {
  readonly effectSlotId: string;
  label: string;
  accent?: string;
  readonly input: GainNode;
}

/**
 * An effect INSERTED on a feed edge (item 30), as panels name it. Pure
 * bookkeeping: an insert sits ON an existing feed edge and has no sends of
 * its own, so it adds no edge to the DAG — `canRoute` never reads this.
 */
export interface InsertRef {
  readonly slotId: string;
  readonly label: string;
  readonly accent?: string;
  /** The effect itself — the slot's knob turns its MIX (`getMix` /
   * `setMix`, announced as `MIX_CHANGED`). */
  readonly effect?: AudioEffect & EventTarget;
}

/** A send-tap channel id's owner device ("slot-3:kick" → "slot-3"). */
const ownerOf = (channelId: string) => channelId.split(":")[0];

export class RoutingService extends EventTarget {
  /** Ordered effect-loop list — every core's strips grow one SEND knob per
   * entry (mount order; the boards render exactly this). */
  readonly buses: SendBus[] = [];

  private busById = new Map<string, SendBus>();
  private mixerIds = new Set<string>();
  /** Resolved feed edge per feeder (null = OUT / fall-through: no edge). */
  private feeds = new Map<string, string | null>();
  /** Live send-tap edges, owner device → effect → tap refcount (a device
   * with aux outs can hold several taps into one bus). */
  private sendEdges = new Map<string, Map<string, number>>();
  /** Insert chains per feeder channel key, in signal order — mirrored from
   * the shell's FeedEdges for strips and slot headers to render. */
  private insertChains = new Map<string, InsertRef[]>();

  // --- Mixer nodes (registered by the shell at mount, removed at eject) ---

  addMixer(slotId: string): void {
    this.mixerIds.add(slotId);
  }

  removeMixer(slotId: string): void {
    this.mixerIds.delete(slotId);
  }

  isMixer(slotId: string): boolean {
    return this.mixerIds.has(slotId);
  }

  // --- Send buses (global, fork E) ---

  /** Open an effect loop. Idempotent per effect slot; the caller hands a
   * bus whose input is already connected to the effect's input node. */
  addBus(bus: SendBus): SendBus {
    const existing = this.busById.get(bus.effectSlotId);
    if (existing) return existing;
    this.buses.push(bus);
    this.busById.set(bus.effectSlotId, bus);
    this.dispatchEvent(new Event("buses-changed"));
    return bus;
  }

  /** Close an effect loop (the effect is unmounting). Cores drop their taps
   * during the synchronous "buses-changed" dispatch, so the bus input is
   * only disconnected once nothing feeds it. */
  removeBus(effectSlotId: string): void {
    const bus = this.busById.get(effectSlotId);
    if (!bus) return;
    const index = this.buses.indexOf(bus);
    if (index >= 0) this.buses.splice(index, 1);
    this.busById.delete(effectSlotId);
    this.dispatchEvent(new Event("buses-changed"));
    bus.input.disconnect();
  }

  hasBus(effectSlotId: string): boolean {
    return this.busById.has(effectSlotId);
  }

  getBus(effectSlotId: string): SendBus | undefined {
    return this.busById.get(effectSlotId);
  }

  // --- Edges ---

  /** Record where a feeder currently lands (null = OUT: no edge). */
  setFeed(feederId: string, target: string | null): void {
    this.feeds.set(feederId, target);
  }

  /** A send tap was built on `channelId`'s strip into `effectId`'s bus. */
  noteSendTap(channelId: string, effectId: string): void {
    const owner = ownerOf(channelId);
    let edges = this.sendEdges.get(owner);
    if (!edges) {
      edges = new Map();
      this.sendEdges.set(owner, edges);
    }
    edges.set(effectId, (edges.get(effectId) ?? 0) + 1);
  }

  /** A send tap was deleted (zeroed return edge, channel removal). */
  dropSendTap(channelId: string, effectId: string): void {
    const owner = ownerOf(channelId);
    const edges = this.sendEdges.get(owner);
    if (!edges) return;
    const count = (edges.get(effectId) ?? 0) - 1;
    if (count > 0) edges.set(effectId, count);
    else edges.delete(effectId);
    if (edges.size === 0) this.sendEdges.delete(owner);
  }

  /** Eject cleanup for a feeder's own outgoing edges (incoming edges die
   * with their owners' taps and feeds). */
  removeDevice(slotId: string): void {
    this.feeds.delete(slotId);
    this.sendEdges.delete(slotId);
  }

  // --- The DAG rule ---

  // --- Inserts (item 30): a mirror of the shell's feed-edge chains ---

  /** Publish every chain at once (the shell's reconcile pass is the only
   * writer). Announces "inserts-changed" only when something moved. */
  setInsertChains(chains: Map<string, InsertRef[]>, force = false): void {
    const next = new Map([...chains].filter(([, refs]) => refs.length > 0));
    // The effect INSTANCE is part of a ref's identity: slot ids repeat
    // across presets, so a reopened preset publishes the same ids and
    // labels over brand-new plugins — a strip knob left on the old ref
    // would read, and turn, a disposed effect.
    const same =
      next.size === this.insertChains.size &&
      [...next].every(([key, refs]) => {
        const old = this.insertChains.get(key);
        return (
          !!old &&
          old.length === refs.length &&
          refs.every(
            (r, i) =>
              r.slotId === old[i].slotId &&
              r.label === old[i].label &&
              r.accent === old[i].accent &&
              r.effect === old[i].effect,
          )
        );
      });
    if (!force && same) return;
    this.insertChains = next;
    this.dispatchEvent(new Event("inserts-changed"));
  }

  /** The effects inserted on a feeder channel, in signal order. */
  insertsOf(channelKey: string): readonly InsertRef[] {
    return this.insertChains.get(channelKey) ?? [];
  }

  /** The feeder channel an effect is inserted on; null = it is a SEND loop. */
  insertTargetOf(effectSlotId: string): string | null {
    for (const [key, refs] of this.insertChains) {
      if (refs.some((r) => r.slotId === effectSlotId)) return key;
    }
    return null;
  }

  /** Whether a device can be FED by others — a cycle can only run through
   * mixers and effect buses; instruments and inputs are sources. Cores use
   * this for the lazy-tap discipline (tap existence = edge). */
  isCycleNode(deviceId: string): boolean {
    return this.mixerIds.has(deviceId) || this.busById.has(deviceId);
  }

  /**
   * DFS over BOTH edge kinds: does `from`'s signal reach `target`? Feed
   * edges and send edges walk the same way — a return on console A sending
   * to an effect that returns on console B which feeds console A is a real
   * audio cycle through `feeds`.
   */
  reaches(from: string, target: string): boolean {
    if (from === target) return true;
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const feed = this.feeds.get(id);
      if (typeof feed === "string") {
        if (feed === target) return true;
        stack.push(feed);
      }
      const sends = this.sendEdges.get(id);
      if (sends) {
        for (const effectId of sends.keys()) {
          if (effectId === target) return true;
          stack.push(effectId);
        }
      }
    }
    return false;
  }

  /** canSend generalized: may the edge `from → to` open without closing a
   * loop? Even a zero-gain edge counts — it is a real audio path through
   * the effects' delays (the ×10^8 runaway), so refusal is per edge. */
  canRoute(from: string, to: string): boolean {
    if (from === to) return false;
    return !this.reaches(to, from);
  }
}

let service: RoutingService | null = null;

/** The shell-owned graph service — one per app, like the ParamDirectory. */
export function getRoutingService(): RoutingService {
  if (!service) service = new RoutingService();
  return service;
}
