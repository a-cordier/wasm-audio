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

import { SystemStatus } from "../types";
import { MidiInputPort } from "../device/port";
import { TransportController } from "./transport-controller";
import type { Disposable } from "../types";

/** 24 ppqn ticks per beat — the MIDI clock standard. */
const TICKS_PER_BEAT = 24;
/** Tick-stamp window: 97 stamps = 96 intervals = four beats. */
const WINDOW = 97;
/** Intervals needed before the first tempo estimate is trusted. */
const MIN_INTERVALS = 8;
/** Hysteresis: the estimate must leave the current BPM by this much. */
const DEADBAND_BPM = 0.75;

/**
 * External MIDI clock in — the adapter transport-controller.ts promised:
 * 0xFA/0xFB/0xFC and 0xF8 tempo estimation map onto the master's own
 * start()/stop()/setBpm() calls, so children cannot tell the difference.
 *
 * The contract, in order of what it refuses to do:
 * - Tempo follows, phase is ours: children anchor on the AudioContext
 *   clock (setBpm re-anchors preserving beat position), so the gear's
 *   downbeat is tracked in rate, not sample-locked in phase.
 * - Deadband: the estimate is WINDOW-ELAPSED — newest stamp minus oldest
 *   over up to four beats of ticks, so interior stamp jitter telescopes
 *   away exactly (only the endpoints carry noise) — and applies only when
 *   it leaves the current BPM by ≥ 0.75: jittery clocks never thrash
 *   children with re-anchors, at the known cost that a true fractional
 *   tempo (120.5) parks on its nearest integer.
 * - 0xFB (continue) starts fresh: song position is deferred, so continue
 *   is a start on our own downbeat.
 * - Clock loss is graceful: ticks stopping without 0xFC leave the master
 *   running at the last estimate (children are self-clocked); the
 *   follower just stops updating.
 */
export class ClockFollower {
  private transport: TransportController;
  private subscription: Disposable | null = null;

  // Tick timestamp ring (DOMHighResTimeStamp ms from the hardware).
  private stamps = new Float64Array(WINDOW);
  private count = 0;
  private head = 0;

  constructor(transport: TransportController) {
    this.transport = transport;
  }

  /** Follow this port's realtime lane (detaches any previous port). */
  attach(port: MidiInputPort): void {
    this.detach();
    this.subscription = port.connectRealtime(this.onRealtime);
  }

  detach(): void {
    this.subscription?.dispose();
    this.subscription = null;
    this.count = 0;
    this.head = 0;
  }

  dispose(): void {
    this.detach();
  }

  private onRealtime = (byte: number, timestamp: number): void => {
    switch (byte) {
      case SystemStatus.TIMING_CLOCK:
        this.onTick(timestamp);
        return;
      case SystemStatus.START:
      case SystemStatus.CONTINUE:
        this.count = 0;
        this.head = 0;
        this.transport.start();
        return;
      case SystemStatus.STOP:
        this.transport.stop();
        return;
    }
  };

  private onTick(timestamp: number): void {
    this.stamps[this.head] = timestamp;
    this.head = (this.head + 1) % WINDOW;
    if (this.count < WINDOW) this.count++;
    if (this.count < MIN_INTERVALS + 1) return;

    // Window-elapsed estimate: newest minus oldest stamp. Interior jitter
    // telescopes away exactly; a mid-window outlier tick cancels itself.
    const newest = this.stamps[(this.head - 1 + WINDOW) % WINDOW];
    const oldest = this.stamps[(this.head - this.count + WINDOW * 2) % WINDOW];
    const elapsed = newest - oldest;
    if (!(elapsed > 0)) return;

    const bpm = (60000 * (this.count - 1)) / (elapsed * TICKS_PER_BEAT);
    // The deadband: the estimate must LEAVE the current integer by 0.75
    // before children get re-anchored.
    if (Math.abs(bpm - this.transport.bpm) >= DEADBAND_BPM) {
      this.transport.setBpm(Math.round(bpm));
    }
  }
}
