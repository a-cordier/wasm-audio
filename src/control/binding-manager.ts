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

import { ReactiveController, ReactiveControllerHost } from "lit";
import { ControlID, ControlSignal, ControlBinding, ControlSourceAdapter } from "./types";
import { Disposable } from "../midi/types";

export class BindingManager extends EventTarget {
  private bindings = new Map<string, ControlID>();
  private slotBindings = new Map<string, string>();
  private sources = new Map<ControlSourceAdapter, Disposable>();
  private _learningTarget: ControlID = ControlID.NONE;
  private _learningSlotId: string | null = null;

  get learningTarget(): ControlID {
    return this._learningTarget;
  }

  get isLearning(): boolean {
    return this._learningSlotId !== null;
  }

  get learningSlotId(): string | null {
    return this._learningSlotId;
  }

  isLearningSlot(slotId: string): boolean {
    return this._learningSlotId === slotId;
  }

  enterLearnMode(slotId: string) {
    this._learningSlotId = slotId;
    this._learningTarget = ControlID.NONE;
    this.dispatchEvent(new Event("learn-state-change"));
  }

  exitLearnMode() {
    this._learningSlotId = null;
    this._learningTarget = ControlID.NONE;
    this.dispatchEvent(new Event("learn-state-change"));
  }

  registerSource(adapter: ControlSourceAdapter) {
    if (this.sources.has(adapter)) return;
    const sub = adapter.onSignal((signal) => this.handleSignal(signal));
    this.sources.set(adapter, sub);
    adapter.connect();
  }

  unregisterSource(adapter: ControlSourceAdapter) {
    const sub = this.sources.get(adapter);
    if (!sub) return;
    sub.dispose();
    adapter.disconnect();
    this.sources.delete(adapter);
  }

  startLearning(target: ControlID) {
    this._learningTarget = target;
    this.dispatchEvent(new Event("learn-state-change"));
  }

  stopLearning() {
    this._learningTarget = ControlID.NONE;
    this.dispatchEvent(new Event("learn-state-change"));
  }

  private handleSignal(signal: ControlSignal) {
    if (this._learningTarget !== ControlID.NONE) {
      const slotId = this._learningSlotId;
      this.bindings.set(signal.sourceId, this._learningTarget);
      if (!slotId) {
        this.bindings.delete(signal.sourceId);
      } else {
        this.slotBindings.set(signal.sourceId, slotId);
      }
      this._learningTarget = ControlID.NONE;
      this.dispatchEvent(new Event("learn-state-change"));
      // The map changed — whoever persists it (the shell's session save)
      // listens here, never on the control-change tick stream.
      this.dispatchEvent(new Event("bindings-changed"));
    }

    const controlId = this.bindings.get(signal.sourceId);
    if (controlId !== undefined) {
      const slotId = this.slotBindings.get(signal.sourceId) ?? null;
      this.dispatchEvent(
        new CustomEvent("control-change", {
          detail: { controlId, value: signal.value, slotId },
        })
      );
    }
  }

  /** The full map, slot scope included — a binding without its slot id
   * would dispatch nowhere, so export and import carry it or drop the
   * entry. The session's `ui` chrome persists this (machine environment,
   * like the clock source: never travels with presets, never dirties). */
  exportBindings(): ControlBinding[] {
    const out: ControlBinding[] = [];
    for (const [sourceId, controlId] of this.bindings) {
      const slotId = this.slotBindings.get(sourceId);
      if (slotId) out.push({ controlId, sourceId, slotId });
    }
    return out;
  }

  importBindings(bindings: ControlBinding[]) {
    this.bindings.clear();
    this.slotBindings.clear();
    for (const { controlId, sourceId, slotId } of bindings) {
      if (!slotId) continue;
      this.bindings.set(sourceId, controlId);
      this.slotBindings.set(sourceId, slotId);
    }
  }

  /** A slot left the rack for good (user eject — never the preset-switch
   * teardown, where the same ids come straight back): its bindings go with
   * it, strip addresses included (`mix:<slot>` and the `slot:voice` auxes).
   * Quiet on purpose — the eject path saves the session itself. */
  pruneSlot(slotId: string) {
    const gone = (scope: string) =>
      scope === slotId ||
      scope.startsWith(`${slotId}:`) ||
      scope === `mix:${slotId}` ||
      scope.startsWith(`mix:${slotId}:`);
    for (const [sourceId, scope] of [...this.slotBindings]) {
      if (!gone(scope)) continue;
      this.slotBindings.delete(sourceId);
      this.bindings.delete(sourceId);
    }
  }

  clearBindings() {
    this.bindings.clear();
    this.slotBindings.clear();
  }

  destroy() {
    for (const adapter of Array.from(this.sources.keys())) {
      this.unregisterSource(adapter);
    }
    this.bindings.clear();
    this.slotBindings.clear();
  }
}

let instance: BindingManager | null = null;

export function getBindingManager(): BindingManager {
  if (!instance) {
    instance = new BindingManager();
  }
  return instance;
}

/**
 * Lit ReactiveController that subscribes to the singleton BindingManager's
 * learn state. Any component that creates a LearnController will re-render
 * when the learning target changes — no prop drilling needed.
 */
export class LearnController implements ReactiveController {
  private host: ReactiveControllerHost;
  private _slotId: string | null = null;

  constructor(host: ReactiveControllerHost, slotId?: string) {
    this.host = host;
    this._slotId = slotId ?? null;
    host.addController(this);
  }

  get learningTarget(): ControlID {
    return getBindingManager().learningTarget;
  }

  get isLearning(): boolean {
    return getBindingManager().isLearning;
  }

  get learningSlotId(): string | null {
    return getBindingManager().learningSlotId;
  }

  isActiveForSlot(slotId: string): boolean {
    return getBindingManager().isLearningSlot(slotId);
  }

  get isActiveForMySlot(): boolean {
    if (!this._slotId) return this.isLearning;
    return getBindingManager().isLearningSlot(this._slotId);
  }

  hostConnected() {
    getBindingManager().addEventListener("learn-state-change", this.onChange);
  }

  hostDisconnected() {
    getBindingManager().removeEventListener("learn-state-change", this.onChange);
  }

  private onChange = () => {
    this.host.requestUpdate();
  };
}
