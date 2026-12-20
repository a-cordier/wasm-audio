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

import { MidiEvent, Status, Channel, Disposable, SystemStatus, FRAME_WRAP } from "../types";
import { MidiBus } from "../bus/bus";
import { Midi } from "../api";
import { MidiOutputPort } from "../device/port";
import { TransportController } from "./transport-controller";
import { TransportAnchor } from "../../core/types";
import { addWorkletModuleOnce } from "../../runtime/worklet-modules";

const HALF_WRAP = 1 << 23;

/**
 * Flush sends (note-offs, CC 123) are stamped this far ahead: in-flight
 * future-stamped note-ons (scheduler lookahead ≈ 24 ms) must play BEFORE
 * their release where `MIDIOutput.clear()` is not implemented — an off that
 * lands first leaves the late on hanging, the exact bug the flush exists
 * to prevent. With clear() the queue is already empty and the delay is
 * just inaudible.
 */
const FLUSH_DELAY_MS = 40;

/** All-notes-off controller (the belt-and-braces after tracked offs). */
const CC_ALL_NOTES_OFF = 123;

/**
 * Map a scheduled AudioContext frame (mod 2^24; 0 = play now) to the
 * DOMHighResTimeStamp `MIDIOutput.send` wants — item 22's audible-onset
 * mapping inverted: `getOutputTimestamp()` pins context time to performance
 * time at the OUTPUT, so hardware fires when the rack's own render of that
 * frame is audible. A due-or-past frame returns 0 (send now).
 */
export function frameToPerformanceMs(ctx: AudioContext, frame: number): number {
  if (frame === 0) return 0;
  const ts = ctx.getOutputTimestamp();
  // Before playback some implementations report an empty timestamp pair —
  // fall back to the raw clocks (no output-latency correction, still sane).
  const contextTime = typeof ts.contextTime === "number" && ts.contextTime > 0 ? ts.contextTime : ctx.currentTime;
  const performanceTime = typeof ts.performanceTime === "number" && ts.performanceTime > 0 ? ts.performanceTime : performance.now();

  const sr = ctx.sampleRate;
  let dist = (frame - ((contextTime * sr) % FRAME_WRAP)) % FRAME_WRAP;
  if (dist < -HALF_WRAP) dist += FRAME_WRAP;
  if (dist > HALF_WRAP) dist -= FRAME_WRAP;
  if (dist <= 0) return 0;
  return performanceTime + (dist / sr) * 1000;
}

/**
 * A context TIME (seconds) to a performance stamp through a STABLE base pair
 * — the clock-out variant of frameToPerformanceMs. Re-reading
 * getOutputTimestamp per batch wobbles the mapping by its quantization
 * (~±0.5 ms), which would ride every 0xF8 as spacing jitter; one held base
 * keeps tick spacing mathematically exact, and the base re-syncs only when
 * the clocks have genuinely drifted apart.
 */
const BASE_RESYNC_MS = 2;

class ContextClockMap {
  private baseCtx = -1;
  private basePerf = 0;

  constructor(private readonly ctx: AudioContext) {}

  reset(): void {
    this.baseCtx = -1;
  }

  toPerformanceMs(t: number): number {
    const ts = this.ctx.getOutputTimestamp();
    const contextTime = typeof ts.contextTime === "number" && ts.contextTime > 0 ? ts.contextTime : this.ctx.currentTime;
    const performanceTime = typeof ts.performanceTime === "number" && ts.performanceTime > 0 ? ts.performanceTime : performance.now();
    if (this.baseCtx < 0 || Math.abs(performanceTime - (this.basePerf + (contextTime - this.baseCtx) * 1000)) > BASE_RESYNC_MS) {
      this.baseCtx = contextTime;
      this.basePerf = performanceTime;
    }
    const ms = this.basePerf + (t - this.baseCtx) * 1000;
    return ms > 0 ? ms : 0;
  }
}

