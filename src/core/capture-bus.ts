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
 * The capture address book — the ParamDirectory idea applied to audio.
 * Owners ADVERTISE tappable AudioNodes under stable ids ("master", "in",
 * "chan:<slotId>"); the bus never creates or destroys a graph edge, it only
 * answers "what is tappable right now" and notifies on change. Listeners
 * (grainfield's recorder) make their own TARGETED connections and must let
 * go when a source unpublishes — which is why owners unpublish BEFORE
 * tearing their node down.
 *
 * Law for listeners: never bare-`disconnect()` a tap — the master tap is a
 * node inside the mixer chain (analyser → blackout) and other listeners may
 * share it. Always `tap.disconnect(yourNode)` in try/catch.
 */

export type CaptureSourceId = string; // "master" | "in" | `chan:${slotId}`

export interface CaptureSource {
  id: CaptureSourceId;
  label: string;
}

type Listener = () => void;

class CaptureBus {
  private readonly nodes = new Map<CaptureSourceId, { label: string; node: AudioNode }>();
  private readonly listeners = new Set<Listener>();

  /** Advertise a tap. Last publish wins per id (e.g. two AUDIO INs). */
  publish(id: CaptureSourceId, label: string, node: AudioNode): void {
    this.nodes.set(id, { label, node });
    this.notify();
  }

  /** Withdraw a tap — guarded, so an older owner ejecting after a newer
   * one published the same id is a no-op. Owners call this BEFORE
   * disconnecting the node, so listeners cancel first. */
  unpublish(id: CaptureSourceId, node: AudioNode): void {
    if (this.nodes.get(id)?.node !== node) return;
    this.nodes.delete(id);
    this.notify();
  }

  get(id: CaptureSourceId): AudioNode | null {
    return this.nodes.get(id)?.node ?? null;
  }

  /** Stable stepping order: master, in, then channels in publish order. */
  list(): CaptureSource[] {
    const out: CaptureSource[] = [];
    const push = (id: CaptureSourceId) => {
      const entry = this.nodes.get(id);
      if (entry) out.push({ id, label: entry.label });
    };
    push("master");
    push("in");
    for (const id of this.nodes.keys()) {
      if (id !== "master" && id !== "in") out.push({ id, label: this.nodes.get(id)!.label });
    }
    return out;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

export const captureBus = new CaptureBus();
