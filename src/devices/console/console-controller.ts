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

/**
 * CONSOLE — the default mixer device (item 29, fork B2). The old engine's
 * channel fabric as gear: each instance owns one MixerCore (strips, EQ,
 * sends taps, solo scope and the 16-channel cap, all per core). The device
 * has no local master — its level in the parent console IS its strip there;
 * `getOutputNode()` is the plain sum of its strips, and the SHELL routes it
 * like any device (a strip on another mixer, or straight to the output
 * stage). Strip SETTINGS stay on the feeders' slot entries (fork C) — the
 * device's own state is empty: ejecting a console swallows nobody's mix.
 */
export class ConsoleController implements Plugin, MixerDevice {
  readonly descriptor: PluginDescriptor = {
    id: "console",
    name: "CONSOLE",
    kind: "mixer",
    accent: "var(--console-accent)",
    type: "control",
  };

  readonly core: MixerCore;

  constructor(audioContext: AudioContext) {
    // No destination: the shell routes `core.output` (= getOutputNode()).
    this.core = new MixerCore(audioContext);
  }

  init(): void {}

  /** Strip settings live on the FEEDERS' slot entries, never here. */
  getState(): unknown {
    return {};
  }

  loadState(): void {}

  dispose(): void {
    this.core.dispose();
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
