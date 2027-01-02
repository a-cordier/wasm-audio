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

import { MidiEvent, Channel } from "../midi/types";
import { MidiBus } from "../midi/bus/bus";
import type { MixerCore } from "../mixer/mixer-core";
import type { ChannelStripState } from "../mixer/types";

/** Browser grouping; effect/module arrive with roadmap items 5-7, the
 * mixer-as-gear with item 29. */
export type DeviceKind = "instrument" | "sequencer" | "effect" | "module" | "input" | "mixer";

export interface PluginDescriptor {
  readonly id: string;
  readonly name: string;
  /** How the device browser groups and labels this device. */
  readonly kind: DeviceKind;
  /** Accent for browser chips: a CSS color or var() reference. */
  readonly accent?: string;
  /** MIDI role (kept separate from kind: a sequencer is a midi-source).
   * "control" is neither: a device that emits no audio and no MIDI (kind
   * "module" automation sources) — it takes no MIDI channels and is never
   * a sequencer's default target. */
  readonly type: "instrument" | "midi-source" | "control";
  /** Desk sizing: true lets the slot shrink to the device's natural
   * content width (a compact pedal next to a full-width synth); absent,
   * the slot keeps the shared --rack-slot-width footprint. */
  readonly naturalWidth?: boolean;
}

export interface Plugin {
  readonly descriptor: PluginDescriptor;
  init(ctx?: AudioContext): void | Promise<void>;
  getState(): unknown;
  loadState(state: unknown): void;
  dispose(): void;
}

export interface MidiConsumer {
  receive(event: MidiEvent): void;
}

export interface AudioProducer {
  connectAudio(destination: AudioNode): void;
  disconnectAudio(): void;
  getOutputNode(): AudioNode;
}

export interface MidiProducer {
  connectMidiOutput(bus: MidiBus): void;
  setOutputChannel(channel: Channel): void;
}

/** A device that processes audio it is FED (kind:"effect"): exposes the
 * input node the mixer's send buses sum into, alongside its AudioProducer
 * output (which routes to its return channel like any device). */
export interface AudioEffect {
  getInputNode(): AudioNode;
  /**
   * Routing told the device where it sits (item 30): on a SEND loop (false
   * — full wet, the dry signal stays on the sending strips) or INSERTED in
   * series on a feeder (true — the device is the whole signal, so its own
   * MIX blends dry and wet). Not device state: the shell calls it, never a
   * preset. Called while the device is off every audible path, so it may
   * snap.
   */
  setInserted(on: boolean): void;
  /**
   * The device's dry/wet, raw 0..127 — the knob a strip's insert slot
   * turns (and the panel's BLEND zone). Every change, from any writer, is
   * announced on the plugin as a `MIX_CHANGED` event.
   */
  getMix(): number;
  setMix(raw: number): void;
  /** MIX in the default patch — the slot knob's double-click target. */
  readonly defaultMix: number;
}

/** Fired on an AudioEffect plugin (an EventTarget) when its MIX moved. */
export const MIX_CHANGED = "mix-changed";

/**
 * A mixer device (kind:"mixer", item 29 fork B2): today's engine API as the
 * device's API. Each instance owns one MixerCore — channels, EQ, pan,
 * mute/solo, meters, the ramp discipline, all per core, as are the solo
 * scope and the 16-channel cap. Channel ids stay FEEDER slot ids (globally
 * unique), so `mix:` automation addresses, `chan:` capture taps and
 * `slot:voice` aux keys survive verbatim. The device's own level in its
 * parent console IS its strip there: no local master LEVEL —
 * `getOutputNode()` is the plain sum of its strips, routed by the shell
 * like any device — then through its LOCAL MASTER strip (item 30): the
 * shell's `masterKey` insert chain, then the device's own EQ, fader and
 * mute (`routeMaster`), saved with the device.
 */
