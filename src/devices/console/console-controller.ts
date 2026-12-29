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

import { Plugin, PluginDescriptor, MixerDevice } from "../../core/types";
import { MixerCore, ChannelStripState } from "../../mixer";
import { MasterStage } from "../../mixer/master-stage";

/** The console's own chrome (fork C): the strip-section density toggles —
 * the Ableton mixer-controls idiom, now PER CONSOLE and part of the device's
 * state (it travels with presets, unlike the retired board's `ui` fields). */
export interface ConsoleChrome {
  showEq: boolean;
  showSends: boolean;
}

/**
 * CONSOLE — the default mixer device (item 29, fork B2). The old engine's
 * channel fabric as gear: each instance owns one MixerCore (strips, EQ,
 * sends taps, solo scope and the 16-channel cap, all per core). The device
 * `getOutputNode()` is the plain sum of its strips; the SHELL runs it
 * through the console's LOCAL MASTER (item 30) and routes the result like
 * any device (a strip on another mixer, or straight to the output stage):
 *
 *   core.output → [master inserts: the shell's `masterKey` feed edge]
 *               → MasterStage (EQ → fader/mute → meter) → parent / OUT
 *
 * A real stage in series — a submix's level is its master fader AND its
 * strip on the parent (group fader, then channel fader); the head
 * console's is its master fader, then MASTER on the OUTPUT chrome.
 * Channel-strip SETTINGS stay on the feeders' slot entries (fork C) — the
 * device's own state is its chrome and its master strip: ejecting a
 * console swallows nobody's mix.
 */
export class ConsoleController extends EventTarget implements Plugin, MixerDevice {
  readonly descriptor: PluginDescriptor = {
    id: "console",
    name: "CONSOLE",
    kind: "mixer",
    accent: "var(--console-accent)",
    type: "control",
  };

  readonly core: MixerCore;

  private chrome: ConsoleChrome = { showEq: true, showSends: true };

  /** The local master strip: EQ → fader/mute → meter, on the whole mix. */
  readonly master: MasterStage;
  /** The master insert chain's tail, as the shell last handed it over. */
  private masterReturn: AudioNode | null = null;
  private masterInsertKey: string | null = null;

  constructor(audioContext: AudioContext) {
    super();
    // No destination: the shell routes `core.output` (= getOutputNode())
    // through the master and on.
    this.core = new MixerCore(audioContext);
    this.master = new MasterStage(audioContext);
  }

  init(): void {}

  get showEq(): boolean {
    return this.chrome.showEq;
  }

  get showSends(): boolean {
    return this.chrome.showSends;
  }

  /** The panel's EQ / SENDS density toggles write here (a USER edit — the
   * panel also bubbles "change" so the session snapshots). */
  setSections(showEq: boolean, showSends: boolean): void {
    this.chrome = { showEq, showSends };
    this.dispatchEvent(new Event("chrome-changed"));
  }

  /** Channel-strip settings live on the FEEDERS' slot entries, never
   * here — the device's own state is its chrome and its master strip. */
  getState(): unknown {
    return { ...this.chrome, master: this.master.getState() };
  }

  loadState(state: unknown): void {
    // Back-compat: stage-2 consoles persisted `{}` — absent fields default.
    // Consoles saved before the master strip carry none: it comes back
    // flat at unity — transparent, what they sounded like.
    const s = (state ?? {}) as Partial<ConsoleChrome> & { master?: unknown };
    this.chrome = {
      showEq: s.showEq !== false,
      showSends: s.showSends !== false,
    };
    this.master.loadState(s.master);
    this.dispatchEvent(new Event("chrome-changed"));
  }

  dispose(): void {
    this.masterReturn = null;
    this.master.dispose();
    this.core.dispose();
  }

  get masterKey(): string | null {
    return this.masterInsertKey;
  }

  routeMaster(insertTail: AudioNode, key: string): AudioNode {
    if (key !== this.masterInsertKey) {
      this.masterInsertKey = key;
      this.dispatchEvent(new Event("chrome-changed"));
    }
    if (insertTail !== this.masterReturn) {
      if (this.masterReturn) {
        // Targeted: the old tail is the shell's node. Its edge may already
        // have closed (a bare disconnect on the tail).
        try {
          this.masterReturn.disconnect(this.master.input);
        } catch {
          // already unplugged
        }
      }
      this.masterReturn = insertTail;
      insertTail.connect(this.master.input);
    }
    return this.master.output;
  }

  /** Peak of what leaves the console — post master fader. */
  getMasterLevel(): number {
    return this.master.getLevel();
  }

  getOutputNode(): AudioNode {
    return this.core.output;
  }

  addFeed(
    feederId: string,
    label: string,
    node: AudioNode | null,
    restored?: ChannelStripState,
    accent?: string
  ): boolean {
    const channel = this.core.addChannel(feederId, label, restored, accent);
    if (!channel) return false;
    if (node) this.core.setRouting(feederId, node);
    return true;
  }

  async removeFeed(feederId: string): Promise<void> {
    await this.core.removeChannel(feederId);
    this.core.clearRouting(feederId);
  }

  relabelFeed(feederId: string, label: string): void {
    this.core.setLabel(feederId, label);
  }
}
