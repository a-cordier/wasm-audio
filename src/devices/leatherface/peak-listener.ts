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

import { captureBus, CaptureSourceId } from "../../core/capture-bus";

/** Peaks kept, a render quantum each. Mirrored in leatherface-processor.js. */
const SLOTS = 4;

/**
 * An ear on any tap of the capture bus (the master, the room, a strip): how
 * loud it gets, a peak per render quantum, in memory the audio thread reads.
 * No audio leaves it, so whatever its reader feeds, listening can never close
 * a loop.
 *
 * It knows nothing of LEATHERFACE on purpose: the PEAK controller (a module beside
 * MOTION) takes it over as it is.
 */
export class PeakListener {
  /** SLOTS frame stamps, then the SLOTS peaks they date. */
  readonly buffer = new SharedArrayBuffer(SLOTS * 2 * 4);
  private node: AudioWorkletNode | null = null;
  private sourceId: CaptureSourceId | null = null;
  private tap: AudioNode | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly audioContext: AudioContext) {
    // A strip that moves to another console comes back as a new node.
    this.unsubscribe = captureBus.subscribe(() => this.follow());
  }

  /** Listen to a tap — now, or as soon as it exists. null = to nothing. */
  listen(sourceId: CaptureSourceId | null): void {
    this.sourceId = sourceId;
    this.follow();
  }

  dispose(): void {
    this.unsubscribe();
    this.listen(null);
    this.node?.port.postMessage({ type: "__dispose" });
    this.node = null;
  }

  private follow(): void {
    const tap = this.sourceId === null ? null : captureBus.get(this.sourceId);
    if (tap === this.tap) return;
    if (this.tap && this.node) {
      try {
        this.tap.disconnect(this.node); // targeted: the tap serves others
      } catch {
        // already severed (the source died first)
      }
    }
    this.tap = tap;
    if (!tap) return;
    this.node ??= new AudioWorkletNode(this.audioContext, "peak-listener", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: { buffer: this.buffer },
    });
    tap.connect(this.node);
  }
}
