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
import { LitElement, html, css, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

import { createMidi, Midi } from "../midi/api";
import { MidiBus } from "../midi/bus/bus";
import { KeyboardController, KbTarget } from "../midi/keyboard";
import { Channel, Disposable } from "../midi/types";
import { AccessState } from "../midi/device/manager";

import { SlotConfig, createBranchSlot, createLeafSlot, collectLeafSlots, insertHostId, masterKey, pinInserts } from "../core/slot";
import { pluginRegistry, PluginRegistration } from "../core/plugin-registry";
import type { Plugin, InstrumentPlugin, MixerDevice, AudioEffect } from "../core/types";
import { isInstrumentPlugin, isMixerDevice, isSlotAware, isAudioProducer, isAudioEffect, isAuxOutputProvider, isClockObserver, isMidiConsumer, isMidiSourcePlugin, isTransportChild } from "../core/types";
import { RackSession, RackSlotEntry, detachSession, loadRackSession, saveRackSession } from "../core/rack-storage";
import {
  AppPreset,
  INIT_PRESET_ID,
  PRESET_NAME_MAX,
  factoryPresets,
  isReadOnlyPreset,
  defaultPresetName,
  initSession,
  loadPresets,
  newPresetId,
  sanitizePresetName,
  buildPresetBundle,
  parsePresetBundle,
  savePresets,
  toPresetSession,
  BundleSamples,
  EXPORT_SAMPLE_MAX_BYTES,
} from "../core/preset-storage";
import { getSample, putSampleBytes, bytesToBase64, base64ToBytes } from "../core/sample-store";
import { getBindingManager } from "../control/binding-manager";
import { getParamDirectory } from "../control/param-directory";
import { MidiControlAdapter } from "../control/adapters/midi-adapter";

import { MixerCore, OutputStage, ChannelStripState, stripTargetId, getRoutingService, FeedEdges } from "../mixer";
import type { InsertNodes, InsertRef } from "../mixer";
import { TransportController } from "../midi/transport/transport-controller";
import { ClockFollower } from "../midi/transport/clock-follower";
import { MidiOutSender, ClockOutSender } from "../midi/transport/midi-out";
import { DevicePicker, PickerAnchor } from "./device-picker";
import { installStepperHold } from "./common/controls/stepper-hold";
import "./midi-panel";
import { addWorkletModuleOnce } from "../runtime/worklet-modules";

import "./device-slot/device-slot";
import type { DeviceSlot } from "./device-slot/device-slot";
import "./device-browser";
import "./transport-bar";
import "./preset-bar";
import "./theme-bar";
import { setTheme, setDensity, sanitizeThemeId, sanitizeDensity } from "../theme/theme-controller";
import type { ThemeId } from "../theme/tokens.css";
import type { PresetBar } from "./preset-bar";
import "./output-strip";
import "./control-readout-element";
import "../instruments/polyticks/register";
import "../instruments/monolog/register";
import "../instruments/sequels/register";
import "../instruments/beatnik/register";
import "../instruments/dischord/register";
import "../instruments/rudiment/register";
import "../instruments/rollmops/register";
import "../instruments/grainfield/register";
import "../devices/echo/register";
import "../devices/drive/register";
import "../devices/chorus/register";
import "../devices/verb/register";
import "../devices/tape/register";
import "../devices/leatherface/register";
import "../devices/audio-in/register";
import "../devices/automation/register";
import "../devices/song/register";
import "../devices/console/register";

const SESSION_SAVE_DEBOUNCE_MS = 500;

/** Every sample-store id the sessions reference (via each plugin's
 * registration hook), read from IndexedDB and base64-packed for the export
 * bundle. Over-cap or unreadable samples are skipped — the preset still
 * travels and lands "MISSING" on the other side, healable by a later
 * import. */
async function collectBundleSamples(sessions: RackSession[]): Promise<BundleSamples> {
  const ids = new Set<string>();
  for (const session of sessions) {
    for (const entry of session.slots) {
      const collect = pluginRegistry.get(entry.pluginId)?.collectSampleIds;
      if (!collect || entry.state == null) continue;
      try {
        for (const id of collect(entry.state)) ids.add(id);
      } catch {
        /* a malformed snapshot never blocks the export */
      }
    }
  }
  const samples: BundleSamples = {};
  for (const id of ids) {
    try {
      const record = await getSample(id);
      if (!record) continue;
      if (record.size > EXPORT_SAMPLE_MAX_BYTES) {
        console.warn(`preset export: sample ${record.name} exceeds the embed cap, exported as a reference only`);
        continue;
      }
      samples[id] = { name: record.name, type: record.type, data: bytesToBase64(record.bytes) };
    } catch (err) {
      console.warn("preset export: sample read failed", id, err);
    }
  }
  return samples;
}

/**
 * The DAW shell. Owns the rack (a mutable, persisted tree of slots), the
 * plugin lifecycle end to end (mount → instantiate → route; unmount → ramp
 * silent → dispose → unroute), mixer channel assignment, and the on-screen
 * keyboard targeting. device-slot elements only wire/unwire themselves —
 * their DOM disconnect is NOT unmount (keyed repeat moves elements on
 * reorder).
 */
@customElement("daw-element")
export class Daw extends LitElement {
  private audioContext = new AudioContext();
  /** The master transport ("mother" clock) — public so the transport bar and
   * console can drive it. */
  readonly transport = new TransportController(this.audioContext);
  private midi: Midi;
  private midiBus: MidiBus;
  private keyboard: KeyboardController;
  /** The permanent output stage (master/limiter/blackout + CLICK). The
   * channel fabrics live on the mounted mixer DEVICES now (item 29,
   * stage 2) — the shell only resolves which one a device feeds. */
  private outputStage: OutputStage;
  /** The unified routing DAG (fork F): mixers + effect buses, feed edges +
   * send edges, one canRoute law. */
  private graph = getRoutingService();
  /** Where each feeder currently lands: a mixer slot id, or null = OUT
   * (connected straight to the OutputStage input — the fall-through). */
  private feederTargets = new Map<string, string | null>();
  /** Nodes connected straight to the OutputStage input (fall-through),
   * keyed by channel key (slot id, or `slot:voice` for aux outs). */
  private fallThroughNodes = new Map<string, AudioNode>();
  /** The feed edges (item 30): one per feeder channel key, hosting the
   * effects inserted on that feeder. Mixers and the fall-through connect an
   * edge's TAIL, never the device's raw output. */
  private edges = new FeedEdges(this.audioContext);
  /** Live insert routing: effect slot id → the feeder channel key it sits
   * on. An effect in here has no bus, no return strip and no feed edge. */
  private insertLive = new Map<string, string>();
  /** Effects restored with an `insert` and not routed yet: the restore's
   * settling pass inserts them or opens them as SEND loops (a forward
   * reference to a feeder that mounts later must not bounce off a strip). */
  private insertPending = new Set<string>();
  /** Slots mid-eject — a device and its inserts never tear down twice. */
  private ejecting = new Set<string>();
  /** Reconcile passes run one at a time, in request order. */
  private insertPass: Promise<void> = Promise.resolve();
  /** Last known strip settings per channel key, for channels not currently
   * living on a core (fall-through, mid-retarget) — a device carries its
   * mix wherever it routes, and a save must still see it (fork C). */
  private stripCache = new Map<string, ChannelStripState>();
  /** External MIDI clock in (item 26): follows one input's realtime lane. */
  private clockFollower = new ClockFollower(this.transport);
  /** MIDI out (item 27): per-slot routes to hardware + clock broadcast. */
  private midiOut: MidiOutSender | null = null;
  private clockOutSender: ClockOutSender | null = null;

  private plugins = new Map<string, Plugin>();
  // One "aux-outputs-changed" listener per separate-outs device (by slot id).
  private auxListeners = new Map<string, EventListener>();
  private midiAdapter: MidiControlAdapter | null = null;

  @state()
  private slotTree: SlotConfig | null = null;

  @state()
  private ready = false;

  // The audio hardware is only allowed to spin up on a user gesture
  // (autoplay policy) — until then a power-on overlay covers the app, so
  // the spin-up cost is paid at the door, never on a downbeat.
  @state()
  private audioReady = false;

  private onAudioStateChange = () => {
    this.audioReady = this.audioContext.state === "running";
  };

  private powerOn = async () => {
    try {
      await this.audioContext.resume();
    } catch {
      // resume can only fail without a gesture; the click IS the gesture.
    }
    this.audioReady = this.audioContext.state === "running";
  };

  @state()
  private selectedSlotIds: Set<string> = new Set();

  // Workspace chrome state (persisted with the session).
  @state()
  private browserOpen = true;

  // Workspace look (U2): active skin + density step. Chrome, like the docks.
  @state()
  private uiTheme: ThemeId = "dark";

  @state()
  private uiDensity = 1;

  // External clock source: a stored input port NAME (null = INT). Chrome,
  // like the docks — persists on the session's ui field, never in presets.
  @state()
  private clockSource: string | null = null;

  // Connected MIDI input names, hot-plug-fed (the SOURCE stepper's cycle).
  @state()
  private midiInputNames: string[] = [];

  // Connected MIDI output names (the slots' HW steppers; CLK ghosts empty).
  @state()
  private midiOutputNames: string[] = [];

  // MIDI clock out — routing, not chrome: persists on the session's
  // transport block and travels with presets, unlike ui.clockSource.
  @state()
  private clockOutEnabled = false;

  // The patchbay (item 28): gesture-driven hardware access + per-port
  // patch toggles. The disabled sets are routing (travel with presets);
  // the opt-in flag is machine chrome (ui.midiEnabled).
  @state()
  private midiAccessState: AccessState = "off";

  @state()
  private midiPanelAnchor: PickerAnchor | null = null;

  @state()
  private disabledInputs: Set<string> = new Set();

  @state()
  private disabledOutputs: Set<string> = new Set();

  /** Owned bus taps per input port id — the patchbay's input toggles need
   * the Disposable the old fire-and-forget connect() discarded. */
  private inputBusTaps = new Map<string, Disposable>();

  /** The stored opt-in, kept so a save never wipes it on a launch where the
   * silent re-enable did not run (permission gone back to "prompt"). */
  private storedMidiOptIn = false;

  private kbSlotConfigs = new Map<string, KbTarget>();

  // App-level presets (item 12). The autosaved session is the working copy;
  // these are the named snapshots it can be saved to / opened from.
  @state()
  private presets: AppPreset[] = [];

  @state()
  private currentPresetId = INIT_PRESET_ID;

  @state()
  private presetDirty = false;

  /** Canonical JSON of the workspace as last opened/saved — dirty = differs. */
  private presetBaseline = "";
  /** Latest requested preset while a switch is in flight (switches queue). */
  private presetTarget: string | null = null;
  private presetSwitch: Promise<void> | null = null;
  /** True during teardown/remount: no partial workspace may be saved. */
  private switchingPreset = false;
  /** True while the restore mount loop runs: an explicit `feeds` naming a
   * mixer that mounts later in the loop is a forward reference, not a
   * vanished target — resolveTarget must not zero it mid-restore. */
  private restoringRack = false;

  private slotCounter = 0;
  private rowCounter = 0;
  private sessionSaveTimer: ReturnType<typeof setTimeout> | null = null;

  // First-gesture audio unlock: the context is born suspended (autoplay
  // policy) and the FIRST resume spins up the audio hardware — up to seconds
  // on Bluetooth. Warming it on the first interaction anywhere means the
  // spin-up never lands on a downbeat.
  private unlockAudio = () => {
    if (this.audioContext.state === "suspended") void this.audioContext.resume();
    window.removeEventListener("pointerdown", this.unlockAudio);
    window.removeEventListener("keydown", this.unlockAudio);
  };

  // The reload backstop: whatever in-session triggers missed, the session is
  // snapshotted synchronously before the page goes away — and routed gear
  // gets its releases (a closed tab must never leave a note droning).
  private onPageHide = () => {
    this.midiOut?.flushAll();
    this.saveSessionNow();
  };
  // Panels dispatch composed "change" events that bubble all the way up here;
  // any of them means device state moved, so the session snapshot is stale.
  private onAnyControlChange = () => this.scheduleSessionSave();
  // A completed MIDI-learn changed the controller map — persisted on the
  // session's ui chrome, so it schedules a save but never dirties.
  private onBindingsChanged = () => this.scheduleSessionSave();

  /** Teardown for the app-wide stepper hold-repeat listeners (U7). */
  private uninstallStepperHold: (() => void) | null = null;

  // MIDI-learn dispatch for mixer strips: device bindings are delivered by
  // the device's own slot element, but strips have no slot — their learned
  // CCs land here, routed to the strip's directory entry (a USER edit, so
  // the onAnyControlChange save above still applies).
  private onStripControlChange = ((e: CustomEvent) => {
    const { controlId, value, slotId } = e.detail as {
      controlId: number;
      value: number;
      slotId: string | null;
    };
    if (!slotId?.startsWith("mix:")) return;
    getParamDirectory().resolve(slotId)?.plugin.handleControlChange(controlId, value);
  }) as EventListener;

  async connectedCallback() {
    super.connectedCallback();

    // Reference/template instrument: opt-in even in dev (add ?template to the
    // URL) so it never clutters normal work, and never shipped to production.
    // tsc still compiles it regardless of this runtime flag. Awaited here so it
    // lands in the registry before the rack is built.
    const showTemplate =
      (import.meta as any).env?.DEV &&
      new URLSearchParams(window.location.search).has("template");
    if (showTemplate) {
      await import("../instruments/template/register");
    }

    // Construction only — NO hardware access yet: the permission request
    // waits for the patchbay's ENABLE gesture (or an opted-in session's
    // silent re-enable below). Buses, keyboard and sequencers need no ports.
    this.midi = createMidi();
    this.midiBus = this.midi.bus("main");
    this.midiAccessState = navigator.requestMIDIAccess ? "off" : "unsupported";

    // One CC adapter for the whole app: bindings are globally keyed and the
    // control-change event carries the slot id, so per-slot adapters would
    // only multiply every CC dispatch.
    this.midiAdapter = new MidiControlAdapter(this.midiBus);
    getBindingManager().registerSource(this.midiAdapter);
    getBindingManager().addEventListener("control-change", this.onAnyControlChange);
    getBindingManager().addEventListener("control-change", this.onStripControlChange);
    getBindingManager().addEventListener("bindings-changed", this.onBindingsChanged);

    this.midiOut = new MidiOutSender(this.audioContext, this.midiBus, this.midi, this.transport);
    this.clockOutSender = new ClockOutSender(this.audioContext, this.transport, this.midi);
    // The patchbay gates live as closures over the disabled sets — set once,
    // they follow every toggle without re-registration.
    this.midiOut.setPortFilter((name) => !this.disabledOutputs.has(name));
    this.clockOutSender.setPortFilter((name) => !this.disabledOutputs.has(name));
    // First grant and hot-plug converge here: enable() notifies per port.
    this.midi.onPortChange(() => {
      this.syncInputConnections();
      this.midiInputNames = this.midi.inputNames();
      this.midiOutputNames = this.enabledOutputNames();
      // A stored clock source re-attaches when its port reappears and goes
      // inert (name kept, stepper ghosts) when it vanishes; out routes the
      // same (a vanished port's route sits inert, name kept).
      this.resolveClockSource();
      this.midiOut?.resolvePorts();
    });

    this.keyboard = new KeyboardController();
    this.keyboard.connect(this.midiBus);

    this.outputStage = new OutputStage(this.audioContext);

    this.presets = loadPresets();
    const stored = loadRackSession();
    if (stored) {
      this.transport.setBpm(stored.transport?.bpm ?? 120);
      if (stored.mixer) {
        this.outputStage.setMasterGain(stored.mixer.master);
        this.outputStage.setClickGain(stored.mixer.click);
      }
      // (The retired board's ui fields — mixerCollapsed, mixerEq/Sends,
      // mixerHeight — are ignored legacy: the dock died in item 29 stage 3.)
      this.browserOpen = stored.ui?.browserOpen !== false;
      // Workspace look: applied before the workspace renders (the power
      // overlay is up), so a stored skin never flashes dark first.
      this.uiTheme = sanitizeThemeId(stored.ui?.theme);
      this.uiDensity = sanitizeDensity(stored.ui?.density);
      setTheme(this.uiTheme);
      setDensity(this.uiDensity);
      this.clockSource = stored.ui?.clockSource ?? null;
      this.resolveClockSource();
      this.clockOutSender?.setExcludedPort(this.clockSource);
      this.clockOutEnabled = stored.transport?.clockOut === true;
      if (this.clockOutEnabled) this.clockOutSender?.setEnabled(true);
      // (The disabled port sets restore inside restoreSession — they are
      // routing and travel with presets.)
      // The user once pressed ENABLE: re-enable silently while the browser
      // still remembers the grant — never an unprompted permission dialog.
      this.storedMidiOptIn = stored.ui?.midiEnabled === true;
      if (this.storedMidiOptIn) void this.maybeSilentEnable();
      // The MIDI-learn map is the controller's wiring, not the patch's:
      // restored once at boot from the session's chrome, untouched by
      // preset switches (slot ids repeat across presets by design).
      getBindingManager().importBindings(stored.ui?.midiBindings ?? []);
      await this.restoreSession(stored);
    } else {
      await this.buildDefaultRack(showTemplate);
    }

    // Which preset the working copy descends from. A deleted preset or a
    // pre-preset session falls back to INIT (and reads dirty if non-empty).
    const parentId = stored?.preset?.id;
    const parent = parentId ? this.findPreset(parentId) : undefined;
    this.currentPresetId = parent ? parent.id : INIT_PRESET_ID;
    const cleanReload = stored?.preset && !stored.preset.dirty && (parent || parentId === INIT_PRESET_ID);
    this.presetBaseline = Daw.canonical(parent ? parent.session : initSession());

    this.armFirstConsumer();

    this.audioReady = this.audioContext.state === "running";
    this.audioContext.addEventListener("statechange", this.onAudioStateChange);

    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pointerdown", this.unlockAudio);
    window.addEventListener("keydown", this.unlockAudio);
    // U7: press-and-hold auto-repeat for every stepper button, app-wide —
    // one composed-path listener covers the whole idiom (see stepper-hold).
    this.uninstallStepperHold = installStepperHold();
    // A cancelled device drag fires no dragleave on the viewport — dragend
    // on the source is the only reliable "it's over" signal.
    window.addEventListener("dragend", this.onAnyDragEnd);
    this.addEventListener("change", this.onAnyControlChange);
    this.transport.addEventListener("transport-tempo", this.onAnyControlChange);

    // Dev-only console handle: `daw.transport.start()`, `daw.mountDevice(...)`.
    if ((import.meta as any).env?.DEV) {
      (window as any).daw = this;
    }

    this.ready = true;

    // A clean reload baselines on the workspace as rendered (slot elements
    // push their config into devices on first render); otherwise the parent
    // preset's stored snapshot is the reference.
    await this.renderSettled();
    if (cleanReload) this.presetBaseline = Daw.canonical(this.snapshot());
    this.presetDirty = Daw.canonical(this.snapshot()) !== this.presetBaseline;
  }

  /** The rack has rendered and every slot element has wired its device
   * (they push slot config — e.g. a sequencer's OUT channel — on render). */
  private async renderSettled() {
    await this.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.audioContext.removeEventListener("statechange", this.onAudioStateChange);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pointerdown", this.unlockAudio);
    window.removeEventListener("keydown", this.unlockAudio);
    this.uninstallStepperHold?.();
    this.uninstallStepperHold = null;
    window.removeEventListener("dragend", this.onAnyDragEnd);
    this.removeEventListener("change", this.onAnyControlChange);
    this.transport.removeEventListener("transport-tempo", this.onAnyControlChange);
    getBindingManager().removeEventListener("control-change", this.onAnyControlChange);
    getBindingManager().removeEventListener("control-change", this.onStripControlChange);
    getBindingManager().removeEventListener("bindings-changed", this.onBindingsChanged);
    if (this.midiAdapter) {
      getBindingManager().unregisterSource(this.midiAdapter);
      this.midiAdapter = null;
    }
    this.clockFollower.dispose();
    this.midiOut?.dispose();
    this.clockOutSender?.dispose();
    for (const tap of this.inputBusTaps.values()) tap.dispose();
    this.inputBusTaps.clear();
  }

  // --- External MIDI clock (item 26) ---

  /** The SOURCE stepper's choice: an input port name, or null for INT. */
  private setClockSource(name: string | null) {
    if (name === this.clockSource) return;
    this.clockSource = name;
    this.resolveClockSource();
    // The feedback guard moves with the source: clock out never echoes back
    // at the device the rack is following.
    this.clockOutSender?.setExcludedPort(name);
    this.scheduleSessionSave();
  }

  /**
   * (Re)bind the follower to whatever port currently carries the stored
   * name — exact match, the names the stepper itself offers. No port =
   * inert follower, name kept (the stepper shows it ghosted; hot-plug
   * re-resolves).
   */
  private resolveClockSource() {
    if (!this.midi) return;
    const name = this.clockSource;
    if (name === null) {
      this.clockFollower.detach();
      return;
    }
    let found = null;
    for (const port of this.midi.devices.inputs.values()) {
      if (port.name === name) {
        found = port;
        break;
      }
    }
    if (found) this.clockFollower.attach(found);
    else this.clockFollower.detach();
  }

  private onClockSource = (e: Event) => {
    const name = (e as CustomEvent).detail.source as string | null;
    this.setClockSource(name);
  };

  // --- MIDI out (item 27) ---

  private onClockOut = (e: Event) => {
    const enabled = (e as CustomEvent).detail.enabled === true;
    if (enabled === this.clockOutEnabled) return;
    this.clockOutEnabled = enabled;
    this.clockOutSender?.setEnabled(enabled);
    this.scheduleSessionSave();
  };

  // --- The patchbay (item 28) ---

  /**
   * Hardware access on a gesture (ENABLE/RETRY) — or silently at launch for
   * an opted-in session. enable() notifies "connected" per port, so the
   * onPortChange handler does all the wiring; this only records the outcome.
   */
  private async enableMidi(fromGesture: boolean): Promise<void> {
    const state = await this.midi.enable();
    this.midiAccessState = state;
    if (state === "ready") this.storedMidiOptIn = true;
    if (fromGesture && state === "ready") this.scheduleSessionSave();
  }

  /**
   * Launch re-enable: only while the browser still remembers the grant — a
   * revoked permission must never re-prompt without a gesture. Where the
   * Permissions API can't answer, the stored opt-in is trusted (the user DID
   * press ENABLE once; a re-prompt after revocation is acceptable there).
   */
  private async maybeSilentEnable(): Promise<void> {
    try {
      const status = await navigator.permissions.query({ name: "midi" as PermissionName });
      if (status.state !== "granted") return;
    } catch {
      // No queryable "midi" permission in this browser — trust the opt-in.
    }
    await this.enableMidi(false);
  }

  /** Inputs the bus hears: connected AND patched. Owns the tap Disposables —
   * reconciled on first grant, hot-plug and every patchbay toggle. */
  private syncInputConnections() {
    for (const [id, tap] of [...this.inputBusTaps]) {
      const port = this.midi.devices.inputs.get(id);
      if (!port || this.disabledInputs.has(port.name)) {
        tap.dispose();
        this.inputBusTaps.delete(id);
      }
    }
    for (const port of this.midi.devices.inputs.values()) {
      if (this.disabledInputs.has(port.name) || this.inputBusTaps.has(port.id)) continue;
      this.inputBusTaps.set(port.id, port.connect(this.midiBus));
    }
  }

  /** Outputs the rack offers (HW steppers, CLK): connected AND patched. */
  private enabledOutputNames(): string[] {
    return this.midi.outputNames().filter((name) => !this.disabledOutputs.has(name));
  }

  private onMidiPanel = (e: Event) => {
    const rect = (e as CustomEvent).detail.rect as DOMRect;
    this.midiPanelAnchor = this.midiPanelAnchor ? null : DevicePicker.anchorFor(rect);
  };

  private onMidiPanelClose = () => {
    this.midiPanelAnchor = null;
  };

  private onMidiEnable = () => {
    void this.enableMidi(true);
  };

  private onPortToggle = (e: Event) => {
    const { kind, name, enabled } = (e as CustomEvent).detail as {
      kind: "input" | "output";
      name: string;
      enabled: boolean;
    };
    const set = kind === "input" ? this.disabledInputs : this.disabledOutputs;
    if (enabled) set.delete(name);
    else set.add(name);
    // New identity so every consumer (panel, slots) re-renders.
    if (kind === "input") {
      this.disabledInputs = new Set(this.disabledInputs);
      this.syncInputConnections();
    } else {
      this.disabledOutputs = new Set(this.disabledOutputs);
      this.midiOutputNames = this.enabledOutputNames();
      // An unpatched output is as good as unplugged: routes flush-and-ghost.
      this.midiOut?.resolvePorts();
    }
    this.scheduleSessionSave();
  };

  /**
   * Reconcile the sender's route table with the slot tree: one route per
   * midi-source slot (OFF routes included — they carry the bus channel so a
   * later port pick is live at once). Runs on restore, mount, eject and
   * every header edit; the sender flushes retargets itself.
   */
  private syncMidiOutRoutes() {
    if (!this.midiOut) return;
    for (const slot of this.leafSlots()) {
      const plugin = this.plugins.get(slot.id);
      if (!plugin || !isMidiSourcePlugin(plugin)) continue;
      const busChannel = (slot.outputChannel ?? 0) as Channel;
      this.midiOut.setRoute(
        slot.id,
        busChannel,
        slot.hwPort ?? null,
        (slot.hwChannel ?? busChannel) as Channel
      );
    }
  }

  // --- Rack construction ---

  private leafSlots(): SlotConfig[] {
    return this.slotTree ? collectLeafSlots(this.slotTree) : [];
  }

  /** Rows are unnamed branches — the arrangement unit of the rack. */
  private newRow(children: SlotConfig[]): SlotConfig {
    return createBranchSlot(`row-${++this.rowCounter}`, "", children);
  }

  private async buildDefaultRack(showTemplate: boolean) {
    const slots = [
      // The default mixer ships mounted (fork D): mount-and-it-sounds means
      // every new device lands on a strip, never on the raw fall-through.
      createLeafSlot("slot-console", "CONSOLE", "console", {}),
      createLeafSlot("slot-synth", "POLYTICKS", "polyticks", {
        midiChannel: 0 as Channel,
      }),
      createLeafSlot("slot-monolog", "MONOLOG", "monolog", {
        midiChannel: 1 as Channel,
      }),
      createLeafSlot("slot-seq", "SEQUELS", "sequels", {
        // CH 2 == MONOLOG's input channel, so the sequencer drives it on load.
        outputChannel: 1 as Channel,
      }),
    ];
    if (showTemplate) {
      slots.push(
        createLeafSlot("slot-template", "TEMPLATE", "template", {
          midiChannel: 3 as Channel,
        })
      );
    }
    this.slotCounter = 0;
    this.slotTree = createBranchSlot("root", "DAW", [this.newRow(slots)]);
    for (const slot of this.leafSlots()) {
      await this.instantiateSlot(slot);
      this.routeSlot(slot);
    }
  }

  /** Arm the first MIDI-consuming slot for the on-screen keyboard. */
  private armFirstConsumer() {
    const firstConsumer = this.leafSlots().find((slot) => {
      const plugin = this.plugins.get(slot.id);
      return plugin !== undefined && isMidiConsumer(plugin);
    });
    if (firstConsumer) {
      const reg = firstConsumer.pluginId ? pluginRegistry.get(firstConsumer.pluginId) : undefined;
      const channel = typeof firstConsumer.midiChannel === "number" ? firstConsumer.midiChannel : (0 as Channel);
      this.kbSlotConfigs.set(firstConsumer.id, {
        channel,
        octaveShift: reg?.keyboardOctaveShift ?? 0,
      });
      this.selectedSlotIds = new Set([firstConsumer.id]);
    }
    this.syncKeyboardTargets();
  }

  /**
   * Rebuild the rack from a stored session. The working copy (reload) lets
   * self-persisting devices restore from their own slot-scoped keys; a
   * preset (`fromPreset`) carries their state in the snapshot instead, and
   * every device mounts fresh before replaying it. The rack is built from a
   * detached copy: devices and strips keep what they are given, and a preset
   * must not follow the edits made after it was opened.
   */
  private async restoreSession(session: RackSession, fromPreset = false) {
    this.restoringRack = true;
    try {
      await this.restoreSessionInner(detachSession(session), fromPreset);
    } finally {
      this.restoringRack = false;
    }
    // A feeder stored BEFORE its mixer in desk order routed to the
    // fall-through while the mixer wasn't mounted yet — one settling pass
    // re-homes it (a no-op for everything already where it resolves) and
    // zeroes what genuinely cannot route (vanished target, cyclic route).
    await this.reResolveFeeds();
    // Inserted effects waited for every feeder to exist: they land on
    // their edges now, or open as SEND loops where the target is gone.
    await this.reconcileInserts();
    this.syncMidiOutRoutes();
  }

  private async restoreSessionInner(session: RackSession, fromPreset: boolean) {
    this.slotCounter = session.slotCounter;

    // The patchbay's disabled sets are routing like hwPort: they travel with
    // presets, so a preset open re-applies them like any other session load.
    this.disabledInputs = new Set(session.midi?.disabledInputs ?? []);
    this.disabledOutputs = new Set(session.midi?.disabledOutputs ?? []);
    this.syncInputConnections();
    this.midiOutputNames = this.enabledOutputNames();
    this.midiOut?.resolvePorts();

    // Migration (item 29, fork D): a session or preset from before the
    // mixer-as-device era — strip-taking devices but no mixer slot — gets a
    // CONSOLE synthesized, prepended to the desk. Every feed is absent, so
    // everything lands on it with its stored strips: old data loads
    // bit-identical in sound. An empty rack (INIT) stays empty, and a rack
    // of only sequencers/modules needs no console.
    const kindOf = (pluginId: string) => pluginRegistry.get(pluginId)?.descriptor.kind;
    const hasMixerSlot = session.slots.some((e) => kindOf(e.pluginId) === "mixer");
    const takesStrip = (e: RackSlotEntry) => {
      const kind = kindOf(e.pluginId);
      return kind !== undefined && kind !== "sequencer" && kind !== "module" && kind !== "mixer";
    };
    let entries = session.slots;
    if (!hasMixerSlot && session.slots.some(takesStrip)) {
      const consoleEntry: RackSlotEntry = {
        id: `slot-${++this.slotCounter}`,
        pluginId: "console",
        name: "CONSOLE",
        midiChannel: "omni",
        outputChannel: 0,
        inputDevice: "internal",
        collapsed: false,
        sync: false,
        hwPort: null,
        row: 0,
      };
      entries = [consoleEntry, ...session.slots];
    }

    const slots: SlotConfig[] = [];
    for (const entry of entries) {
      if (!pluginRegistry.get(entry.pluginId)) {
        // Device not registered this session (e.g. a template slot without
        // the ?template flag) — drop the slot rather than break the rack.
        console.warn(`rack: dropping slot ${entry.id} (unregistered device "${entry.pluginId}")`);
        continue;
      }
      slots.push(
        createLeafSlot(entry.id, entry.name, entry.pluginId, {
          midiChannel: entry.midiChannel as Channel | "omni",
          outputChannel: entry.outputChannel as Channel,
          inputDevice: entry.inputDevice,
          collapsed: entry.collapsed,
          sync: entry.sync,
          hwPort: entry.hwPort ?? null,
          hwChannel: entry.hwChannel as Channel | undefined,
          feeds: entry.feeds,
          insert: entry.insert,
        })
      );
    }
    if (slots.length === 0) {
      // An empty stored rack stays empty (INIT, a cleared workspace) — the
      // default rack is a first-launch thing only.
      this.slotTree = createBranchSlot("root", "DAW", []);
      return;
    }
    // ONE desk: stored row indices (and legacy multi-row sessions and
    // presets) flatten into a single packed row, ordered row-major, so
    // old data keeps loading and grouping survives as ordering.
    const rowBuckets = new Map<number, SlotConfig[]>();
    for (const entry of entries) {
      const slot = slots.find((s) => s.id === entry.id);
      if (!slot) continue;
      const bucket = rowBuckets.get(entry.row);
      if (bucket) bucket.push(slot);
      else rowBuckets.set(entry.row, [slot]);
    }
    const ordered = [...rowBuckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .flatMap(([, leaves]) => leaves);
    // Inserts rack right after their device, whatever order was stored.
    this.slotTree = createBranchSlot("root", "DAW", ordered.length > 0 ? pinInserts([this.newRow(ordered)]) : []);

    for (const entry of entries) {
      const slot = slots.find((s) => s.id === entry.id);
      if (!slot) continue;
      const plugin = await this.instantiateSlot(slot, fromPreset);
      if (!plugin) continue;
      // Self-persisting devices (sequels) restore from their own slot-scoped
      // storage inside init() on reload; everything else — and everything
      // when opening a preset — replays the snapshot.
      if (entry.state != null && (fromPreset || !isSlotAware(plugin))) {
        try {
          plugin.loadState(entry.state);
        } catch (err) {
          console.warn(`rack: could not restore state for ${entry.id}`, err);
        }
      }
      // Strip order follows slot order — the strip settings travel with it.
      this.routeSlot(slot, entry.mixer, entry.auxMixer);
      this.wireSync(slot.id, entry.sync);
    }
  }

  /** `fresh`: the device must not read any slot-scoped stored state — a new
   * mount or a preset (whose snapshot carries the state). Slot ids repeat
   * across presets, so a key left behind would otherwise bleed in. */
  private async instantiateSlot(slot: SlotConfig, fresh = false): Promise<Plugin | null> {
    if (!slot.pluginId) return null;
    const reg = pluginRegistry.get(slot.pluginId);
    if (!reg) return null;
    for (const mod of reg.workletModules ?? []) {
      await addWorkletModuleOnce(this.audioContext, mod);
    }
    const plugin = reg.controllerFactory(this.audioContext);
    if (isSlotAware(plugin)) {
      plugin.setSlotId(slot.id);
      if (fresh) plugin.forgetPersisted();
    }
    plugin.init();
    this.plugins.set(slot.id, plugin);
    // Every mount path converges here — the automation address book sees
    // every learnable device (register no-ops for the rest).
    getParamDirectory().register(slot.id, slot.name, plugin);
    // The passive clock feed (synced LFOs): wired unconditionally, unlike
    // the per-slot SYNC opt-in (wireSync) — observe pushes the clock now.
    if (isClockObserver(plugin)) this.transport.observe(plugin);
    return plugin;
  }

  // --- Feed resolution (item 29, forks C/D): where a device's audio lands ---

  /** Mounted mixer devices, in desk order — index 0 is the default. */
  private mixerSlots(): SlotConfig[] {
    return this.leafSlots().filter((slot) => {
      const plugin = this.plugins.get(slot.id);
      return plugin !== undefined && isMixerDevice(plugin);
    });
  }

  private mixerDeviceOf(slotId: string): MixerDevice | null {
    const plugin = this.plugins.get(slotId);
    return plugin && isMixerDevice(plugin) ? plugin : null;
  }

  /** The core currently hosting a channel key (slot id or `slot:voice`). */
  private coreOf(channelKey: string): MixerCore | null {
    const target = this.feederTargets.get(channelKey.split(":")[0]);
    if (!target) return null;
    return this.mixerDeviceOf(target)?.core ?? null;
  }

  /**
   * Which mixer this slot feeds: the explicit `feeds` choice when that
   * mixer is mounted and the edge keeps the DAG acyclic, else the default —
   * the first mixer in desk order that fits. Null = OUT: straight to the
   * OutputStage (explicit, or the fall-through when no mixer can take it —
   * raw sum, never silence). A vanished or DAG-refused explicit choice is
   * zeroed in place (re-resolves; the deterministic-winner rule on restore).
   *
   * A MIXER's own default only looks LEFT: it chains into the first mixer
   * earlier on the desk, else OUT. Defaults never tie two mixers into a
   * cycle this way (the head console is the terminal one, submixes chain
   * upstream — the drums-bus shape), and the rule is what the restore loop
   * always produced (each mixer resolves while only earlier ones are
   * mounted), so stored racks keep their topology. Feeding a LATER mixer
   * stays one explicit stepper gesture, under the ordinary DAG rule.
   */
  private resolveTarget(slot: SlotConfig): string | null {
    // Graph membership, not plugin presence, is the live truth: an ejecting
    // mixer leaves the DAG first and must stop resolving at once.
    const mixers = this.mixerSlots().map((s) => s.id);
    const others = mixers.filter((id) => id !== slot.id && this.graph.isMixer(id));
    if (slot.feeds === null) return null;
    if (typeof slot.feeds === "string") {
      // An explicit choice may point ANYWHERE the DAG allows, later mixers
      // included — only the default below is restricted to earlier ones.
      if (others.includes(slot.feeds) && this.graph.canRoute(slot.id, slot.feeds)) {
        return slot.feeds;
      }
      // Mid-restore a missing target is a forward reference — the mixer
      // mounts later in the loop and the settling pass honors the choice.
      // Zeroing (vanished target, cyclic persisted route) waits for the
      // settled desk, where it is deterministic in desk order.
      if (!this.restoringRack) slot.feeds = undefined;
    }
    const mine = mixers.indexOf(slot.id);
    const candidates = mine === -1 ? others : others.filter((id) => mixers.indexOf(id) < mine);
    return candidates.find((id) => this.graph.canRoute(slot.id, id)) ?? null;
  }

  /** Land a feeder's MAIN channel on its resolved target (aux voices follow
   * through syncAuxChannels). No target — or a full console — falls through
   * straight to the OutputStage input: raw, no strip, never silence. */
  private connectFeeder(slot: SlotConfig) {
    const plugin = this.plugins.get(slot.id);
    if (!plugin) return;
    // An inserted effect is not a feeder: it sits on another feeder's edge.
    if (this.isInsertRouted(slot.id)) return;
    // The mixer sees the feed edge's tail — the device's output, through
    // whatever is inserted on it. A mixer's own output passes its LOCAL
    // MASTER first: the master's insert chain (a second edge in series,
    // `masterKey`), then the console's own master strip (EQ, fader, mute,
    // meter — `routeMaster`), and only then whatever its strip on a parent
    // console carries.
    let out = isAudioProducer(plugin) ? plugin.getOutputNode() : null;
    if (out && isMixerDevice(plugin)) {
      const key = masterKey(slot.id);
      out = plugin.routeMaster(this.edges.open(key, out), key);
    }
    const node = out ? this.edges.open(slot.id, out) : null;
    let target = this.resolveTarget(slot);
    if (target) {
      const device = this.mixerDeviceOf(target)!;
      const ok = device.addFeed(slot.id, slot.name, node, this.stripCache.get(slot.id), plugin.descriptor.accent);
      if (ok) {
        this.stripCache.delete(slot.id);
      } else {
        console.warn("rack: all mixer channels are in use");
        target = null;
      }
    }
    if (target === null && node && !this.fallThroughNodes.has(slot.id)) {
      node.connect(this.outputStage.input);
      this.fallThroughNodes.set(slot.id, node);
    }
    this.feederTargets.set(slot.id, target);
    this.graph.setFeed(slot.id, target);
  }

  /** Take a feeder's channels (main + aux) off wherever they live, stashing
   * their live strip settings so they travel to the next target (fork C). */
  private async disconnectFeeder(slotId: string) {
    const target = this.feederTargets.get(slotId);
    const device = target ? this.mixerDeviceOf(target) : null;
    if (device) {
      const keys = device.core.channels
        .filter((ch) => ch.slotId === slotId || ch.slotId.startsWith(`${slotId}:`))
        .map((ch) => ch.slotId);
      for (const key of keys) {
        const strip = this.saveStrip(key);
        if (strip) this.stripCache.set(key, strip);
      }
      for (const key of keys) {
        await device.removeFeed(key);
      }
    }
    for (const [key, node] of [...this.fallThroughNodes]) {
      if (key !== slotId && !key.startsWith(`${slotId}:`)) continue;
      try { node.disconnect(this.outputStage.input); } catch { /* already disconnected */ }
      this.fallThroughNodes.delete(key);
    }
    this.feederTargets.delete(slotId);
  }

  /** Move a feeder to its (re-)resolved target, strips carried along. */
  private async retargetFeeder(slot: SlotConfig) {
    const plugin = this.plugins.get(slot.id);
    if (!plugin) return;
    if (this.isInsertRouted(slot.id)) return;
    const desired = this.resolveTarget(slot);
    if ((this.feederTargets.get(slot.id) ?? null) === desired && this.feederTargets.has(slot.id)) {
      this.graph.setFeed(slot.id, desired);
      return;
    }
    await this.disconnectFeeder(slot.id);
    this.connectFeeder(slot);
    if (isAuxOutputProvider(plugin)) this.syncAuxChannels(slot);
    // The move appended the strips on their new core — desk order is law.
    this.reorderStrips();
  }

  /** Settle every feeder onto its resolved target — after a mixer mounts,
   * ejects, the desk is rearranged, or a whole session restores. A feeder
   * already home is a no-op.
   *
   * Defaults are canonical, not historical (fork D): what "the first mixer
   * in desk order" resolves to must be a pure function of the desk, the
   * explicit `feeds` choices and the live send edges — never of the order
   * past gestures happened in, or a reload would settle the same stored
   * session onto different routing (mixer↔mixer default ties resolve by
   * whichever edge existed first). So every DEFAULT feed edge leaves the
   * graph up front, and re-enters only as the walk reaches its slot:
   * earlier desk positions win ties exactly as a restore resolves them,
   * while explicit edges stay put and outrank every default. */
  private async reResolveFeeds() {
    for (const slot of this.leafSlots()) {
      if (slot.feeds === undefined) this.graph.setFeed(slot.id, null);
    }
    for (const slot of this.leafSlots()) {
      const plugin = this.plugins.get(slot.id);
      if (!plugin || plugin.descriptor.kind === "sequencer" || plugin.descriptor.kind === "module") continue;
      await this.retargetFeeder(slot);
    }
    this.reorderStrips();
  }

  /** The desk-order law for strips: every core ranks its channels by the
   * owner slot's desk position. Channels land in GESTURE order (a retarget
   * appends, the restore settling pass re-homes forward references late, a
   * voice routes its aux strip after an effect mounted) — this puts them
   * back in desk order wherever strips just moved. */
  private reorderStrips() {
    const order = this.leafSlots().map((slot) => slot.id);
    const rank = (owner: string) => {
      const i = order.indexOf(owner);
      return i === -1 ? order.length : i;
    };
    for (const slot of this.mixerSlots()) {
      this.mixerDeviceOf(slot.id)?.core.reorder(rank);
    }
  }

  private routeSlot(
    slot: SlotConfig,
    restoredStrip?: ChannelStripState,
    restoredAux?: Record<string, ChannelStripState>
  ) {
    const plugin = this.plugins.get(slot.id);
    if (!plugin) return;
    // Sequencers never take an instrument channel: their only audio is the
    // metronome click, which sums into the OutputStage's shared CLICK bus.
    if (plugin.descriptor.kind === "sequencer") {
      if (isAudioProducer(plugin)) {
        this.outputStage.routeToClick(slot.id, plugin.getOutputNode());
      }
      return;
    }
    // Modules emit no audio at all — nothing to route, no strip to take.
    if (plugin.descriptor.kind === "module") return;
    // A restored INSERTED effect waits for the settling pass: its target
    // feeder may mount later in the loop, and routing it as a SEND loop
    // meanwhile would take (and bounce off) a strip it never keeps.
    if (this.restoringRack && slot.insert && isAudioEffect(plugin)) {
      if (restoredStrip) this.stripCache.set(slot.id, restoredStrip);
      this.insertPending.add(slot.id);
      return;
    }
    // A mounting mixer joins the DAG before anything resolves against it;
    // it then feeds its own target like any device (mixers into mixers).
    if (isMixerDevice(plugin)) this.graph.addMixer(slot.id);
    // Restored strips seed the cache; connectFeeder consumes them wherever
    // the feeder lands (a fall-through keeps them for the save and for the
    // mixer that mounts later).
    if (restoredStrip) this.stripCache.set(slot.id, restoredStrip);
    if (restoredAux) {
      for (const [voice, strip] of Object.entries(restoredAux)) {
        this.stripCache.set(`${slot.id}:${voice}`, strip);
      }
    }
    this.connectFeeder(slot);
    // An effect opens its loop — its output already returns on the channel
    // routed above, on whatever mixer it feeds.
    this.openLoop(slot);
    // Separate outs: open a strip per routed voice and follow the device's
    // announcements from here on.
    if (isAuxOutputProvider(plugin)) {
      this.syncAuxChannels(slot);
      if (!this.auxListeners.has(slot.id)) {
        const handler = () => this.syncAuxChannels(slot);
        (plugin as unknown as EventTarget).addEventListener("aux-outputs-changed", handler);
        this.auxListeners.set(slot.id, handler);
      }
    }
  }

  /** An effect opens its loop: ONE GLOBAL send bus feeding its input
   * (fork E) — every console's strips grow the SEND knob. Idempotent. */
  private openLoop(slot: SlotConfig) {
    const plugin = this.plugins.get(slot.id);
    if (!plugin || !isAudioEffect(plugin) || this.graph.hasBus(slot.id)) return;
    const input = new GainNode(this.audioContext, { gain: 1 });
    input.connect(plugin.getInputNode());
    this.graph.addBus({
      effectSlotId: slot.id,
      label: slot.name,
      accent: plugin.descriptor.accent,
      input,
    });
  }

  /**
   * Reconcile a device's separate outs against its CURRENT target's
   * channels (keyed `${slotId}:${voiceId}` — the core treats ids as
   * opaque). Runs at route time, on every "aux-outputs-changed" and after a
   * retarget — aux outs follow their feeder. A full console refuses the new
   * strip and setAuxActive reverts the device's toggle; the fall-through
   * connects voices raw instead, so a routed voice never goes silent.
   */
  private syncAuxChannels(slot: SlotConfig) {
    const plugin = this.plugins.get(slot.id);
    if (!plugin || !isAuxOutputProvider(plugin)) return;
    const desired = plugin.getAuxOutputs();
    const desiredKeys = new Set(desired.map((a) => `${slot.id}:${a.id}`));
    const target = this.feederTargets.get(slot.id) ?? null;
    const device = target ? this.mixerDeviceOf(target) : null;
    if (device) {
      for (const ch of [...device.core.channels]) {
        if (ch.slotId.startsWith(`${slot.id}:`) && !desiredKeys.has(ch.slotId)) {
          this.stripCache.delete(ch.slotId);
          // The strip ramps out first; the voice's feed edge (and whatever
          // was inserted on it) closes behind it.
          const gone = ch.slotId;
          void device.removeFeed(gone).then(() => this.closeAuxEdge(slot.id, gone));
        }
      }
      for (const aux of desired) {
        const key = `${slot.id}:${aux.id}`;
        if (device.core.getChannel(key)) continue;
        const ok = device.addFeed(key, aux.label, this.edges.open(key, aux.node), this.stripCache.get(key), plugin.descriptor.accent);
        if (ok) this.stripCache.delete(key);
        else plugin.setAuxActive(aux.id, false);
      }
      // A late-routed voice appended its strip after younger feeders' —
      // back into desk order.
      this.reorderStrips();
    } else {
      for (const [key, node] of [...this.fallThroughNodes]) {
        if (!key.startsWith(`${slot.id}:`) || desiredKeys.has(key)) continue;
        try { node.disconnect(this.outputStage.input); } catch { /* already disconnected */ }
        this.fallThroughNodes.delete(key);
        this.closeAuxEdge(slot.id, key);
      }
      for (const aux of desired) {
        const key = `${slot.id}:${aux.id}`;
        if (this.fallThroughNodes.has(key)) continue;
        const tail = this.edges.open(key, aux.node);
        tail.connect(this.outputStage.input);
        this.fallThroughNodes.set(key, tail);
      }
    }
    // A voice that came back wakes the inserts waiting on its strip.
    if (this.insertPending.size > 0 && !this.restoringRack && !this.switchingPreset) {
      void this.reconcileInserts();
    }
    this.scheduleSessionSave();
  }

  /** A separate out stopped routing: its feed edge closes — unless the
   * voice was routed again meanwhile — and effects inserted on it go
   * dormant on the reconcile pass (they wait for the strip to return). */
  private closeAuxEdge(slotId: string, key: string) {
    const plugin = this.plugins.get(slotId);
    if (plugin && isAuxOutputProvider(plugin)) {
      const routed = plugin.getAuxOutputs().some((a) => `${slotId}:${a.id}` === key);
      if (routed) return;
    }
    if (!this.edges.has(key)) return;
    this.edges.close(key);
    if (!this.switchingPreset) void this.reconcileInserts();
  }

  // --- Inserts (item 30): effects in series on a feeder's edge ---

  /** Inserted, or restored-as-inserted and not settled yet: either way the
   * effect is not a feeder and must not be (re-)homed on a mixer. */
  private isInsertRouted(slotId: string): boolean {
    return this.insertLive.has(slotId) || this.insertPending.has(slotId);
  }

  /** The two nodes an inserted effect is wired through. */
  private insertNodesOf(slotId: string): InsertNodes | null {
    const plugin = this.plugins.get(slotId);
    if (!plugin || !isAudioEffect(plugin) || !isAudioProducer(plugin)) return null;
    return { id: slotId, input: plugin.getInputNode(), output: plugin.getOutputNode() };
  }

  /** Mounted effect slots, in desk order — the order chains are built in. */
  private effectSlots(): SlotConfig[] {
    return this.leafSlots().filter((slot) => {
      const plugin = this.plugins.get(slot.id);
      return plugin !== undefined && isAudioEffect(plugin);
    });
  }

  /**
   * A strip's "+" picked an effect: mount it BORN INSERTED on that strip's
   * feeder — it never opens a loop or takes a strip — and rack it right
   * after its device, last in the strip's chain. Effects mounted any other
   * way are SEND loops; nothing ever flips between the two.
   */
  async mountInsert(pluginId: string, key: string): Promise<string | null> {
    if (!this.slotTree) return null;
    const reg = pluginRegistry.get(pluginId);
    if (!reg || reg.descriptor.kind !== "effect") return null;
    const hostId = insertHostId(key);
    // The strip must be live, and an insert has no strip to insert on.
    if (!this.plugins.has(hostId) || !this.edges.has(key) || this.isInsertRouted(hostId)) return null;
    const id = `slot-${++this.slotCounter}`;
    const slot = createLeafSlot(id, this.uniqueSlotName(reg.descriptor.name), pluginId, {
      ...this.defaultChannelsFor(reg),
      insert: key,
    });
    // Guard before the first await: nothing may home it on a mixer.
    this.insertPending.add(id);
    const plugin = await this.instantiateSlot(slot, true);
    if (!plugin) {
      this.insertPending.delete(id);
      return null;
    }
    this.syncMidiOutRoutes();
    const rows = (this.slotTree.children ?? []).map((row) =>
      (row.children ?? []).some((c) => c.id === hostId)
        ? { ...row, children: [...(row.children ?? []), slot] }
        : row
    );
    this.slotTree = { ...this.slotTree, children: pinInserts(rows) };
    await this.reconcileInserts();
    this.scheduleSessionSave();
    return id;
  }

  /** A strip's slot was dragged: `index` is its new place in THAT strip's
   * chain. Chain order is desk order, so the slot moves on the desk —
   * among its chain-mates only — and the edge re-patches behind a duck. */
  moveInsert(slotId: string, index: number): void {
    if (!this.slotTree) return;
    const slot = this.leafSlots().find((s) => s.id === slotId);
    const key = slot?.insert;
    if (!slot || !key) return;
    const rows = (this.slotTree.children ?? []).map((row) => {
      const children = row.children ?? [];
      if (!children.includes(slot)) return row;
      const order = children.filter((c) => c.insert === key && c !== slot);
      order.splice(Math.max(0, Math.min(index, order.length)), 0, slot);
      let next = 0;
      return { ...row, children: children.map((c) => (c.insert === key ? order[next++] : c)) };
    });
    this.slotTree = { ...this.slotTree, children: rows };
    void this.reconcileInserts().then(() => this.scheduleSessionSave());
  }

  /**
   * Make live routing match every effect's `insert` choice — the ONE pass
   * that puts effects on their feeder's edge (or, for a stored choice that
   * cannot stand, back on a SEND loop) and that orders each chain (desk
   * order is law, as for strips). Runs after anything that can change a
   * target or the order: a strip's +/drag/×, an eject, a desk drag, a
   * voice routing or unrouting, a restore's settle.
   * Passes are serialized; each is a pure function of the desk and the
   * stored choices, so live routing and a reload never disagree.
   */
  private reconcileInserts(): Promise<void> {
    const run = this.insertPass
      .then(() => this.reconcileInsertsNow())
      .catch((err) => console.warn("rack: insert reconcile failed", err));
    this.insertPass = run;
    return run;
  }

  private async reconcileInsertsNow() {
    // Mid-restore the desk is half built — the settling pass runs after.
    if (this.restoringRack) return;
    const effects = this.effectSlots();
    if (effects.length === 0 && this.insertLive.size === 0) {
      this.graph.setInsertChains(new Map());
      return;
    }
    // Under a preset switch the board is blacked out: re-patch at once.
    const silent = this.switchingPreset;

    // 1. Resolve, in desk order. A target must keep a feed edge: an open
    // one, or — for an effect — the edge it has as a SEND loop. An effect
    // claimed as a target stays a loop; an effect confirmed inserted is no
    // target (earlier desk positions win, exactly as a reload resolves).
    const effectIds = new Set(effects.map((s) => s.id));
    const desired = new Map<string, string>();
    const claimed = new Set<string>();
    // On a voice whose strip is not routed right now: the insert keeps its
    // place and waits off every path — the strip coming back re-seats it.
    const dormant = new Set<string>();
    let refused = false;
    for (const slot of effects) {
      const key = slot.insert;
      if (!key) continue;
      const owner = insertHostId(key);
      const ownerPlugin = this.plugins.get(owner);
      if (key !== owner && ownerPlugin && isAuxOutputProvider(ownerPlugin) && !this.edges.has(key)) {
        dormant.add(slot.id);
        continue;
      }
      const available = effectIds.has(owner)
        ? key === owner && !desired.has(owner)
        : this.edges.has(key);
      if (owner === slot.id || claimed.has(slot.id) || !available) {
        slot.insert = undefined;
        refused = true;
        continue;
      }
      desired.set(slot.id, key);
      claimed.add(owner);
    }

    // 2. Effects leaving an edge come off it first (their output must be
    // free before it lands anywhere else).
    const leaving = [...this.insertLive].filter(([id, key]) => desired.get(id) !== key);
    for (const key of new Set(leaving.map(([, key]) => key))) {
      const stay = this.edges.chainOf(key).filter((id) => desired.get(id) === key);
      await this.edges.setChain(key, this.chainNodes(stay), { silent });
    }
    for (const [id] of leaving) this.insertLive.delete(id);

    // 3. Loops closing: the return strip ramps out (its settings wait in
    // the cache for the way back), then the bus goes — every send edge
    // into it frees — and its own feed edge with it.
    let changed = leaving.length > 0;
    for (const [id, key] of desired) {
      if (this.insertLive.has(id)) continue;
      // Guard first: a concurrent feed re-resolve must not re-home it.
      this.insertLive.set(id, key);
      changed = true;
      if (this.insertPending.delete(id)) continue; // never routed
      await this.disconnectFeeder(id);
      this.graph.removeBus(id);
      this.edges.close(id);
      this.graph.setFeed(id, null);
    }
    // Off every audible path now (loop closed, chain not built yet): the
    // device learns it is the whole signal — its own MIX takes over.
    for (const id of desired.keys()) this.tellInserted(id, true);

    // 4. Loops opening: everything that is not inserted is a SEND loop —
    // except a dormant insert, which stays guarded and off every path.
    for (const slot of effects) {
      if (desired.has(slot.id)) continue;
      if (dormant.has(slot.id)) {
        this.insertPending.add(slot.id);
        this.tellInserted(slot.id, true);
        continue;
      }
      const wasPending = this.insertPending.delete(slot.id);
      if (!wasPending && this.feederTargets.has(slot.id)) continue; // already a loop
      this.tellInserted(slot.id, false); // full wet again, before it lands
      this.connectFeeder(slot);
      this.openLoop(slot);
      changed = true;
    }

    // 5. Chains, in desk order.
    const chains = new Map<string, string[]>();
    for (const slot of effects) {
      const key = desired.get(slot.id);
      if (!key) continue;
      const chain = chains.get(key);
      if (chain) chain.push(slot.id);
      else chains.set(key, [slot.id]);
    }
    for (const [key, ids] of chains) {
      const before = this.edges.chainOf(key);
      if (before.length !== ids.length || before.some((id, i) => id !== ids[i])) changed = true;
      await this.edges.setChain(key, this.chainNodes(ids), { silent });
    }

    this.reorderStrips();
    // A refused or dormant insert changed no chain, but its panel must
    // read what is live — announce either way.
    this.publishInsertChains(refused || dormant.size > 0);
    if (changed) {
      this.requestUpdate();
      this.scheduleSessionSave();
    }
  }

  /** Routing → device: SEND loop (full wet) or inserted (its MIX blends).
   * Idempotent — only a real change reaches the device. */
  private tellInserted(slotId: string, on: boolean) {
    const plugin = this.plugins.get(slotId) as (Plugin & AudioEffect & { inserted?: boolean }) | undefined;
    if (!plugin || !isAudioEffect(plugin)) return;
    if (plugin.inserted === on) return;
    plugin.setInserted(on);
  }

  private chainNodes(ids: string[]): InsertNodes[] {
    return ids.map((id) => this.insertNodesOf(id)).filter((n): n is InsertNodes => n !== null);
  }

  /** Mirror the live chains onto the RoutingService for strips and slot
   * headers (names and accents — panels never read the edges). */
  private publishInsertChains(force = false) {
    const chains = new Map<string, InsertRef[]>();
    for (const key of this.edges.keys()) {
      const refs: InsertRef[] = [];
      for (const id of this.edges.chainOf(key)) {
        const slot = this.leafSlots().find((s) => s.id === id);
        if (!slot) continue;
        const plugin = this.plugins.get(id);
        refs.push({
          slotId: id,
          label: slot.name,
          accent: plugin?.descriptor.accent,
          effect: plugin && isAudioEffect(plugin) ? (plugin as Plugin & AudioEffect & EventTarget) : undefined,
        });
      }
      if (refs.length > 0) chains.set(key, refs);
    }
    this.graph.setInsertChains(chains, force);
  }

  /** A second instance of a device mounts as "NAME 2" — slot names flow to
   * rack headers, strip nameplates and send-knob labels, where two identical
   * "ECHO"s would be indistinguishable. */
  private uniqueSlotName(base: string): string {
    const names = new Set(this.leafSlots().map((slot) => slot.name));
    if (!names.has(base)) return base;
    let n = 2;
    while (names.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  private defaultChannelsFor(reg: PluginRegistration): Partial<Pick<SlotConfig, "midiChannel" | "outputChannel">> {
    // Control devices consume no MIDI — don't burn an IN channel on one.
    if (reg.descriptor.type === "control") return {};
    if (reg.descriptor.type === "midi-source") {
      // Drive the device's preferred target if one is mounted (RUDIMENT →
      // BEATNIK), else the first mounted instrument, mirroring the default
      // sequels → monolog wiring.
      const slots = this.leafSlots();
      const preferred = reg.preferredTarget
        ? slots.find((slot) => slot.pluginId === reg.preferredTarget)
        : undefined;
      const firstInstrument = preferred ?? slots.find((slot) => {
        const r = slot.pluginId ? pluginRegistry.get(slot.pluginId) : undefined;
        return r?.descriptor.type === "instrument";
      });
      const target = firstInstrument?.midiChannel;
      return { outputChannel: (typeof target === "number" ? target : 0) as Channel };
    }
    // Lowest IN channel not already taken by another slot.
    const used = new Set(
      this.leafSlots()
        .map((slot) => slot.midiChannel)
        .filter((c): c is Channel => typeof c === "number")
    );
    let ch = 0;
    while (used.has(ch as Channel) && ch < 15) ch++;
    return { midiChannel: ch as Channel };
  }

  // --- Mount / unmount (the shell owns plugin lifecycle) ---

  async mountDevice(pluginId: string): Promise<string | null> {
    if (!this.slotTree) return null;
    const reg = pluginRegistry.get(pluginId);
    if (!reg) {
      console.warn(`rack: unknown device "${pluginId}"`);
      return null;
    }
    const needsChannel = reg.descriptor.kind !== "sequencer" && reg.descriptor.kind !== "module";
    if (needsChannel) {
      // Cap check on the DEFAULT target (the first mixer in desk order) —
      // the per-core 16-strip cap; with no mixer mounted the fall-through
      // has no cap.
      const first = this.mixerSlots()[0];
      const core = first ? this.mixerDeviceOf(first.id)?.core : null;
      if (core && reg.descriptor.kind !== "mixer" && !core.hasFreeChannel()) {
        console.warn("rack: all mixer channels are in use");
        return null;
      }
    }
    const id = `slot-${++this.slotCounter}`;
    const slot = createLeafSlot(id, this.uniqueSlotName(reg.descriptor.name), pluginId, {
      ...this.defaultChannelsFor(reg),
      sync: reg.defaultSync === true,
    });
    await this.instantiateSlot(slot, true);
    this.routeSlot(slot);
    this.syncMidiOutRoutes();
    if (slot.sync) this.wireSync(slot.id, true);
    const rows = [...(this.slotTree.children ?? [])];
    if (rows.length === 0) {
      rows.push(this.newRow([slot]));
    } else {
      const last = rows[rows.length - 1];
      rows[rows.length - 1] = { ...last, children: [...(last.children ?? []), slot] };
    }
    this.slotTree = { ...this.slotTree, children: rows };
    // A new mixer becomes a home: default-routed feeders sitting on the
    // fall-through settle onto it (everything already home is a no-op).
    // AFTER the tree insert — desk order is what resolution reads.
    if (reg.descriptor.kind === "mixer") await this.reResolveFeeds();
    this.scheduleSessionSave();
    return id;
  }

  /** `silent`: the board is already blacked out (preset switch) — skip the
   * per-device ramp wait so a whole rack tears down in one beat. */
  async unmountSlot(slotId: string, { silent = false } = {}): Promise<void> {
    if (!this.slotTree) return;
    const plugin = this.plugins.get(slotId);
    if (!plugin || this.ejecting.has(slotId)) return;
    this.ejecting.add(slotId);
    try {
      // A device takes its inserts with it — they belong to its strips.
      // (A preset switch tears every slot down itself.)
      if (!this.switchingPreset) {
        for (const child of this.leafSlots()) {
          if (child.id !== slotId && child.insert && insertHostId(child.insert) === slotId) {
            await this.unmountSlot(child.id, { silent });
          }
        }
      }
      await this.unmountSlotNow(slotId, plugin, silent);
    } finally {
      this.ejecting.delete(slotId);
    }
  }

  private async unmountSlotNow(slotId: string, plugin: Plugin, silent: boolean): Promise<void> {
    if (!this.slotTree) return;

    // Out of the automation address book FIRST: no tick may dispatch into a
    // plugin that is ramping down or disposed.
    getParamDirectory().unregister(slotId);
    if (isClockObserver(plugin)) this.transport.unobserve(plugin);
    // Routed gear gets its releases before the device goes away.
    this.midiOut?.removeRoute(slotId);

    // An ejecting MIXER evacuates first: it leaves the DAG, every feeder
    // that landed on it re-resolves (the remaining default mixer, else the
    // fall-through — audio moves, never goes silent), and stale `feeds`
    // choices naming it clear so they re-resolve forever after.
    if (isMixerDevice(plugin)) {
      this.graph.removeMixer(slotId);
      for (const slot of this.leafSlots()) {
        if (slot.id === slotId) continue;
        if (slot.feeds === slotId) slot.feeds = undefined;
        if (this.feederTargets.get(slot.id) === slotId) {
          await this.retargetFeeder(slot);
        }
      }
    }

    // An INSERTED effect leaves its host's chain first: the host's edge
    // ducks, re-wires without it and returns — the host never clicks and
    // never goes silent behind a dead link.
    const hostKey = this.insertLive.get(slotId);
    if (hostKey) {
      const rest = this.edges.chainOf(hostKey).filter((id) => id !== slotId);
      await this.edges.setChain(hostKey, this.chainNodes(rest), { silent });
      this.insertLive.delete(slotId);
    }
    this.insertPending.delete(slotId);

    // Ramp to silence before teardown so the unmount never clicks.
    if (!silent && !hostKey && isAudioProducer(plugin)) {
      const node = plugin.getOutputNode();
      if (node instanceof GainNode) {
        node.gain.setTargetAtTime(0, this.audioContext.currentTime, 0.01);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    if (isTransportChild(plugin)) this.wireSync(slotId, false);
    // An unmounting effect closes its GLOBAL loop first (every console's
    // sends stop feeding it), then its channels — main and aux, wherever
    // they live — ramp themselves silent before the graph is torn down; the
    // CLICK-bus route (sequencers — they have no strip) unplugs alongside.
    const constrainedRouting = isMixerDevice(plugin) || this.graph.hasBus(slotId);
    this.graph.removeBus(slotId);
    await this.disconnectFeeder(slotId);
    this.outputStage.clearClickRouting(slotId);
    this.graph.removeDevice(slotId);
    // Its feed edges (main + separate outs) close with it. Effects that
    // were inserted on them are homeless until the reconcile pass below
    // drops them back onto their SEND loops.
    for (const key of this.edges.keys()) {
      if (key === slotId || key.startsWith(`${slotId}:`)) this.edges.close(key);
    }
    // An eject takes the mix with the slot — the cache must not bleed into
    // whichever device next mounts under a reused id.
    for (const key of [...this.stripCache.keys()]) {
      if (key === slotId || key.startsWith(`${slotId}:`)) this.stripCache.delete(key);
    }

    // Separate outs close with their device (disconnectFeeder swept the aux
    // strips) — the announcement listener goes too.
    if (isAuxOutputProvider(plugin)) {
      const handler = this.auxListeners.get(slotId);
      if (handler) {
        (plugin as unknown as EventTarget).removeEventListener("aux-outputs-changed", handler);
        this.auxListeners.delete(slotId);
      }
    }

    plugin.dispose();
    // dispose() flushed any pending autosave — now the slot-scoped key goes
    // with the slot (ids are reused across presets).
    if (isSlotAware(plugin)) plugin.forgetPersisted();
    // A real eject takes the slot's MIDI-learn bindings too (strip and aux
    // addresses included); the silent preset-switch teardown keeps them —
    // the same ids come straight back and the map is the controller's.
    if (!silent) getBindingManager().pruneSlot(slotId);
    this.plugins.delete(slotId);

    this.kbSlotConfigs.delete(slotId);
    const nextSelected = new Set(this.selectedSlotIds);
    nextSelected.delete(slotId);
    this.selectedSlotIds = nextSelected;
    this.syncKeyboardTargets();

    this.slotTree = {
      ...this.slotTree,
      children: (this.slotTree.children ?? [])
        .map((row) => ({ ...row, children: (row.children ?? []).filter((c) => c.id !== slotId) }))
        .filter((row) => (row.children ?? []).length > 0),
    };
    // A routing constraint left with the device (a mixer's edges, an
    // effect's bus): a default that settled low — or on the fall-through —
    // because of a now-vanished cycle re-resolves in the canonical pass, so
    // live routing never disagrees with what a reload would settle. Skipped
    // mid-preset-switch: teardown unmounts concurrently (two walks would
    // interleave) and the restore settles the new rack anyway.
    if (constrainedRouting && !this.switchingPreset) await this.reResolveFeeds();
    // An ejected host re-homes its inserts; an ejected insert re-publishes
    // its host's chain. (Skipped mid-switch for the same reason.)
    if (!this.switchingPreset) await this.reconcileInserts();
    this.scheduleSessionSave();
  }

  /** Drag-and-drop arrangement: move a device within/between rows, or into a
   * fresh row at the end (targetRowId null). Rows left empty are pruned. */
  private onSlotMove = (e: CustomEvent<{ slotId: string; targetRowId: string | null; index: number }>) => {
    if (!this.slotTree) return;
    const { slotId, targetRowId, index } = e.detail;
    const rows: Array<SlotConfig & { children: SlotConfig[] }> =
      (this.slotTree.children ?? []).map((r) => ({ ...r, children: [...(r.children ?? [])] }));
    let moved: SlotConfig | undefined;
    let sourceRow: (typeof rows)[number] | undefined;
    let sourceIndex = -1;
    for (const row of rows) {
      const i = row.children.findIndex((c) => c.id === slotId);
      if (i !== -1) {
        moved = row.children[i];
        sourceRow = row;
        sourceIndex = i;
        break;
      }
    }
    if (!moved || !sourceRow) return;
    // An insert is arranged on its strip, never on the desk.
    if (moved.insert && this.isInsertRouted(moved.id)) return;
    if (targetRowId !== null) {
      const target = rows.find((r) => r.id === targetRowId);
      if (!target) return;
      let insertIndex = index;
      if (target === sourceRow && sourceIndex < insertIndex) insertIndex -= 1;
      sourceRow.children.splice(sourceIndex, 1);
      insertIndex = Math.max(0, Math.min(insertIndex, target.children.length));
      target.children.splice(insertIndex, 0, moved);
    } else {
      sourceRow.children.splice(sourceIndex, 1);
      rows.push({ ...this.newRow([moved]), children: [moved] });
    }
    // A device carries its inserts wherever it lands.
    this.slotTree = { ...this.slotTree, children: pinInserts(rows.filter((r) => r.children.length > 0)) };
    // Desk order is routing input: "feeds absent" means the FIRST mixer in
    // desk order, so a drag that reorders mixers moves default-routed
    // feeders NOW — exactly what a reload would resolve (live and stored
    // state must never disagree). Strip order follows on the same pass.
    // Chain order is desk order too — inserts re-rank on the same gesture.
    void this.reResolveFeeds()
      .then(() => this.reconcileInserts())
      .then(() => this.scheduleSessionSave());
  };

  // --- Session persistence ---

  private scheduleSessionSave() {
    if (this.sessionSaveTimer !== null) clearTimeout(this.sessionSaveTimer);
    this.sessionSaveTimer = setTimeout(() => {
      this.sessionSaveTimer = null;
      this.saveSessionNow();
    }, SESSION_SAVE_DEBOUNCE_MS);
  }

  /** Canonical form for dirty comparison: the preset-shaped snapshot. */
  private static canonical(session: RackSession): string {
    return JSON.stringify(toPresetSession(session));
  }

  /**
   * The whole workspace as a RackSession, EVERY device's state included
   * (self-persisting ones too) — the preset shape plus chrome. Key order
   * matches sanitizeRackSession so canonical JSON compares like for like.
   * Detached: `getState()` may hand out live objects, a snapshot never does.
   */
  private snapshot(): RackSession {
    const slots: RackSlotEntry[] = [];
    (this.slotTree.children ?? []).forEach((row, rowIndex) => {
      for (const slot of row.children ?? []) {
        if (!slot.pluginId) continue;
        const plugin = this.plugins.get(slot.id);
        slots.push({
          id: slot.id,
          pluginId: slot.pluginId,
          name: slot.name,
          midiChannel: slot.midiChannel ?? "omni",
          outputChannel: slot.outputChannel ?? 0,
          inputDevice: slot.inputDevice ?? "internal",
          mixer: this.saveStrip(slot.id),
          auxMixer: this.saveAuxStrips(slot.id, plugin),
          collapsed: slot.collapsed === true,
          sync: slot.sync === true,
          hwPort: slot.hwPort ?? null,
          hwChannel: slot.hwChannel,
          feeds: slot.feeds,
          insert: slot.insert,
          row: rowIndex,
          // Rest values: an automated param reads what it held before the
          // module took it, never the mid-sweep value.
          state: plugin ? getParamDirectory().restState(slot.id, plugin.getState()) : undefined,
        });
      }
    });
    return detachSession({
      version: 1,
      slotCounter: this.slotCounter,
      slots,
      transport: { bpm: this.transport.bpm, clockOut: this.clockOutEnabled },
      mixer: { master: this.outputStage.masterGain, click: this.outputStage.clickGain },
      // Always materialized (sanitize mirrors this) so the canonical dirty
      // check compares stably across old and new sessions.
      midi: {
        disabledInputs: [...this.disabledInputs],
        disabledOutputs: [...this.disabledOutputs],
      },
    });
  }

  private saveSessionNow() {
    // Mid-switch the rack is half torn down — never persist that.
    if (!this.slotTree || this.switchingPreset) return;
    const full = this.snapshot();
    this.presetDirty = Daw.canonical(full) !== this.presetBaseline;
    saveRackSession({
      ...full,
      // The working copy leaves self-persisting devices to their own keys.
      slots: full.slots.map((entry) => {
        const plugin = this.plugins.get(entry.id);
        return plugin && isSlotAware(plugin) ? { ...entry, state: undefined } : entry;
      }),
      ui: {
        browserOpen: this.browserOpen,
        clockSource: this.clockSource,
        midiEnabled: this.midiAccessState === "ready" || this.storedMidiOptIn,
        theme: this.uiTheme,
        density: this.uiDensity,
        midiBindings: getBindingManager().exportBindings(),
      },
      preset: { id: this.currentPresetId, dirty: this.presetDirty },
    });
  }

  // --- App-level presets ---

  /**
   * Open a preset (or INIT): a full, deliberate switch — transport stops,
   * the board blacks out, every device unmounts through the ordinary path,
   * the snapshot remounts, the board comes back. Requests queue: only the
   * latest target runs once an in-flight switch lands.
   */
  openPreset(id: string): Promise<void> {
    this.presetTarget = id;
    if (this.presetSwitch) return this.presetSwitch;
    this.presetSwitch = (async () => {
      try {
        while (this.presetTarget !== null) {
          const target = this.presetTarget;
          this.presetTarget = null;
          await this.switchToPreset(target);
        }
      } finally {
        this.presetSwitch = null;
      }
    })();
    return this.presetSwitch;
  }

  /** A saved or factory preset by id (INIT is virtual — never found here). */
  private findPreset(id: string): AppPreset | undefined {
    return this.presets.find((p) => p.id === id) ?? factoryPresets().find((p) => p.id === id);
  }

  private async switchToPreset(id: string) {
    const preset = this.findPreset(id);
    if (id !== INIT_PRESET_ID && !preset) return;
    const session = preset ? preset.session : initSession();

    if (this.sessionSaveTimer !== null) {
      clearTimeout(this.sessionSaveTimer);
      this.sessionSaveTimer = null;
    }
    this.switchingPreset = true;
    try {
      if (this.transport.isPlaying) this.transport.stop();
      await this.outputStage.setBlackout(true);
      await this.teardownRack();

      this.transport.setBpm(session.transport?.bpm ?? 120);
      this.outputStage.setMasterGain(session.mixer?.master ?? 0.8);
      this.outputStage.setClickGain(session.mixer?.click ?? 0.8);
      await this.restoreSession(session, true);
      this.armFirstConsumer();
      this.currentPresetId = id;
      await this.renderSettled();
    } finally {
      this.switchingPreset = false;
      void this.outputStage.setBlackout(false);
    }
    this.presetBaseline = Daw.canonical(this.snapshot());
    this.saveSessionNow();
  }

  /** Unmount every device: modules first (SONG lifts its mutes while its
   * targets still live, MOTION stops dispatching), then the feeders, then
   * the mixers — a mixer ejected last has nothing left to evacuate, so a
   * preset switch never shuffles channels it is about to drop anyway. */
  private async teardownRack() {
    const ids = this.leafSlots().map((slot) => slot.id);
    const kindOf = (id: string) => this.plugins.get(id)?.descriptor.kind;
    const isModule = (id: string) => kindOf(id) === "module";
    const isMixer = (id: string) => kindOf(id) === "mixer";
    await Promise.all(ids.filter(isModule).map((id) => this.unmountSlot(id, { silent: true })));
    await Promise.all(ids.filter((id) => !isModule(id) && !isMixer(id)).map((id) => this.unmountSlot(id, { silent: true })));
    for (const id of ids.filter(isMixer)) {
      await this.unmountSlot(id, { silent: true });
    }
    this.kbSlotConfigs.clear();
    this.selectedSlotIds = new Set();
    this.syncKeyboardTargets();
  }

  /**
   * Save the workspace. With a name — or on INIT / a factory preset, which
   * are never written — it creates a new preset and makes it current; otherwise it overwrites
   * the current one. False when storage refused it (nothing changes).
   */
  savePreset(name?: string): boolean {
    if (this.switchingPreset) return false;
    const session = toPresetSession(this.snapshot());
    let next: AppPreset[];
    let id = this.currentPresetId;
    if (name !== undefined || isReadOnlyPreset(id)) {
      id = newPresetId();
      next = [
        ...this.presets,
        { id, name: sanitizePresetName(name) || defaultPresetName(this.presets), session },
      ];
    } else {
      next = this.presets.map((p) => (p.id === id ? { ...p, session } : p));
    }
    if (!savePresets(next)) return false;
    this.presets = next;
    this.currentPresetId = id;
    this.presetBaseline = Daw.canonical(session);
    this.saveSessionNow();
    return true;
  }

  renamePreset(id: string, name: string): boolean {
    const clean = sanitizePresetName(name);
    if (isReadOnlyPreset(id) || !clean) return false;
    const next = this.presets.map((p) => (p.id === id ? { ...p, name: clean } : p));
    if (!savePresets(next)) return false;
    this.presets = next;
    return true;
  }

  /** The export file: every saved preset plus the live workspace (`current`,
   * unsaved edits included) — what moves between browsers. Samples the
   * bundled sessions reference are embedded from the store (size-capped),
   * so sample-playing presets travel too. */
  async presetBundle(): Promise<string> {
    const name =
      this.currentPresetId === INIT_PRESET_ID
        ? "INIT"
        : (this.findPreset(this.currentPresetId)?.name ?? "PRESET");
    const current = {
      presetId: this.currentPresetId,
      name,
      dirty: this.presetDirty,
      session: toPresetSession(this.snapshot()),
    };
    const sessions = [...this.presets.map((p) => p.session), current.session];
    return buildPresetBundle(
      this.presets,
      current,
      await collectBundleSamples(sessions),
      // The controller map follows the file (the owner's call): the other
      // browser gets the same CC wiring the moment it imports.
      getBindingManager().exportBindings()
    );
  }

  async exportPresets() {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
    const url = URL.createObjectURL(new Blob([await this.presetBundle()], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `wasm-audio-presets-${stamp}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Merge an export file into the saved presets: same id replaces, new ids
   * append, and the file's unsaved workspace lands as "<NAME> WIP". The
   * working copy is never switched. Returns the number of presets taken,
   * null for an unreadable file, -1 when storage refused the write.
   */
  async importPresets(text: string): Promise<number | null> {
    const bundle = parsePresetBundle(text);
    if (!bundle) return null;
    // Embedded samples first, so a "MISSING" slot heals the moment its
    // preset opens. putSampleBytes recomputes the content hash: an entry
    // whose data doesn't match its claimed id stores under the TRUE hash
    // and the forged reference simply stays missing.
    for (const [id, entry] of Object.entries(bundle.samples)) {
      try {
        const record = await putSampleBytes(base64ToBytes(entry.data), entry.name, entry.type);
        if (record.id !== id) {
          console.warn("preset import: sample data does not match its id, skipped", id);
        }
      } catch (err) {
        console.warn("preset import: sample store write failed", id, err);
      }
    }
    // The file's controller map merges like presets do: same CC (sourceId)
    // replaces, new CCs append — and it lands even when the file brought no
    // presets, since it is session chrome, not preset content.
    if (bundle.midiBindings.length > 0) {
      const mgr = getBindingManager();
      const merged = new Map(mgr.exportBindings().map((b) => [b.sourceId, b]));
      for (const b of bundle.midiBindings) merged.set(b.sourceId, b);
      mgr.importBindings([...merged.values()]);
      this.scheduleSessionSave();
    }
    const next = [...this.presets];
    let count = 0;
    for (const p of bundle.presets) {
      const at = next.findIndex((q) => q.id === p.id);
      if (at >= 0) next[at] = p;
      else next.push(p);
      count++;
    }
    if (bundle.current?.dirty) {
      const base = bundle.current.name.replace(/ WIP$/, "").slice(0, PRESET_NAME_MAX - 4);
      // One WIP per name: importing the same file twice replaces, never stacks.
      const name = sanitizePresetName(`${base} WIP`);
      const at = next.findIndex((q) => q.name === name);
      if (at >= 0) next[at] = { ...next[at], session: bundle.current.session };
      else next.push({ id: newPresetId(), name, session: bundle.current.session });
      count++;
    }
    if (count === 0) return 0;
    if (!savePresets(next)) return -1;
    this.presets = next;
    return count;
  }

  /** Delete a preset. Deleting the current one leaves the rack as it is and
   * re-parents the working copy to INIT (so it reads unsaved). */
  deletePreset(id: string): boolean {
    if (isReadOnlyPreset(id)) return false;
    const next = this.presets.filter((p) => p.id !== id);
    if (!savePresets(next)) return false;
    this.presets = next;
    if (this.currentPresetId === id) {
      this.currentPresetId = INIT_PRESET_ID;
      this.presetBaseline = Daw.canonical(initSession());
      this.saveSessionNow();
    }
    return true;
  }

  private saveStrip(slotId: string) {
    const core = this.coreOf(slotId);
    const channel = core?.getChannel(slotId);
    if (!channel) {
      // Not on any core right now (fall-through, mid-retarget): the cache
      // holds the last known settings — they survive on the entry either
      // way (fork C), pruned of ejected loops like a live strip.
      const cached = this.stripCache.get(slotId);
      if (!cached) return undefined;
      return {
        ...cached,
        sends: Object.fromEntries(
          Object.entries(cached.sends).filter(([id]) => this.graph.hasBus(id))
        ),
      };
    }
    // Send levels for ejected loops would otherwise pile up forever.
    const strip = { ...channel.strip, sends: core!.pruneSends(channel.strip.sends) };
    // Rest values, like device state above: a strip under automation reads
    // what it held before the module took it — a sweep never dirties a
    // preset and a save never bakes a mid-sweep value.
    return getParamDirectory().restState(stripTargetId(slotId), strip);
  }

  /** Strip snapshots for a device's separate-out channels, keyed by voice. */
  private saveAuxStrips(slotId: string, plugin?: Plugin) {
    if (!plugin || !isAuxOutputProvider(plugin)) return undefined;
    let out: Record<string, ChannelStripState> | undefined;
    for (const aux of plugin.getAuxOutputs()) {
      const strip = this.saveStrip(`${slotId}:${aux.id}`);
      if (strip) (out ??= {})[aux.id] = strip;
    }
    return out;
  }

  private onSlotConfigChanged() {
    // Header edits include the HW out steppers — keep the sender in step.
    this.syncMidiOutRoutes();
    this.scheduleSessionSave();
  }

  // Attach/detach a slot's device to the master transport (SYNC toggle). The
  // quantized-launch handle (setTransport) rides along only while synced.
  private wireSync(slotId: string, sync: boolean) {
    const plugin = this.plugins.get(slotId);
    if (!plugin || !isTransportChild(plugin)) return;
    const withHandle = plugin as unknown as { setTransport?: (t: TransportController | null) => void };
    if (sync) {
      withHandle.setTransport?.(this.transport);
      this.transport.addChild(plugin);
    } else {
      this.transport.removeChild(plugin);
      withHandle.setTransport?.(null);
    }
  }

  private onSlotSyncChanged(e: CustomEvent<{ slotId: string; sync: boolean }>) {
    this.wireSync(e.detail.slotId, e.detail.sync);
  }

  /** The slot header's OUT stepper moved: the device re-homes, strip
   * settings carried along (the stepper already wrote config.feeds). */
  private onSlotFeedsChanged = (e: CustomEvent<{ slotId: string }>) => {
    const slot = this.leafSlots().find((s) => s.id === e.detail.slotId);
    if (!slot) return;
    void this.retargetFeeder(slot).then(() => this.scheduleSessionSave());
  };

  // --- A strip's insert slots: +, drag, × ---

  private onStripInsertAdd = (e: CustomEvent<{ key: string; pluginId: string }>) => {
    void this.mountInsert(e.detail.pluginId, e.detail.key);
  };

  private onStripInsertMove = (e: CustomEvent<{ slotId: string; index: number }>) => {
    this.moveInsert(e.detail.slotId, e.detail.index);
  };

  private onStripInsertRemove = (e: CustomEvent<{ slotId: string }>) => {
    void this.unmountSlot(e.detail.slotId);
  };

  /** Swap-unwire facade for device-slot elements: unplug a slot's source
   * wherever it currently lands (its core's channel, or the fall-through). */
  private deviceRouter = {
    clearRouting: (slotId: string) => {
      this.coreOf(slotId)?.clearRouting(slotId);
      const node = this.fallThroughNodes.get(slotId);
      if (node) {
        try { node.disconnect(this.outputStage.input); } catch { /* already disconnected */ }
        this.fallThroughNodes.delete(slotId);
      }
    },
  };

  // --- Keyboard targeting ---

  private onSlotSelected(e: CustomEvent<{ slotId: string; pluginId?: string; channel: Channel }>) {
    const { slotId, pluginId, channel } = e.detail;
    // The KB button only renders for slots that consume MIDI, so reaching here
    // already means "this slot wants the keyboard" — no type check needed.
    const reg = pluginId ? pluginRegistry.get(pluginId) : undefined;
    this.kbSlotConfigs.set(slotId, {
      channel,
      octaveShift: reg?.keyboardOctaveShift ?? 0,
    });
    this.selectedSlotIds = new Set([...this.selectedSlotIds, slotId]);
    this.syncKeyboardTargets();
  }

  private onSlotDeselected(e: CustomEvent<{ slotId: string }>) {
    this.kbSlotConfigs.delete(e.detail.slotId);
    const next = new Set(this.selectedSlotIds);
    next.delete(e.detail.slotId);
    this.selectedSlotIds = next;
    this.syncKeyboardTargets();
  }

  private syncKeyboardTargets() {
    this.keyboard.setTargets(Array.from(this.kbSlotConfigs.values()));
  }

  render() {
    if (!this.ready || !this.slotTree) return html``;
    return html`
      <transport-bar
        .transport=${this.transport}
        .audioContext=${this.audioContext}
        .clockSources=${this.midiInputNames}
        .clockSource=${this.clockSource}
        .clockOut=${this.clockOutEnabled}
        .hasOutputs=${this.midiOutputNames.length > 0}
        .midiAccess=${this.midiAccessState}
        @midi-panel=${this.onMidiPanel}
        @clock-source=${this.onClockSource}
        @clock-out=${this.onClockOut}
      >
        <theme-bar
          slot="menu"
          .theme=${this.uiTheme}
          .density=${this.uiDensity}
          @theme-change=${this.onThemeChange}
          @density-change=${this.onDensityChange}
        ></theme-bar>
        <preset-bar
          slot="menu"
          .factory=${factoryPresets().map((p) => ({ id: p.id, name: p.name }))}
          .presets=${this.presets.map((p) => ({ id: p.id, name: p.name }))}
          .currentId=${this.currentPresetId}
          .dirty=${this.presetDirty}
          @preset-open=${this.onPresetOpen}
          @preset-save=${this.onPresetSave}
          @preset-save-as=${this.onPresetSaveAs}
          @preset-rename=${this.onPresetRename}
          @preset-delete=${this.onPresetDelete}
          @preset-export=${this.onPresetExport}
          @preset-import=${this.onPresetImport}
        ></preset-bar>
        <control-readout slot="menu"></control-readout>
        <output-strip
          slot="menu"
          .output=${this.outputStage}
        ></output-strip>
      </transport-bar>
      <midi-panel
        .midi=${this.midi}
        .accessState=${this.midiAccessState}
        .disabledInputs=${this.disabledInputs}
        .disabledOutputs=${this.disabledOutputs}
        .anchor=${this.midiPanelAnchor}
        @midi-enable=${this.onMidiEnable}
        @port-toggle=${this.onPortToggle}
        @panel-close=${this.onMidiPanelClose}
      ></midi-panel>
      ${!this.audioReady
        ? html`
          <div class="power-overlay" @click=${this.powerOn}>
            <div class="power-box">
              <span class="power-title">WASM AUDIO</span>
              <span class="power-hint">click to power on</span>
            </div>
          </div>`
        : nothing}
      <div class="main-zone">
        <device-browser
          .open=${this.browserOpen}
          .emptyRack=${(this.slotTree.children ?? []).length === 0}
          @device-mount=${this.onDeviceMount}
          @browser-toggle=${this.onBrowserToggle}
        ></device-browser>
        <div
          class=${classMap({ "rack-viewport": true, "drag-over": this.rackDragOver })}
          @dragover=${this.onRackDragOver}
          @dragleave=${this.onRackDragLeave}
          @drop=${this.onRackDrop}
        >
          <device-slot
            root
            @slot-move=${this.onSlotMove}
            @device-mount=${this.onDeviceMount}
            .config=${this.slotTree}
            .plugins=${this.plugins}
            .bus=${this.midiBus}
            .midi=${this.midi}
            .audioContext=${this.audioContext}
            .router=${this.deviceRouter}
            .mixers=${this.mixerSlots().map((s) => ({ slotId: s.id, name: s.name }))}
            .outputStage=${this.outputStage}
            .selectedSlotIds=${this.selectedSlotIds}
            .disabledOutputs=${this.disabledOutputs}
            @slot-selected=${this.onSlotSelected}
            @slot-deselected=${this.onSlotDeselected}
            @slot-config-changed=${this.onSlotConfigChanged}
            @slot-feeds-changed=${this.onSlotFeedsChanged}
            @strip-insert-add=${this.onStripInsertAdd}
            @strip-insert-move=${this.onStripInsertMove}
            @strip-insert-remove=${this.onStripInsertRemove}
            @slot-eject=${this.onSlotEject}
            @slot-sync-changed=${this.onSlotSyncChanged}
            @strip-locate=${this.onStripLocate}
          ></device-slot>
        </div>
      </div>
    `;
  }

  // --- Preset bar ---

  private presetBar(): PresetBar | null {
    return this.shadowRoot?.querySelector("preset-bar") ?? null;
  }

  private onPresetOpen = (e: CustomEvent<{ id: string }>) => {
    void this.openPreset(e.detail.id);
  };

  /** A refused write (quota / storage off) reads FULL on the LCD. */
  private presetWrite(ok: boolean) {
    if (!ok) this.presetBar()?.flash("FULL");
  }

  private onPresetSave = () => this.presetWrite(this.savePreset());

  private onPresetSaveAs = (e: CustomEvent<{ name: string }>) =>
    this.presetWrite(this.savePreset(e.detail.name));

  private onPresetRename = (e: CustomEvent<{ id: string; name: string }>) =>
    this.presetWrite(this.renamePreset(e.detail.id, e.detail.name));

  private onPresetDelete = (e: CustomEvent<{ id: string }>) =>
    this.presetWrite(this.deletePreset(e.detail.id));

  private onPresetExport = () => void this.exportPresets();

  private onPresetImport = (e: CustomEvent<{ text: string }>) => {
    void this.importPresets(e.detail.text).then((count) => {
      this.presetBar()?.flash(count === null ? "BAD FILE" : count < 0 ? "FULL" : `IMPORTED ${count}`);
    });
  };

  private onDeviceMount(e: CustomEvent<{ pluginId: string }>) {
    void this.mountDevice(e.detail.pluginId);
  }

  // --- Drop-anywhere mounting: the whole rack viewport takes menu drags ---
  // Aiming for a prepared "+" slot is optional; a device dropped anywhere
  // in the rack mounts at the end of the last row (same as a rail click).

  @state()
  private rackDragOver = false;

  private static isPluginDrag(e: DragEvent): boolean {
    return e.dataTransfer?.types.includes("text/x-plugin-id") ?? false;
  }

  private onRackDragOver = (e: DragEvent) => {
    if (!Daw.isPluginDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (!this.rackDragOver) this.rackDragOver = true;
  };

  private onRackDragLeave = (e: DragEvent) => {
    // dragleave fires on every child transition — only clear when the
    // pointer actually left the viewport's box.
    const viewport = this.shadowRoot?.querySelector(".rack-viewport");
    if (!viewport) return;
    const r = viewport.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) return;
    this.rackDragOver = false;
  };

  private onRackDrop = (e: DragEvent) => {
    this.rackDragOver = false;
    // A prepared slot that already took this drop prevented it first.
    if (!Daw.isPluginDrag(e) || e.defaultPrevented) return;
    e.preventDefault();
    const pluginId = e.dataTransfer?.getData("text/x-plugin-id");
    if (pluginId) void this.mountDevice(pluginId);
  };

  private onAnyDragEnd = () => {
    if (this.rackDragOver) this.rackDragOver = false;
  };

  private onBrowserToggle(e: CustomEvent<{ open: boolean }>) {
    this.browserOpen = e.detail.open;
    this.scheduleSessionSave();
  }

  private onThemeChange(e: CustomEvent<{ theme: string }>) {
    this.uiTheme = sanitizeThemeId(e.detail.theme);
    setTheme(this.uiTheme);
    this.scheduleSessionSave();
  }

  private onDensityChange(e: CustomEvent<{ density: number }>) {
    this.uiDensity = sanitizeDensity(e.detail.density);
    setDensity(this.uiDensity);
    this.scheduleSessionSave();
  }

  /** A strip nameplate was clicked: scroll its device into view. The strip
   * is the way back to a feeder parked on a distant console. */
  private onStripLocate(e: CustomEvent<{ slotId: string }>) {
    // Aux strips are keyed `slot:voice` — locate the parent device.
    const slotId = e.detail.slotId.split(":")[0];
    this.findSlotElement(slotId)?.locate();
  }

  /** Walk the nested device-slot shadow roots (root → rows → leaves) for
   * the leaf hosting this slot id. */
  private findSlotElement(slotId: string): DeviceSlot | null {
    const walk = (el: DeviceSlot): DeviceSlot | null => {
      if (el.config?.id === slotId && el.config.mode === "leaf") return el;
      for (const child of el.shadowRoot?.querySelectorAll("device-slot") ?? []) {
        const found = walk(child as DeviceSlot);
        if (found) return found;
      }
      return null;
    };
    const root = this.shadowRoot?.querySelector("device-slot[root]") as DeviceSlot | null;
    return root ? walk(root) : null;
  }

  private onSlotEject(e: CustomEvent<{ slotId: string }>) {
    void this.unmountSlot(e.detail.slotId);
  }

  static get styles() {
    return css`
      /* The workspace grid: browser rail + scrolling rack under the one
       * chrome band (the transport strip, which carries OUTPUT on its menu
       * side — chrome never scrolls away). Item 7's timeline claims a
       * chrome row later. */
      :host {
        display: grid;
        grid-template-rows: auto minmax(0, 1fr);
        /* One column pinned to the viewport: an implicit auto column grows
         * to its widest child and pushes the chrome's right edge off-screen. */
        grid-template-columns: minmax(0, 1fr);
        height: 100%;
        width: 100%;
        /* The density axis (U2): every em-based font and spacing in the
         * workspace rides this one declaration; rem keeps it from
         * compounding down the tree. px size tokens ride --density where
         * the shared primitives consume them. */
        font-size: calc(1rem * var(--density));
      }

      /* Middle row: browser rail + rack viewport. The explicit 1fr row
       * pins the children to the viewport band, so the browser rail
       * scrolls inside it instead of growing the row past the window. */
      .main-zone {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr);
        min-height: 0;
        overflow: hidden;
      }

      .rack-viewport {
        overflow-y: auto;
        min-height: 0;
        padding: 24px;
        /* Locate (strip → device) scrolls land with breathing room. */
        scroll-padding: 24px;
        box-sizing: border-box;
        scrollbar-width: thin;
      }

      /* A device drag from the menu lights the whole viewport up as the
       * drop zone — the prepared "+" slots are an invitation, not a target
       * you have to hit. */
      .rack-viewport.drag-over {
        box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--lcd-led-on-color) 45%, transparent);
      }

      .power-overlay {
        position: fixed;
        inset: 0;
        z-index: 100;
        display: flex;
        align-items: center;
        justify-content: center;
        background: color-mix(in srgb, var(--body-background) 96%, transparent);
        cursor: pointer;
      }

      .power-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        padding: 32px 48px;
        background: var(--main-panel-color);
        border: 1px solid var(--medium);
        border-radius: 0.5rem;
      }

      .power-title {
        font-size: 1.6em;
        color: var(--main-panel-label-color);
        letter-spacing: 0.1em;
      }

      .power-hint {
        font-size: 0.7em;
        text-transform: uppercase;
        letter-spacing: 0.15em;
        color: var(--lcd-led-on-color);
        animation: power-pulse 1.6s ease-in-out infinite alternate;
      }

      @keyframes power-pulse {
        from { opacity: 1; }
        to { opacity: 0.35; }
      }
    `;
  }
}
