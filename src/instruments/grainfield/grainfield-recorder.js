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

/*
 * The capture tape machine — deliberately dumb. Two absolute frame numbers
 * in, the samples between them out; it knows nothing of bars, tempo,
 * sources or storage (the grainfield controller is the conductor). It is
 * the single authority for "did recording start" (the SONG worklet rule):
 * the ARMED→RECORDING transition posts `started` exactly once.
 *
 * Frames over this port are UNWRAPPED doubles (the 2^24 wrap is a Float32
 * ring constraint — template-node precedent); currentFrame here is the
 * unwrapped context frame, so comparisons are plain `<` with no fold.
 *
 * Allocation: the ONE allocation (two maxFrames Float32Arrays) happens in
 * onmessage at arm time — a deliberate, documented exception to
 * constructor preallocation (the length is a per-gesture choice).
 * process() never allocates: on finish the FULL buffers are transferred
 * with a `frames` count and the main thread slices.
 *
 * Messages in:  {type:"arm", startFrame, endFrame, maxFrames}
 *                 startFrame ≤ current block ⇒ begin now; endFrame 0 ⇒
 *                 free-run (finish on "stop" or the maxFrames guard)
 *               {type:"retime", startFrame, endFrame}  (re-anchored bars)
 *               {type:"stop"}    finish at the point reached
 *               {type:"cancel"}  drop everything
 *               {type:"__dispose"}
 * Messages out: {type:"started", frame}
 *               {type:"captured", frames, sampleRate, channels:[L, R]}
 *                 (transfer list — the buffers leave this thread)
 */

const IDLE = 0;
const ARMED = 1;
const RECORDING = 2;

class GrainfieldRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this._alive = true;
    this._state = IDLE;
    this._startFrame = 0;
    this._endFrame = 0;
    this._maxFrames = 0;
    this._written = 0;
    this._bufL = null;
    this._bufR = null;

    this.port.onmessage = (e) => {
      const msg = e.data;
      switch (msg.type) {
        case "arm":
          this._bufL = new Float32Array(msg.maxFrames);
          this._bufR = new Float32Array(msg.maxFrames);
          this._maxFrames = msg.maxFrames;
          this._startFrame = msg.startFrame;
          this._endFrame = msg.endFrame;
          this._written = 0;
          this._state = ARMED;
          break;
        case "retime":
          if (this._state === ARMED) {
            this._startFrame = msg.startFrame;
            this._endFrame = msg.endFrame;
          } else if (this._state === RECORDING) {
            // The start already happened — only the end moves, clamped to
            // what the buffers can still hold.
            const span = msg.endFrame - this._startFrame;
            this._endFrame = span > this._maxFrames ? this._startFrame + this._maxFrames : msg.endFrame;
          }
          break;
        case "stop":
          if (this._state === RECORDING) this._finish();
          else if (this._state === ARMED) this._drop();
          break;
        case "cancel":
          this._drop();
          break;
        case "__dispose":
          this._alive = false;
          this._drop();
          break;
      }
    };
  }

  _drop() {
    this._state = IDLE;
    this._bufL = null;
    this._bufR = null;
  }

  _finish() {
    const channels = [this._bufL, this._bufR];
    this.port.postMessage(
      { type: "captured", frames: this._written, sampleRate, channels },
      [this._bufL.buffer, this._bufR.buffer]
    );
    this._drop();
  }

  process(inputs) {
    if (!this._alive) return false;
    if (this._state === IDLE) return true;

    const blockStart = currentFrame; // unwrapped
    const input = inputs[0];
    // A severed source leaves no channels: keep writing silence so the
    // timeline stays exact until the controller's cancel lands.
    const inL = input && input[0];
    const inR = (input && input[1]) || inL;
    const blockLen = 128;

    let i = 0;
    if (this._state === ARMED) {
      if (blockStart + blockLen <= this._startFrame) return true;
      i = Math.max(0, this._startFrame - blockStart);
      this._state = RECORDING;
      this.port.postMessage({ type: "started", frame: this._startFrame });
    }

    for (; i < blockLen; i++) {
      if (this._endFrame !== 0 && blockStart + i >= this._endFrame) {
        this._finish();
        return true;
      }
      if (this._written >= this._maxFrames) {
        this._finish();
        return true;
      }
      this._bufL[this._written] = inL ? inL[i] : 0;
      this._bufR[this._written] = inR ? inR[i] : 0;
      this._written++;
    }
    return true;
  }
}

registerProcessor("grainfield-recorder", GrainfieldRecorder);