interface OutRoute {
  busChannel: Channel;
  portName: string | null;
  hwChannel: Channel;
  /** Resolved live port — null while the named port is unplugged (the route
   * ghosts, the item-26 idiom) or while portName is null (OFF). */
  port: MidiOutputPort | null;
  /** Sounding notes forwarded and not yet released: (hwChannel << 8) | note. */
  sounding: Set<number>;
}

/**
 * The out-lane of the main bus: per-slot routes forward bus events to
 * hardware with the channel rewritten and the frame stamp converted to a
 * future `MIDIOutput.send` timestamp, so gear hears the same lookahead the
 * instrument rings do. Soft-thru falls out of the junction: ANY event on the
 * route's bus channel goes out — a sequencer's schedule and a played
 * keyboard alike. One instance, shell-owned (the TransportController
 * pattern).
 *
 * Hygiene: every forwarded note-on is tracked per route and flushed —
 * clear() (cancels queued future ons where implemented), tracked offs, then
 * CC 123 — on transport stop, retarget, OFF, eject and page hide. A DAW that
 * leaves gear droning fails the ear test by definition.
 */
export class MidiOutSender {
  private readonly ctx: AudioContext;
  private readonly midi: Midi;
  private readonly transport: TransportController;
  private readonly routes = new Map<string, OutRoute>();
  private subscription: Disposable | null = null;
  /** Patchbay gate: a port this rejects is as good as unplugged here. */
  private portFilter: (name: string) => boolean = () => true;

  private readonly onTransportState = (e: Event): void => {
    if (!(e as CustomEvent).detail?.playing) this.flushAll();
  };

  constructor(ctx: AudioContext, bus: MidiBus, midi: Midi, transport: TransportController) {
    this.ctx = ctx;
    this.midi = midi;
    this.transport = transport;
    this.subscription = bus.subscribe(this.onEvent);
    this.transport.addEventListener("transport-state", this.onTransportState);
  }

  /** Create or update a slot's route. A port or channel change flushes the
   * old target first — a retarget never strands a sounding note. */
  setRoute(slotId: string, busChannel: Channel, portName: string | null, hwChannel: Channel): void {
    let route = this.routes.get(slotId);
    if (!route) {
      route = { busChannel, portName, hwChannel, port: null, sounding: new Set() };
      this.routes.set(slotId, route);
    } else if (route.portName !== portName || route.hwChannel !== hwChannel) {
      this.flushRoute(route);
    }
    route.busChannel = busChannel;
    route.portName = portName;
    route.hwChannel = hwChannel;
    this.resolveRoute(route);
  }

  removeRoute(slotId: string): void {
    const route = this.routes.get(slotId);
    if (!route) return;
    this.flushRoute(route);
    this.routes.delete(slotId);
  }

  /** Hot-plug: re-attach vanished names, drop tracking for gone ports. */
  resolvePorts(): void {
    for (const route of this.routes.values()) this.resolveRoute(route);
  }

  /** The patchbay's output toggles: a disabled port is treated as absent
   * (routes ghost until it is re-enabled). Re-resolves immediately. */
  setPortFilter(filter: (name: string) => boolean): void {
    this.portFilter = filter;
    this.resolvePorts();
  }

  flushAll(): void {
    for (const route of this.routes.values()) this.flushRoute(route);
  }

  dispose(): void {
    this.flushAll();
    this.subscription?.dispose();
    this.subscription = null;
    this.transport.removeEventListener("transport-state", this.onTransportState);
    this.routes.clear();
  }

  private resolveRoute(route: OutRoute): void {
    const prev = route.port;
    route.port = route.portName ? this.findPort(route.portName) : null;
    // The route lost its port with notes possibly sounding. UNPATCHED
    // (patchbay toggle) the old port still works — release through it;
    // UNPLUGGED the sends throw into a closed port and tracking just
    // resets, so a re-plug never receives stale releases.
    if (prev && route.port !== prev) {
      try {
        this.flushThrough(prev, route);
      } catch {
        route.sounding.clear();
      }
    }
  }

  private findPort(name: string): MidiOutputPort | null {
    if (!this.portFilter(name)) return null;
    // Exact-name match (the clock-source rule): substring matching could
    // re-attach a stored route to the wrong port of a multi-port interface.
    for (const port of this.midi.devices.outputs.values()) {
      if (port.name === name) return port;
    }
    return null;
  }

