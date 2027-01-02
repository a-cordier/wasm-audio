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

import { TransportJoin } from "../../core/types";
import { MIDI_QUEUE_CAPACITY, MidiRingBuffer } from "../../midi/transport/ring-buffer";
import { RollmopsConfigBuffer } from "./config-buffer";
import { RollPatternBuffer } from "./pattern-buffer";

/** What the worklet reports on each 1/16 of the playing pattern. */
export interface PositionReport {
  /** Tick inside the playing pattern; -1 = stopped, everything released. */
  tick: number;
  /** AudioContext frame (unwrapped) the tick is heard on. */
  frame: number;
  bpm: number;
  patternTicks: number;
  /** The pattern actually PLAYING — a queued switch has not landed yet. */
  pattern: number;
}

export type PositionCallback = (report: PositionReport) => void;
export type PatternAppliedCallback = (index: number) => void;
export type MuteAppliedCallback = (muted: boolean) => void;

type WorkletMessage =
  | ({ type: "__position" } & PositionReport)
  | { type: "__pattern_applied"; index: number }
  | { type: "__mute_applied"; muted: boolean };

/**
 * AudioWorkletNode wrapper for the rollmops processor.
 * Manages SAB allocation and transport messages.
 */
export class RollmopsNode extends AudioWorkletNode {
  readonly config: RollmopsConfigBuffer;
  readonly pattern: RollPatternBuffer;
  // Sized like the instrument rings it feeds: a whole pattern can start on
  // one tick (256 ons), its offs a tick later.
  readonly outputRing: MidiRingBuffer;

  private positionCallback: PositionCallback | null = null;
  private patternAppliedCallback: PatternAppliedCallback | null = null;
  private muteAppliedCallback: MuteAppliedCallback | null = null;

  constructor(context: AudioContext) {
    super(context, "rollmops", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });

    this.config = new RollmopsConfigBuffer();
    this.pattern = new RollPatternBuffer();
    this.outputRing = new MidiRingBuffer(MIDI_QUEUE_CAPACITY);

    this.port.postMessage({
      type: "__init_sab",
      configBuffer: this.config.buffer,
      patternBuffer: this.pattern.buffer,
      ringBuffer: this.outputRing.buffer,
    });

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  private onMessage(msg: WorkletMessage): void {
    switch (msg.type) {
      case "__position":
        this.positionCallback?.(msg);
        break;
      case "__pattern_applied":
        this.patternAppliedCallback?.(msg.index);
        break;
      case "__mute_applied":
        this.muteAppliedCallback?.(msg.muted);
        break;
    }
  }

  onPosition(callback: PositionCallback): void {
    this.positionCallback = callback;
  }

  /** Fired when a frame-targeted pattern switch lands on its tick. */
  onPatternApplied(callback: PatternAppliedCallback): void {
    this.patternAppliedCallback = callback;
  }

  /** Fired when a mute change (immediate or frame-targeted) takes effect. */
  onMuteApplied(callback: MuteAppliedCallback): void {
    this.muteAppliedCallback = callback;
  }

  /**
   * `startAtFrame` > 0 parks the clock until that AudioContext frame
   * (mod 2^24) — how synced sequencers hit a sample-aligned common downbeat.
   */
  start(startAtFrame = 0, join?: TransportJoin): void {
    this.port.postMessage({ type: "__start", startAtFrame, join });
  }

  stop(): void {
    this.port.postMessage({ type: "__stop" });
  }

  /**
   * Queues a pattern switch for `frame` (mod 2^24). The processor confirms
   * with __pattern_applied — the main thread must NOT write ACTIVE_PATTERN
   * until then (the per-block config check would race).
   */
  patternAt(index: number, frame: number): void {
    this.port.postMessage({ type: "__pattern_at", index, frame });
  }

  /** Drops a queued frame-targeted pattern switch, if any. */
  cancelPatternTarget(): void {
    this.port.postMessage({ type: "__pattern_cancel" });
  }

  /** Mute/unmute note emission; frame 0 applies immediately. */
  setMute(muted: boolean, frame = 0): void {
    this.port.postMessage({ type: "__mute", muted, frame });
  }

  pause(): void {
    this.port.postMessage({ type: "__pause" });
  }

  resume(): void {
    this.port.postMessage({ type: "__resume" });
  }

  dispose(): void {
    // Post first: the processor must receive __dispose before the port closes.
    this.port.postMessage({ type: "__dispose" });
    this.port.onmessage = null;
    this.port.close();
    this.positionCallback = null;
    this.patternAppliedCallback = null;
    this.muteAppliedCallback = null;
    this.disconnect();
  }
}
