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

import { WasmProcessorNode } from "../../runtime/wasm-processor-node";
import { SharedParamBuffer } from "../../runtime/shared-param-buffer";
import { MidiRingBuffer } from "../../midi/transport/ring-buffer";
import { MidiEvent, MidiTarget, Status, Channel } from "../../midi/types";
import { noteFrequency } from "../../midi/codec/notes";
import { GrainfieldParamId } from "./types/grainfield-params";

const MIDI_QUEUE_CAPACITY = 256;

/**
 * Main-thread handle to the "grainfield" worklet: param buffer + MIDI ring
 * (the template-node shape), plus the sample hand-off. Despite the base
 * class name this is a plain JS worklet node.
 */
export class GrainfieldNode extends WasmProcessorNode implements MidiTarget {
  private params: SharedParamBuffer;
  private midiRing: MidiRingBuffer;

  constructor(audioContext: AudioContext) {
    super(audioContext, "grainfield", { outputChannelCount: [2] });

    this.params = new SharedParamBuffer(GrainfieldParamId.PARAM_COUNT);
    this.midiRing = new MidiRingBuffer(MIDI_QUEUE_CAPACITY);

    this.send({
      type: "__init_sab",
      paramBuffer: this.params.buffer,
      midiBuffer: this.midiRing.buffer,
    });
  }

  receive(event: MidiEvent): void {
    const freqHint =
      event.status === Status.NOTE_ON || event.status === Status.NOTE_OFF
        ? noteFrequency(event.data1)
        : 0;
    this.midiRing.enqueue(event, freqHint);
  }

  noteOn(midi: number, frequency: number, velocity: number, frame = 0) {
    this.midiRing.enqueueRaw(Status.NOTE_ON, 0 as Channel, midi, velocity, performance.now(), frequency, frame);
  }

  noteOff(midi: number, frame = 0) {
    this.midiRing.enqueueRaw(Status.NOTE_OFF, 0 as Channel, midi, 0, performance.now(), 0, frame);
  }

  setParam(id: number, value: number) {
    this.params.set(id, value);
  }

  /**
   * Hand the decoded sample to the worklet. The channel arrays' buffers go
   * in the TRANSFER list (the first transferable use in the app): zero-copy
   * to the audio thread, which is why the controller passes fresh copies —
   * transferring an AudioBuffer's own storage is not allowed, and the
   * caller's references detach here.
   */
  setSample(channels: Float32Array[]) {
    this.port.postMessage(
      { type: "__sample", channels },
      channels.map((c) => c.buffer),
    );
  }

  clearSample() {
    this.send({ type: "__sample", channels: null });
  }
}