  private onEvent = (event: MidiEvent): void => {
    for (const route of this.routes.values()) {
      if (!route.port || route.busChannel !== event.channel) continue;
      // Loop guard: never echo a device's own notes back at it.
      if (event.source === route.portName) continue;
      // Two slots aliasing the same (port, channel) forward once.
      if (this.isDuplicateTarget(route, event.channel)) continue;

      const ts = frameToPerformanceMs(this.ctx, event.frame ?? 0);
      route.port.sendRaw(event.status, route.hwChannel, event.data1, event.data2, ts);

      const key = (route.hwChannel << 8) | event.data1;
      if (event.status === Status.NOTE_ON && event.data2 > 0) {
        route.sounding.add(key);
      } else if (event.status === Status.NOTE_OFF || (event.status === Status.NOTE_ON && event.data2 === 0)) {
        route.sounding.delete(key);
      }
    }
  };

  private isDuplicateTarget(route: OutRoute, busChannel: Channel): boolean {
    for (const other of this.routes.values()) {
      if (other === route) return false;
      if (other.port === route.port && other.busChannel === busChannel && other.hwChannel === route.hwChannel) {
        return true;
      }
    }
    return false;
  }

  private flushRoute(route: OutRoute): void {
    if (!route.port) {
      route.sounding.clear();
      return;
    }
    this.flushThrough(route.port, route);
  }

  private flushThrough(port: MidiOutputPort, route: OutRoute): void {
    port.clear();
    const at = performance.now() + FLUSH_DELAY_MS;
    for (const key of route.sounding) {
      port.sendRaw(Status.NOTE_OFF, ((key >> 8) & 0x0f) as Channel, key & 0x7f, 0, at);
    }
    route.sounding.clear();
    port.sendRaw(Status.CONTROL_CHANGE, route.hwChannel, CC_ALL_NOTES_OFF, 0, at);
  }
}

/** Clock-out top-up horizon: ticks are future-stamped this far ahead, so the
 * ~10.7 ms worklet pump cadence never starves it, hidden tabs included. */
const CLOCK_HORIZON_S = 0.3;

/**
 * The mirror of item 26's ClockFollower: 0xF8 at 24 ppqn broadcast to every
 * connected output (minus the active clock-IN source — the feedback guard),
 * 0xFA/0xFC on transport edges. Tick k's time is derived ABSOLUTELY from the
 * transport anchor — anchorTime + k·(60/bpm)/24, never an accumulator (the
 * LFO phase rule) — so setBpm re-anchors stay phase-continuous: the next
 * index is recomputed from the time already scheduled through. The top-up
 * pump rides MOTION's "automation" worklet tick clock (hidden tabs clamp
 * main-thread timers, not worklet ports), running only while enabled AND
 * playing.
 */
export class ClockOutSender {
  private readonly ctx: AudioContext;
  private readonly transport: TransportController;
  private readonly midi: Midi;

  private enabled = false;
  private excludedPort: string | null = null;
  /** Patchbay gate, like the note sender's: disabled ports hear no clock. */
  private portFilter: (name: string) => boolean = () => true;

  private anchorTime = 0;
  private bpm = 120;
  private playing = false;

  private nextTick = 0;
  private scheduledThrough = 0;

  private node: AudioWorkletNode | null = null;
  private pull: GainNode | null = null;
  private nodeReady: Promise<void> | null = null;
  private disposed = false;
  private readonly clockMap: ContextClockMap;

  constructor(ctx: AudioContext, transport: TransportController, midi: Midi) {
    this.ctx = ctx;
    this.transport = transport;
    this.midi = midi;
    this.clockMap = new ContextClockMap(ctx);
    this.transport.observe(this);
  }

