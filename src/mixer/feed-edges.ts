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
import { RAMP_TC, REMOVE_RAMP_MS } from "./constants";

/**
 * FEED EDGES (item 30) — where inserts live.
 *
 * One edge per feeder channel key (a slot id, or `slot:voice` for a
 * separate out): the feeder's own output on one side, a stable `tail` on
 * the other, and between them the effects inserted on that feeder, in
 * series:
 *
 *   source → [E1.in … E1.out → E2.in … E2.out] → tail
 *
 * Mixers and the fall-through only ever see `tail`, so effects come and go
 * without touching a core's routing, and the edge — keyed by the FEEDER —
 * travels with it across retargets and fall-through spells exactly like its
 * strip settings. An empty chain is `source → tail` at unity.
 *
 * Shell-owned, audio only: which effect sits on which edge is decided by
 * the shell's reconcile pass (and mirrored for panels on the
 * RoutingService) — an edge adds nothing to the DAG.
 */

/** How long a re-patched edge stays shut after the re-wire, seconds. */
const REPATCH_HOLD_S = 0.03;

/** One effect spliced onto an edge: the two nodes the chain wires through. */
export interface InsertNodes {
  /** The effect's slot id. */
  readonly id: string;
  readonly input: AudioNode;
  readonly output: AudioNode;
}

interface FeedEdge {
  source: AudioNode;
  readonly tail: GainNode;
  chain: InsertNodes[];
}

export class FeedEdges {
  private edges = new Map<string, FeedEdge>();

  constructor(private readonly ctx: BaseAudioContext) {}

  has(key: string): boolean {
    return this.edges.has(key);
  }

  /** Open keys, in creation order. */
  keys(): string[] {
    return [...this.edges.keys()];
  }

  /** The effect slot ids on an edge, in signal order. */
  chainOf(key: string): string[] {
    return this.edges.get(key)?.chain.map((e) => e.id) ?? [];
  }

  /**
   * Open the edge for a feeder channel and return its tail — the node the
   * mixer (or the fall-through) connects. Idempotent per key; a changed
   * source re-heads the existing chain.
   */
  open(key: string, source: AudioNode): GainNode {
    const existing = this.edges.get(key);
    if (existing) {
      if (existing.source !== source) {
        this.unwire(existing);
        existing.source = source;
        this.wire(existing);
      }
      return existing.tail;
    }
    const edge: FeedEdge = { source, tail: new GainNode(this.ctx, { gain: 1 }), chain: [] };
    this.wire(edge);
    this.edges.set(key, edge);
    return edge.tail;
  }

  /**
   * Close an edge (its feeder is leaving). Returns the effects that sat on
   * it — homeless now; the caller re-homes them. Callers silence the feeder
   * first (the eject ramp), so the cut itself is inaudible.
   */
  close(key: string): string[] {
    const edge = this.edges.get(key);
    if (!edge) return [];
    this.edges.delete(key);
    this.unwire(edge);
    edge.tail.disconnect();
    return edge.chain.map((e) => e.id);
  }

  /**
   * Re-patch an edge's chain. A no-op when the order is unchanged; otherwise
   * the edge ducks on a ramp, re-wires and returns — a serial path is never
   * re-plugged live. `silent`: the board is already blacked out (preset
   * switch) — re-wire at once.
   */
  async setChain(key: string, chain: InsertNodes[], { silent = false } = {}): Promise<void> {
    const edge = this.edges.get(key);
    if (!edge) return;
    if (edge.chain.length === chain.length && edge.chain.every((e, i) => e.id === chain[i].id)) return;
    const gain = edge.tail.gain;
    if (!silent) {
      gain.setTargetAtTime(0, this.ctx.currentTime, RAMP_TC);
      await new Promise((resolve) => setTimeout(resolve, REMOVE_RAMP_MS));
      // The feeder may have left during the ramp — its edge went with it.
      if (this.edges.get(key) !== edge) return;
    }
    this.unwire(edge);
    edge.chain = [...chain];
    this.wire(edge);
    // Hold shut a moment longer: an effect's short internal delay (TAPE's
    // head gap, an oversampler) replays the splice a few ms late, and it
    // must land while the edge is still closed.
    if (!silent) gain.setTargetAtTime(1, this.ctx.currentTime + REPATCH_HOLD_S, RAMP_TC);
  }

  /** Targeted connections only: a source or an effect output may serve
   * other listeners (capture taps), so nothing here bare-disconnects. */
  private wire(edge: FeedEdge): void {
    let previous = edge.source;
    for (const insert of edge.chain) {
      previous.connect(insert.input);
      previous = insert.output;
    }
    previous.connect(edge.tail);
  }

  private unwire(edge: FeedEdge): void {
    let previous = edge.source;
    for (const insert of edge.chain) {
      FeedEdges.unplug(previous, insert.input);
      previous = insert.output;
    }
    FeedEdges.unplug(previous, edge.tail);
  }

  private static unplug(from: AudioNode, to: AudioNode): void {
    try { from.disconnect(to); } catch { /* already disconnected */ }
  }
}
