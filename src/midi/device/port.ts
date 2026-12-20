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

import { MidiEvent, MidiSource, MidiTarget, RouteFilter, Disposable, Channel, Status, RealtimeListener } from "../types";
import { decode, decodeInto } from "../codec/decode";

/**
 * Wraps a Web MIDI API MIDIInput as a MidiSource.
 * Parses incoming bytes and feeds events to connected targets.
 */
export class MidiInputPort implements MidiSource {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;

  private readonly port: MIDIInput;
  private readonly connections: { target: MidiTarget; filter?: RouteFilter }[] = [];
  // System-realtime lane (bytes ≥ 0xF8): a 24 ppqn clock stream must never
  // become MidiEvents fanning out through the bus — listeners here get the
  // raw byte + hardware timestamp and nothing else (the ClockFollower).
  private readonly realtimeListeners: RealtimeListener[] = [];
  /** performance.now() of the last message — the patchbay's activity LED
   * reads it at rAF rate while the panel is open; one number write here. */
  lastActivity = 0;
  private readonly decodeBuffer: MidiEvent = {
    status: Status.NOTE_ON,
    channel: 0 as Channel,
    data1: 0,
    data2: 0,
    timestamp: 0,
    source: "",
  };

  constructor(port: MIDIInput) {
    this.port = port;
    this.id = port.id;
    this.name = port.name ?? "Unknown";
    this.manufacturer = port.manufacturer ?? "";
    this.decodeBuffer.source = this.name;
    this.port.onmidimessage = this.onMessage;
  }

  connect(target: MidiTarget, filter?: RouteFilter): Disposable {
    const entry = { target, filter };
    this.connections.push(entry);
    return {
      dispose: () => {
        const idx = this.connections.indexOf(entry);
        if (idx !== -1) {
          this.connections[idx] = this.connections[this.connections.length - 1];
          this.connections.pop();
        }
      },
    };
  }

  /**
   * Subscribe to system-realtime bytes (0xF8 clock, 0xFA/0xFB/0xFC
   * start/continue/stop…). Web MIDI delivers each as its own one-byte
   * message, so they are peeled here before the channel codec (which
   * drops ≥ 0xF0) and never enter the bus.
   */
  connectRealtime(listener: RealtimeListener): Disposable {
    this.realtimeListeners.push(listener);
    return {
      dispose: () => {
        const idx = this.realtimeListeners.indexOf(listener);
        if (idx !== -1) this.realtimeListeners.splice(idx, 1);
      },
    };
  }

  disconnect(): void {
    this.port.onmidimessage = null;
    this.connections.length = 0;
    this.realtimeListeners.length = 0;
  }

  private onMessage = (e: MIDIMessageEvent): void => {
    this.lastActivity = performance.now();
    const data = e.data as Uint8Array;
    if (data.length > 0 && data[0] >= 0xf8) {
      for (let i = 0, len = this.realtimeListeners.length; i < len; i++) {
        this.realtimeListeners[i](data[0], e.timeStamp);
      }
      return;
    }
    if (!decodeInto(data, e.timeStamp, this.decodeBuffer)) return;

    for (let i = 0, len = this.connections.length; i < len; i++) {
      const conn = this.connections[i];
      if (this.matchesFilter(conn.filter)) {
        conn.target.receive(this.decodeBuffer);
      }
    }
  };

  private matchesFilter(filter?: RouteFilter): boolean {
    if (!filter) return true;

    if (filter.channel !== undefined) {
      if (Array.isArray(filter.channel)) {
        if (!filter.channel.includes(this.decodeBuffer.channel)) return false;
      } else if (filter.channel !== this.decodeBuffer.channel) {
        return false;
      }
    }

    if (filter.status !== undefined) {
      if (Array.isArray(filter.status)) {
        if (!filter.status.includes(this.decodeBuffer.status)) return false;
      } else if (filter.status !== this.decodeBuffer.status) {
        return false;
      }
    }

    return true;
  }
}

/**
 * Wraps a Web MIDI API MIDIOutput as a MidiTarget.
 * Receives MIDI events and serializes them to the hardware output.
 */
export class MidiOutputPort implements MidiTarget {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;

  private readonly port: MIDIOutput;
  private readonly sendBuf3 = new Uint8Array(3);
  private readonly sendBuf2 = new Uint8Array(2);
  private readonly sendBuf1 = new Uint8Array(1);
  /** performance.now() of the last send (queue time for future-stamped
   * sends) — the patchbay's activity LED. */
  lastActivity = 0;

  constructor(port: MIDIOutput) {
    this.port = port;
    this.id = port.id;
    this.name = port.name ?? "Unknown";
    this.manufacturer = port.manufacturer ?? "";
  }

  receive(event: MidiEvent): void {
    this.sendRaw(event.status, event.channel, event.data1, event.data2, event.timestamp);
  }

  /**
   * Channel-voice send without a MidiEvent object — the hot path for the
   * out-forwarder, which rewrites the channel and must not mutate the bus's
   * shared event. `timestamp` is a DOMHighResTimeStamp; a future value asks
   * the MIDI subsystem to hold the bytes until then (the out-lane lookahead),
   * 0/absent sends now.
   */
  sendRaw(status: Status, channel: Channel, data1: number, data2: number, timestamp = 0): void {
    this.lastActivity = performance.now();
    const statusByte = (status << 4) | channel;

    if (status === Status.PROGRAM_CHANGE || status === Status.CHANNEL_AFTERTOUCH) {
      this.sendBuf2[0] = statusByte;
      this.sendBuf2[1] = data1;
      this.port.send(this.sendBuf2, timestamp);
    } else {
      this.sendBuf3[0] = statusByte;
      this.sendBuf3[1] = data1;
      this.sendBuf3[2] = data2;
      this.port.send(this.sendBuf3, timestamp);
    }
  }

  /** System-realtime send (0xF8 clock, 0xFA/0xFC start/stop): one raw byte,
   * optionally future-stamped — the out mirror of `connectRealtime`. */
  sendRealtime(byte: number, timestamp = 0): void {
    this.lastActivity = performance.now();
    this.sendBuf1[0] = byte;
    this.port.send(this.sendBuf1, timestamp);
  }

  /** Cancel queued future-stamped sends. Guarded: `MIDIOutput.clear()` is in
   * the spec but not every browser ships it — absent, the pending bytes play
   * out and the caller's explicit note-offs (sent after) still land last. */
  clear(): void {
    const port = this.port as { clear?: () => void };
    if (typeof port.clear === "function") {
      port.clear();
    }
  }

  disconnect(): void {
    this.port.close();
  }
}
