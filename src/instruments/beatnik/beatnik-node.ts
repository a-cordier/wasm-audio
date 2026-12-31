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
import { MidiRingBuffer, MIDI_QUEUE_CAPACITY } from "../../midi/transport/ring-buffer";
import { MidiEvent, MidiTarget, Status, Channel } from "../../midi/types";
import { noteFrequency } from "../../midi/codec/notes";
import { BeatnikParamId } from "./types/beatnik-params";
import { DRUM_VOICES, DrumVoice } from "./types/beatnik-notes";

/** Decoded audio for one voice, at the context rate; mono fills both sides. */
export interface VoiceChannels {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

/**
 * Main-thread handle to the "beatnik" AudioWorklet. Owns the two shared
 * buffers the worklet reads: a float param buffer (sized from PARAM_COUNT) and
 * a lock-free MIDI ring. Despite the base class name, this is a plain worklet
 * node — the base is just AudioWorkletNode + send()/dispose().
 */
export class BeatnikNode extends WasmProcessorNode implements MidiTarget {
  private params: SharedParamBuffer;
  private midiRing: MidiRingBuffer;

  constructor(audioContext: AudioContext) {
    // Output 0 = main mix; 1..9 = one separate out per voice (route flags
    // move a voice over; unrouted outs render silence).
    super(audioContext, "beatnik", {
      numberOfOutputs: 10,
      outputChannelCount: Array(10).fill(2),
    });

    this.params = new SharedParamBuffer(BeatnikParamId.PARAM_COUNT);
    this.midiRing = new MidiRingBuffer(MIDI_QUEUE_CAPACITY);

    this.send({
      type: "__init_sab",
      paramBuffer: this.params.buffer,
      midiBuffer: this.midiRing.buffer,
    });

    // The worklet hands replaced samples back (__sample_released) to be dropped
    // here. A port without a handler never starts: it would queue them forever.
    this.port.onmessage = () => {};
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

  setParam(id: number, value: number) {
    this.params.set(id, value);
  }

  /** From here on the voice's triggers play this sample. The two arrays move
   * to the audio thread: they must be distinct, and are empty here afterwards. */
  setSample(voice: DrumVoice, { left, right }: VoiceChannels) {
    this.port.postMessage(
      { type: "__sample", voice: DRUM_VOICES.indexOf(voice), left, right, frames: left.length },
      [left.buffer, right.buffer],
    );
  }

  /** Back to the voice's synth. */
  clearSample(voice: DrumVoice) {
    this.send({ type: "__sample_clear", voice: DRUM_VOICES.indexOf(voice) });
  }
}