export interface MixerDevice extends Plugin {
  /** Open a strip for a feeding device. False = the core is full (the
   * caller warns and falls through / aborts). Idempotent per feeder. */
  addFeed(
    feederId: string,
    label: string,
    node: AudioNode | null,
    restored?: ChannelStripState,
    accent?: string
  ): boolean;
  /** Tear the feeder's strip down — ramped, as removeChannel always was. */
  removeFeed(feederId: string): Promise<void>;
  relabelFeed(feederId: string, label: string): void;
  getOutputNode(): AudioNode;
  /**
   * The mixer's LOCAL MASTER strip, routed by the shell. `insertTail` is
   * the tail of the master's insert chain (the shell's `masterKey` feed
   * edge on `getOutputNode()`); the device runs it through its master
   * strip — EQ → fader/mute → meter, the channel order — and returns the
   * node carrying what LEAVES the mixer. Idempotent per tail. `key` is
   * the chain's insert key: the MASTER strip's INSERTS address.
   */
  routeMaster(insertTail: AudioNode, key: string): AudioNode;
  /** The local master's insert key, once the shell has routed the mixer. */
  readonly masterKey: string | null;
  /** The channel fabric itself — the board renders it, the shell reads
   * strips off it for persistence. */
  readonly core: MixerCore;
}

export type InstrumentPlugin = Plugin & MidiConsumer & AudioProducer;
export type MidiSourcePlugin = Plugin & MidiProducer;

export function isInstrumentPlugin(plugin: Plugin): plugin is InstrumentPlugin {
  return plugin.descriptor.type === "instrument";
}

export function isMidiSourcePlugin(plugin: Plugin): plugin is MidiSourcePlugin {
  return plugin.descriptor.type === "midi-source";
}

// --- Core feature interfaces (optional capabilities) ---

export interface LearnableParam {
  id: number;
  name: string;
}

export interface Learnable {
  getLearnableParams(): LearnableParam[];
  handleControlChange(paramId: number, value: number): void;
}

/**
 * Fired on a Learnable plugin (an EventTarget) when what a control id writes
 * in its state has changed: BEATNIK's TUN, DEC and LVL move between a voice's
 * synth values and its sample's when the voice changes source. The
 * ParamDirectory listens, and automation holds on that device learn their
 * address again — without it a control that moved keeps protecting its old
 * state field and the sweep is saved through the new one.
 */
export const CONTROL_MAP_CHANGED = "control-map-changed";

/**
 * Plugins whose persistence must be scoped to the hosting slot implement this;
 * the host calls setSlotId before init() so state loads under the right key.
 */
export interface SlotAware {
  setSlotId(slotId: string): void;
  /**
   * Drop the slot-scoped stored state. The shell calls it after dispose()
   * whenever the slot leaves the rack (eject, preset switch): slot ids are
   * reused across presets, so a lingering key would bleed into whichever
   * device next mounts under the same id.
   */
  forgetPersisted(): void;
}

/**
 * Sequencer-kind devices whose playing pattern and mute state can be driven
 * externally (the song module), optionally targeted at an exact AudioContext
 * frame (mod 2^24; 0 or omitted = apply now through the ordinary path). The
 * device's worklet applies a targeted change sample-exactly on its own grid,
 * so a scene boundary lands on the bar regardless of main-thread timing.
 */
export interface PatternAddressable {
  readonly patternCount: number;
  readonly selectedPattern: number;
  /** The pattern's name in the DEVICE's own vocabulary ("B1" on sequels'
   * bank×pad selector) — conductors like SONG render cells and pickers from
   * this, so every column speaks its device's dialect, never a baked-in one. */
  patternLabel(index: number): string;
  selectPatternAt(index: number, frame?: number): void;
  setMuteAt(muted: boolean, frame?: number): void;
  isMuted(): boolean;
  patternHasContent(index: number): boolean;
}

/**
 * A shared timing reference from the master transport: beat 0 sits at
 * `contextTime` on the AudioContext clock (`startFrame` is the same instant
 * as a frame, for sample-aligned worklet starts). Children derive every beat
 * from it — the master and all children share the audio clock, so there is
 * no drift and no performance.now() mixing.
 */
export interface TransportAnchor {
  contextTime: number;
  bpm: number;
  startFrame: number;
}

/**
 * Where a device that is synced while the master already runs enters the
 * timeline: at `frame`, which is master beat `beat`, inside a pattern that
 * started on master beat `patternBeat` (0, or the bar SONG landed it on). From
 * there it plays what it would be playing had it started with the master.
 */
export interface TransportJoin {
  frame: number;
  beat: number;
  patternBeat: number;
}