  /** ClockObserver — fires on start, stop and every tempo re-anchor. */
  onClock(anchor: TransportAnchor, playing: boolean): void {
    const wasPlaying = this.playing;
    this.anchorTime = anchor.contextTime;
    this.bpm = anchor.bpm;
    this.playing = playing;

    if (this.enabled) {
      if (playing && !wasPlaying) {
        this.beginRun();
      } else if (!playing && wasPlaying) {
        this.endRun();
      } else if (playing) {
        // Re-anchor (tempo change): keep ticking from just past what is
        // already scheduled — phase-continuous, no double or missing tick.
        const tickLen = 60 / (this.bpm * 24);
        this.nextTick = Math.max(0, Math.floor((this.scheduledThrough - this.anchorTime) / tickLen) + 1);
        this.pump();
      }
    }
    this.updateRunGate();
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    if (on) {
      void this.ensureNode();
      // Enabled mid-play: gear joins now (0xFA + ticks from here) — it may
      // land off the rack's downbeat; stop/start realigns.
      if (this.playing) this.beginRun(this.ctx.currentTime);
    } else if (this.playing) {
      this.endRun();
    }
    this.updateRunGate();
  }

  /** The active clock-IN source port never receives our clock back. */
  setExcludedPort(name: string | null): void {
    this.excludedPort = name;
  }

  setPortFilter(filter: (name: string) => boolean): void {
    this.portFilter = filter;
  }

  dispose(): void {
    this.disposed = true;
    if (this.enabled && this.playing) this.endRun();
    this.transport.unobserve(this);
    this.node?.port.postMessage({ type: "__dispose" });
    this.node?.disconnect();
    this.pull?.disconnect();
    this.node = null;
    this.pull = null;
  }

  private beginRun(from = this.anchorTime): void {
    const tickLen = 60 / (this.bpm * 24);
    this.scheduledThrough = from - 1e-6;
    this.nextTick = Math.max(0, Math.ceil((this.scheduledThrough - this.anchorTime) / tickLen));
    this.clockMap.reset();
    const startAt = this.clockMap.toPerformanceMs(from);
    for (const port of this.targets()) port.sendRealtime(SystemStatus.START, startAt);
    this.pump();
  }

  private endRun(): void {
    for (const port of this.targets()) {
      // clear() also cancels this port's queued note sends — the note
      // routes flush right after (transport-state fires after observers),
      // re-sending their releases with fresh stamps.
      port.clear();
      port.sendRealtime(SystemStatus.STOP, 0);
    }
    this.scheduledThrough = 0;
    this.nextTick = 0;
  }

  private pump(): void {
    if (!this.enabled || !this.playing) return;
    const tickLen = 60 / (this.bpm * 24);
    const horizon = this.ctx.currentTime + CLOCK_HORIZON_S;
    let t = this.anchorTime + this.nextTick * tickLen;
    while (t <= horizon) {
      if (t > this.scheduledThrough) {
        const at = this.clockMap.toPerformanceMs(t);
        for (const port of this.targets()) port.sendRealtime(SystemStatus.TIMING_CLOCK, at);
        this.scheduledThrough = t;
      }
      this.nextTick++;
      t = this.anchorTime + this.nextTick * tickLen;
    }
  }

  private *targets(): IterableIterator<MidiOutputPort> {
    for (const port of this.midi.devices.outputs.values()) {
      if (port.name !== this.excludedPort && this.portFilter(port.name)) yield port;
    }
  }

  // --- The pump clock (MOTION's throttle-proof metronome, reused) ---

  private ensureNode(): Promise<void> {
    if (this.nodeReady) return this.nodeReady;
    this.nodeReady = addWorkletModuleOnce(this.ctx, "automation-processor.js").then(() => {
      if (this.disposed) return;
      this.node = new AudioWorkletNode(this.ctx, "automation", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      this.pull = new GainNode(this.ctx, { gain: 0 });
      this.node.connect(this.pull).connect(this.ctx.destination);
      this.node.port.onmessage = (e) => {
        if (e.data?.type === "__tick") this.pump();
      };
      this.updateRunGate();
    });
    return this.nodeReady;
  }

  private updateRunGate(): void {
    this.node?.port.postMessage({ type: "__run", on: this.enabled && this.playing });
  }
}