/**
 * Devices that can follow the master transport ("child" clock mode). The
 * master is one command source; a device's own controls remain another (the
 * mother/child model — local starts quantize to the master's beat). Future
 * external sources (MIDI clock in) drive the same interface.
 */
export interface TransportChild {
  /** `join` is set when the master was already running: enter there, in line
   * with the timeline, instead of starting over from the downbeat. */
  onMasterStart(anchor: TransportAnchor, join?: TransportJoin): void;
  onMasterStop(): void;
  onMasterTempo(bpm: number): void;
}

/**
 * A passive listener on the master clock — the tempo feed for in-engine
 * modulation (synced instrument LFOs). Unlike TransportChild (the per-slot
 * SYNC opt-in, which renders the slot SYNC button and quantizes launches),
 * observers are wired unconditionally at mount: the clock always flows, and
 * the device's own controls (an LFO's SYNC toggle) decide whether it is
 * used. onClock fires with the anchor already in place — after
 * beginPlayback, after stop, after the setBpm re-anchor — and once
 * immediately on observe, so a processor can derive beats locally from
 * `(currentFrame − anchor.startFrame)` every block with no further messages.
 */
export interface ClockObserver {
  onClock(anchor: TransportAnchor, playing: boolean): void;
}

export interface PresetEntry {
  name: string;
  state: unknown;
}

export interface HasPresets {
  getFactoryPresets(): PresetEntry[];
}

/** One separate out of a multi-voice device (a drum machine's "KICK OUT"). */
export interface AuxOutput {
  /** Stable per-device id (e.g. the voice name) — the shell keys the mixer
   * channel `${slotId}:${id}`, so it must never contain a ":". */
  id: string;
  /** Strip nameplate label ("KICK"). */
  label: string;
  /** Permanently-connected output node for this voice. */
  node: AudioNode;
}

/**
 * Separate outs: a device that can route individual voices onto their own
 * mixer strips. `getAuxOutputs()` returns the DESIRED set (only the routed
 * voices); the device dispatches "aux-outputs-changed" whenever it changes,
 * and the shell reconciles mixer channels against it, confirming each one
 * through `setAuxActive` — a cap refusal reverts the device's toggle.
 */
export interface HasAuxOutputs {
  getAuxOutputs(): AuxOutput[];
  setAuxActive(id: string, active: boolean): void;
}

export function isLearnable(plugin: Plugin): plugin is Plugin & Learnable {
  return "getLearnableParams" in plugin && "handleControlChange" in plugin;
}

/**
 * Capability check, deliberately duck-typed rather than keyed on
 * descriptor.type: a plugin can be a MIDI source AND a destination (the
 * sequencer records what it is fed), which the two-value type union cannot
 * express.
 */
export function isMidiConsumer(plugin: Plugin): plugin is Plugin & MidiConsumer {
  return "receive" in plugin;
}

export function hasPresets(plugin: Plugin): plugin is Plugin & HasPresets {
  return "getFactoryPresets" in plugin;
}

export function isSlotAware(plugin: Plugin): plugin is Plugin & SlotAware {
  return "setSlotId" in plugin;
}

/**
 * Duck-typed like isMidiConsumer: descriptor.type cannot express a MIDI source
 * that also produces audio (the sequencer's metronome click).
 */
export function isAudioProducer(plugin: Plugin): plugin is Plugin & AudioProducer {
  return "getOutputNode" in plugin;
}

export function isAudioEffect(plugin: Plugin): plugin is Plugin & AudioEffect {
  return "getInputNode" in plugin;
}

export function isMixerDevice(plugin: Plugin): plugin is MixerDevice {
  return "addFeed" in plugin;
}

export function isAuxOutputProvider(plugin: Plugin): plugin is Plugin & HasAuxOutputs {
  return "getAuxOutputs" in plugin;
}

export function isTransportChild(plugin: Plugin): plugin is Plugin & TransportChild {
  return "onMasterStart" in plugin && "onMasterTempo" in plugin;
}

export function isClockObserver(plugin: Plugin): plugin is Plugin & ClockObserver {
  return "onClock" in plugin;
}

export function isPatternAddressable(plugin: Plugin): plugin is Plugin & PatternAddressable {
  return "selectPatternAt" in plugin && "setMuteAt" in plugin;
}
