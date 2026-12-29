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
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { repeat } from "lit/directives/repeat.js";

import { Plugin, InstrumentPlugin, MidiSourcePlugin, MidiConsumer, isInstrumentPlugin, isMidiSourcePlugin, isMidiConsumer, isLearnable, isTransportChild, hasPresets, PresetEntry } from "../../core/types";
import { pluginRegistry } from "../../core/plugin-registry";
import { SlotConfig, insertHostId } from "../../core/slot";
import { MidiBus } from "../../midi/bus/bus";
import { Midi } from "../../midi/api";
import { Channel, Disposable, INTERNAL_SOURCE, MidiEvent, RouteFilter, Status } from "../../midi/types";
import { isNoteOn, isNoteOff } from "../../midi/codec/decode";
import { getBindingManager } from "../../control/binding-manager";
import { OutputStage, getRoutingService } from "../../mixer";
import "../device-picker";
import { DevicePicker, PickerAnchor } from "../device-picker";
import { pressableStyles } from "../common/controls/pressable-styles";

/** Label for the synthetic slot holding the user's own working state. */
const USER_PRESET = "USER";

/**
 * Plugins return a shallow copy of a nested state object, so hold a real
 * value copy rather than something later edits could reach into.
 */
function snapshot(state: unknown): unknown {
  try {
    return structuredClone(state);
  } catch {
    return JSON.parse(JSON.stringify(state));
  }
}

@customElement("device-slot")
export class DeviceSlot extends LitElement {
  @property({ attribute: false })
  config: SlotConfig;

  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  childSlots?: SlotConfig[];

  @property({ attribute: false })
  plugins?: Map<string, Plugin>;

  @property({ attribute: false })
  bus?: MidiBus;

  @property({ attribute: false })
  midi?: Midi;

  @property({ attribute: false })
  audioContext?: AudioContext;

  /** Shell-owned swap-unwire facade: unplugs a slot's audio source
   * wherever it currently lands (a mixer core's channel, or the
   * fall-through) — the slot never knows which console hosts it. */
  @property({ attribute: false })
  router?: { clearRouting(slotId: string): void };

  /** Mounted mixer devices in desk order — the OUT stepper's cycle. */
  @property({ attribute: false })
  mixers: Array<{ slotId: string; name: string }> = [];


  @property({ attribute: false })
  outputStage?: OutputStage;

  @property({ attribute: false })
  selectedSlotIds: Set<string> = new Set();

  /** Patchbay-unpatched output names: absent from the HW stepper cycle, and
   * a route naming one ghosts exactly like an unplugged port. */
  @property({ attribute: false })
  disabledOutputs: Set<string> = new Set();

  @state()
  private midiChannel: Channel | "omni" = "omni";

  @state()
  private outputChannel: Channel = 0 as Channel;

  @state()
  private inputDevice: string | "all" = "all";

  @state()
  private availableInputs: string[] = [];

  @state()
  private availableOutputs: string[] = [];

  // Hardware MIDI out route (midi-source slots): port name (null = OFF) and
  // the channel rewritten onto the wire — the shell owns the actual sender.
  @state()
  private hwPort: string | null = null;

  @state()
  private hwChannel: Channel = 0 as Channel;

  @state()
  private learning = false;

  @state()
  private presets: PresetEntry[] = [];

  // Index 0 is the synthetic USER slot; 1..n are this.presets[0..n-1].
  @state()
  private presetIndex = 0;

  // The working state, captured on the way out of USER so browsing the
  // factory presets can never destroy it.
  private userSnapshot: unknown | null = null;

  private busSubscription: Disposable | null = null;
  private activeNotes = new Set<number>();
  private portChangeCleanup: (() => void) | null = null;
  private controlChangeListener: EventListener | null = null;
  private learnStateListener: (() => void) | null = null;
  private wiredPlugin: Plugin | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.resizeObserver.observe(this);
    this.midiChannel = this.config?.midiChannel ?? "omni";
    this.outputChannel = this.config?.outputChannel ?? (0 as Channel);
    this.inputDevice = this.config?.inputDevice ?? "all";
    this.hwPort = this.config?.hwPort ?? null;
    this.hwChannel = (this.config?.hwChannel ?? this.config?.outputChannel ?? 0) as Channel;
    this.collapsed = this.config?.collapsed === true;
    this.setupCoreFeatures();
    // The shell settles inserts asynchronously: an insert's panel follows
    // what it published (live on its strip, or waiting for it).
    getRoutingService().addEventListener("inserts-changed", this.onInsertsChanged);
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has("config") || changed.has("plugin") || changed.has("bus") || changed.has("audioContext") || changed.has("router")) {
      // Unwire the outgoing plugin on swap, or its audio stays connected and
      // its mixer routing keeps pointing at a device this slot no longer hosts.
      if (this.wiredPlugin && this.wiredPlugin !== this.plugin) {
        if (isInstrumentPlugin(this.wiredPlugin)) {
          (this.wiredPlugin as InstrumentPlugin).disconnectAudio();
        }
        this.router?.clearRouting(this.config.id);
        this.outputStage?.clearClickRouting(this.config.id);
      }
      this.wiredPlugin = this.plugin ?? null;
      this.wireRouting();
      this.setupCoreFeatures();
    }
    if (changed.has("midi")) {
      this.syncDeviceList();
    }
    if (this.config?.mode === "leaf") {
      // naturalWidth devices shrink the whole slot to their content —
      // the desk packs mixed sizes, so a pedal stops paying synth rent.
      this.style.width = this.isNaturalWidth() ? "fit-content" : "";
      this.toggleAttribute("insert", this.isInsert);
    }
    if (this.config?.mode === "branch" && !this.hasAttribute("root")) {
      const branch = this.shadowRoot?.querySelector(".branch.row");
      if (branch) {
        this.resizeObserver.disconnect();
        this.resizeObserver.observe(this);
        for (const el of branch.querySelectorAll(":scope > .unit, :scope > .prepared-slot")) {
          this.resizeObserver.observe(el);
        }
      }
      // Synchronous pack after render keeps the first paint settled.
      this.packRow();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.resizeObserver.disconnect();
    if (this.locateTimer !== null) {
      clearTimeout(this.locateTimer);
      this.locateTimer = null;
    }
    getRoutingService().removeEventListener("inserts-changed", this.onInsertsChanged);
    this.teardown();
  }

  private wireRouting() {
    this.busSubscription?.dispose();
    this.busSubscription = null;
    this.activeNotes.clear();

    if (!this.bus) return;
    if (this.config?.mode !== "leaf" || !this.plugin) return;

    // A plugin can be both: the sequencer emits MIDI *and* records what it is
    // fed, so these are two independent capabilities rather than a choice.
    if (isMidiSourcePlugin(this.plugin)) {
      (this.plugin as MidiSourcePlugin).connectMidiOutput(this.bus);
      (this.plugin as MidiSourcePlugin).setOutputChannel(this.outputChannel);
    }

    if (isMidiConsumer(this.plugin)) {
      const filter: RouteFilter = {};
      if (this.midiChannel !== "omni") {
        filter.channel = this.midiChannel as Channel;
      }
      if (this.inputDevice === "internal") {
        filter.source = INTERNAL_SOURCE;
      } else if (this.inputDevice !== "all") {
        filter.source = this.inputDevice;
      }

      const consumer = this.plugin as Plugin & MidiConsumer;
      this.busSubscription = this.bus.subscribe(
        (event: MidiEvent) => {
          if (isNoteOn(event)) this.activeNotes.add(event.data1);
          else if (isNoteOff(event)) this.activeNotes.delete(event.data1);
          consumer.receive(event);
        },
        Object.keys(filter).length > 0 ? filter : undefined
      );
    }
  }

  private syncDeviceList() {
    if (!this.midi) {
      this.availableInputs = [];
      this.availableOutputs = [];
      return;
    }
    this.availableInputs = this.midi.inputNames();
    this.availableOutputs = this.midi.outputNames();
    this.portChangeCleanup?.();
    this.portChangeCleanup = this.midi.onPortChange(() => {
      this.availableInputs = this.midi!.inputNames();
      this.availableOutputs = this.midi!.outputNames();
    });
  }

  private teardown() {
    // Wiring-only cleanup: the SHELL (daw-element) owns plugin lifecycle —
    // it disposes the plugin and clears mixer routing in unmountSlot(). DOM
    // disconnect is NOT unmount: keyed repeat() moves elements on reorder
    // (disconnect + reconnect), so disposing here would kill live devices.
    this.busSubscription?.dispose();
    this.busSubscription = null;
    this.activeNotes.clear();
    this.portChangeCleanup?.();
    this.portChangeCleanup = null;
    this.wiredPlugin = null;
    this.teardownCoreFeatures();
  }

  private setupCoreFeatures() {
    if (this.config?.mode !== "leaf" || !this.plugin) return;

    if (hasPresets(this.plugin)) {
      this.presets = this.plugin.getFactoryPresets();
    }

    this.setupBindingManager();
  }

  private setupBindingManager() {
    // Remove-then-add: this re-runs whenever the plugin or config changes, and
    // the listeners must close over the CURRENT plugin and slot id — the old
    // guard flag kept them bound to the first plugin forever. The MIDI adapter
    // itself is app-level (registered once by daw-element), not per slot.
    this.teardownCoreFeatures();
    if (!this.plugin || !isLearnable(this.plugin)) return;

    const bm = getBindingManager();
    const plugin = this.plugin;
    const mySlotId = this.config.id;
    this.controlChangeListener = ((e: CustomEvent) => {
      const { controlId, value, slotId } = e.detail;
      if (slotId !== mySlotId) return;
      if (isLearnable(plugin)) {
        plugin.handleControlChange(controlId, value);
      }
    }) as EventListener;
    bm.addEventListener("control-change", this.controlChangeListener);

    this.learnStateListener = () => {
      this.learning = bm.isLearningSlot(this.config.id);
    };
    bm.addEventListener("learn-state-change", this.learnStateListener);
  }

  private teardownCoreFeatures() {
    const bm = getBindingManager();
    if (this.controlChangeListener) {
      bm.removeEventListener("control-change", this.controlChangeListener);
      this.controlChangeListener = null;
    }
    if (this.learnStateListener) {
      bm.removeEventListener("learn-state-change", this.learnStateListener);
      this.learnStateListener = null;
    }
  }

  private toggleLearnMode() {
    const bm = getBindingManager();
    if (bm.isLearningSlot(this.config.id)) {
      bm.exitLearnMode();
    } else {
      bm.enterLearnMode(this.config.id);
    }
  }

  private onPresetPrev() {
    this.stepPreset(-1);
  }

  private onPresetNext() {
    this.stepPreset(1);
  }

  /** USER + every factory preset. */
  private get presetCount(): number {
    return this.presets.length + 1;
  }

  private get presetName(): string {
    if (this.presetIndex === 0) return USER_PRESET;
    return this.presets[this.presetIndex - 1]?.name ?? "";
  }

  private stepPreset(delta: number) {
    if (this.presets.length === 0 || !this.plugin) return;

    const next = (this.presetIndex + delta + this.presetCount) % this.presetCount;
    if (next === this.presetIndex) return;

    // Leaving USER: snapshot first. Loading a preset replaces the plugin's
    // whole state — for the sequencer it clears all 40 patterns — so without
    // this there is no way back to your own work.
    if (this.presetIndex === 0) {
      this.userSnapshot = snapshot(this.plugin.getState());
    }

    this.presetIndex = next;
    this.applyPreset();
  }

  private applyPreset() {
    if (!this.plugin) return;

    if (this.presetIndex === 0) {
      // Nothing to restore until USER has actually been left once.
      if (this.userSnapshot !== null) this.plugin.loadState(this.userSnapshot);
      return;
    }

    if (!hasPresets(this.plugin)) return;
    const preset = this.presets[this.presetIndex - 1];
    if (preset) {
      this.plugin.loadState(preset.state);
    }
  }

  private flushNotesOff(plugin: MidiConsumer) {
    const now = performance.now();
    for (const note of this.activeNotes) {
      plugin.receive({ status: Status.NOTE_OFF, channel: 0 as Channel, data1: note, data2: 0, timestamp: now, source: INTERNAL_SOURCE });
    }
    this.activeNotes.clear();
  }

  private onInChannelChange(delta: number) {
    if (this.config?.mode !== "leaf" || !this.plugin) return;

    if (this.midiChannel === "omni") {
      this.midiChannel = delta > 0 ? (0 as Channel) : (15 as Channel);
    } else {
      const next = this.midiChannel + delta;
      this.midiChannel = next < 0 || next > 15 ? "omni" : (next as Channel);
    }

    if (isMidiConsumer(this.plugin)) {
      this.flushNotesOff(this.plugin as Plugin & MidiConsumer);
    }
    this.config.midiChannel = this.midiChannel;
    this.wireRouting();
    this.notifyConfigChanged();

    if (this.kbActive) {
      const channel = this.midiChannel === "omni" ? (0 as Channel) : this.midiChannel;
      this.dispatchEvent(new CustomEvent("slot-selected", {
        detail: { slotId: this.config.id, pluginId: this.config.pluginId, channel, isInstrument: true },
        bubbles: true,
        composed: true,
      }));
    }
  }

  private onOutChannelChange(delta: number) {
    if (this.config?.mode !== "leaf" || !this.plugin) return;
    if (!isMidiSourcePlugin(this.plugin)) return;

    this.outputChannel = Math.max(0, Math.min(15, this.outputChannel + delta)) as Channel;
    (this.plugin as MidiSourcePlugin).setOutputChannel(this.outputChannel);
    this.config.outputChannel = this.outputChannel;
    this.notifyConfigChanged();
  }

  // --- Hardware MIDI out (the SOURCE-stepper semantics from the transport
  // strip: OFF first, then every output; a vanished stored name is not in
  // the cycle, so stepping away from it drops it) ---

  private stepHwPort(dir: 1 | -1) {
    if (this.config?.mode !== "leaf" || !this.plugin) return;
    const cycle: (string | null)[] = [null, ...this.enabledOutputs];
    const idx = this.hwPort === null ? 0 : cycle.indexOf(this.hwPort);
    const next = idx === -1
      ? dir === 1 ? cycle[cycle.length > 1 ? 1 : 0] : null
      : cycle[(idx + dir + cycle.length) % cycle.length];
    if (next === this.hwPort) return;
    // The first pick defaults the wire channel to mirror the bus OUT.
    if (this.hwPort === null && next !== null && this.config.hwChannel === undefined) {
      this.hwChannel = this.outputChannel;
      this.config.hwChannel = this.hwChannel;
    }
    this.hwPort = next;
    this.config.hwPort = next;
    this.notifyConfigChanged();
  }

  private stepHwChannel(delta: number) {
    if (this.config?.mode !== "leaf" || !this.plugin) return;
    this.hwChannel = Math.max(0, Math.min(15, this.hwChannel + delta)) as Channel;
    this.config.hwChannel = this.hwChannel;
    this.notifyConfigChanged();
  }

  // --- Audio out routing (item 29): the OUT stepper — CONSOLE | <other
  // mixers> | OUT, the HW PORT stepper's shape. The config's `feeds` is the
  // stored edge (absent = default, the first mixer in desk order; null =
  // OUT, straight to the output stage); the shell re-homes the device's
  // strips on change, settings carried along. ---

  /** The stepper's cycle: every mixer (never self), then OUT. */
  private get routeCycle(): (string | null)[] {
    return [...this.mixers.filter((m) => m.slotId !== this.config.id).map((m) => m.slotId), null];
  }

  /** The DAG rule (fork F): an edge the unified graph refuses is ghosted —
   * stepping skips it, exactly as the board ghosts a refused send knob. */
  private routeAllowed(target: string | null): boolean {
    if (target === null) return true;
    return getRoutingService().canRoute(this.config.id, target);
  }

  /** The stored choice resolved for display: an explicit mixer while it is
   * mounted, OUT when explicit, else the default the shell would pick. */
  private get resolvedRoute(): string | null {
    const feeds = this.config.feeds;
    if (feeds === null) return null;
    if (typeof feeds === "string" && this.routeCycle.includes(feeds)) return feeds;
    return this.routeCycle.find((t) => t !== null && this.routeAllowed(t)) ?? null;
  }

  private get routeDisplay(): string {
    const route = this.resolvedRoute;
    if (route === null) return "OUT";
    return this.mixers.find((m) => m.slotId === route)?.name ?? "OUT";
  }

  private stepRoute(dir: 1 | -1) {
    if (this.config?.mode !== "leaf" || !this.plugin) return;
    const cycle = this.routeCycle;
    if (cycle.length <= 1) return;
    const current = this.resolvedRoute;
    let idx = cycle.indexOf(current);
    if (idx === -1) idx = cycle.length - 1;
    for (let step = 1; step <= cycle.length; step++) {
      const next = cycle[(((idx + dir * step) % cycle.length) + cycle.length) % cycle.length];
      if (next === current) return; // looped: nothing else is legal
      if (!this.routeAllowed(next)) continue; // ghosted: would close a loop
      this.config.feeds = next;
      this.requestUpdate();
      this.dispatchEvent(new CustomEvent("slot-feeds-changed", {
        detail: { slotId: this.config.id },
        bubbles: true,
        composed: true,
      }));
      return;
    }
  }

  // --- Inserts (item 30): an effect a strip owns. It is born inserted from
  // the strip's "+" and racks under its device; it has no output of its own
  // (its audio leaves through the strip it sits on), so no OUT stepper. ---

  /** This slot is an effect inserted on a strip. */
  private get isInsert(): boolean {
    return this.config?.mode === "leaf" && !!this.config.insert && this.plugin?.descriptor.kind === "effect";
  }

  /** Its strip is not routed right now (a separate out switched off): the
   * insert waits, off every path, and ghosts until the strip returns. */
  private get insertWaiting(): boolean {
    return this.isInsert && getRoutingService().insertTargetOf(this.config.id) === null;
  }

  /** The voice strip an insert sits on, when it is not its device's main
   * one (`slot-5:kick` → KICK) — two chains under one device stay legible. */
  private get insertVoice(): string | null {
    const key = this.config?.insert;
    if (!key || !this.isInsert) return null;
    const voice = key.split(":")[1];
    return voice ? voice.toUpperCase() : null;
  }

  private onInsertsChanged = () => {
    if (this.config?.mode === "leaf") this.requestUpdate();
  };

  private renderRouteStepper() {
    if (!this.plugin) return nothing;
    const kind = this.plugin.descriptor.kind;
    // Sequencers sum into the CLICK bus and modules carry no audio — only
    // strip-taking devices route.
    if (kind === "sequencer" || kind === "module") return nothing;
    // An insert has no output of its own to route — a different kind of
    // unit, not a mode: the group is simply not part of its header.
    if (this.isInsert) return nothing;
    const cycle = this.routeCycle;
    // With no other mixer mounted there is nothing to choose: the group
    // ghosts in place (conditional relevance — never removed).
    const dead = cycle.length <= 1;
    const refused = cycle.some((t) => t !== null && !this.routeAllowed(t));
    return html`
      <div
        class=${classMap({ "control-group": true, "route-dead": dead })}
        title=${refused
          ? "audio out — a skipped mixer would close a feedback loop"
          : "audio out — a mixer strip, or OUT (straight to the output stage)"}
      >
        <label class="control-label">OUT</label>
        <div class="channel-control route-out">
          <button class="ch-btn" ?disabled=${dead} @click=${() => this.stepRoute(-1)}>-</button>
          <lcd-element .text=${this.routeDisplay}></lcd-element>
          <button class="ch-btn" ?disabled=${dead} @click=${() => this.stepRoute(1)}>+</button>
        </div>
      </div>
    `;
  }

  private onDeviceChange(e: Event) {
    const select = e.target as HTMLSelectElement;
    this.inputDevice = select.value;
    this.config.inputDevice = this.inputDevice;
    this.wireRouting();
    this.notifyConfigChanged();
  }

  // Header edits mutate the shared SlotConfig (the rack's source of truth);
  // the shell listens for this to persist the session.
  private notifyConfigChanged() {
    this.dispatchEvent(new CustomEvent("slot-config-changed", {
      detail: { slotId: this.config.id },
      bubbles: true,
      composed: true,
    }));
  }

  private get inChannelDisplay(): string {
    return this.midiChannel === "omni" ? "OMNI" : `CH ${this.midiChannel + 1}`;
  }

  private get outChannelDisplay(): string {
    return `CH ${this.outputChannel + 1}`;
  }

  /** Outputs the HW stepper offers: connected AND patched in the patchbay. */
  private get enabledOutputs(): string[] {
    return this.availableOutputs.filter((name) => !this.disabledOutputs.has(name));
  }

  /** A stored route whose port vanished or was unpatched: shown ghosted,
   * the sender inert. */
  private get hwPortMissing(): boolean {
    return this.hwPort !== null && !this.enabledOutputs.includes(this.hwPort);
  }

  private get kbActive(): boolean {
    return this.selectedSlotIds.has(this.config?.id);
  }

  private onKbToggle() {
    if (this.kbActive) {
      this.dispatchEvent(new CustomEvent("slot-deselected", {
        detail: { slotId: this.config.id },
        bubbles: true,
        composed: true,
      }));
    } else {
      const channel = this.midiChannel === "omni" ? (0 as Channel) : this.midiChannel;
      this.dispatchEvent(new CustomEvent("slot-selected", {
        detail: { slotId: this.config.id, pluginId: this.config.pluginId, channel, isInstrument: true },
        bubbles: true,
        composed: true,
      }));
    }
  }

  render() {
    if (!this.config) return nothing;

    if (this.config.mode === "branch") {
      return this.renderBranch();
    }
    return this.renderLeaf();
  }

  private renderBranch() {
    const children = this.config.children ?? [];
    if (this.hasAttribute("root")) {
      // The root is a column of ROWS (the last one pads itself with prepared
      // "+" slots), plus a drop zone that starts a new row.
      return html`
        <div class="branch">
          ${repeat(children, (c) => c.id, (c, i) => this.renderChildSlot(c, i === children.length - 1))}
          ${children.length === 0 ? this.renderPreparedSlot(0) : nothing}
          ${this.renderDevicePicker()}
        </div>
      `;
    }
    // A row is a DESK: devices keep the user's order, the packer does the
    // gravity — each lands in the shortest column, so short devices stack
    // beside tall ones instead of leaving dead air. A dragged slot previews
    // its insertion gap with a marker the packer's geometry places.
    return html`
      <div
        class="branch row"
        @dragover=${this.onRowDragOver}
        @dragleave=${this.onRowDragLeave}
        @drop=${this.onRowDrop}
      >
        ${repeat(this.units, (u) => u.host.id, (u) => html`
          <div class=${classMap({ unit: true, loaded: u.inserts.length > 0 })}>
            ${this.renderChildSlot(u.host)}
            ${u.inserts.length > 0
              ? html`<div class="unit-inserts">
                  ${repeat(u.inserts, (c) => c.id, (c) => this.renderChildSlot(c))}
                </div>`
              : nothing}
          </div>
        `)}
        ${this.showAddTile ? this.renderPreparedSlot(0) : nothing}
        ${this.dropIndex !== -1 && this.markerStyle
          ? html`<div class="drop-marker" style=${this.markerStyle}></div>`
          : nothing}
        ${this.renderDevicePicker()}
      </div>
    `;
  }

  /** The desk's UNITS: each device with the inserts racked on its strips
   * stacked under it — one piece of gear to the packer and to a drag. The
   * shell keeps inserts right after their device (`pinInserts`); a stray
   * one is simply a unit of its own. */
  private get units(): Array<{ host: SlotConfig; inserts: SlotConfig[]; first: number }> {
    const units: Array<{ host: SlotConfig; inserts: SlotConfig[]; first: number }> = [];
    (this.config.children ?? []).forEach((child, i) => {
      const last = units[units.length - 1];
      if (child.insert && last && insertHostId(child.insert) === last.host.id) last.inserts.push(child);
      else units.push({ host: child, inserts: [], first: i });
    });
    return units;
  }

  /** Prepared "+" slots pad the last row to the line capacity the screen
   * offers (always at least one) — each is a drop target for a device
   * dragged from the menu AND a button: clicking pops the shared
   * device-picker over the slot. Mounts land where the slot sits. */
  private renderPreparedSlot(index: number) {
    return html`
      <button
        class=${classMap({ "prepared-slot": true, over: this.plugOverIndex === index })}
        title="add a device — click, or drop one from the rail"
        @click=${this.onPreparedClick}
        @dragover=${(e: DragEvent) => this.onPlugDragOver(e, index)}
        @dragleave=${() => { if (this.plugOverIndex === index) this.plugOverIndex = -1; }}
        @drop=${this.onPlugDrop}
      >
        <span class="prepared-plus">+</span>
      </button>
    `;
  }

  @state()
  private pickerAnchor: PickerAnchor | null = null;

  private onPreparedClick = (e: MouseEvent) => {
    this.pickerAnchor = DevicePicker.anchorFor((e.currentTarget as HTMLElement).getBoundingClientRect());
  };

  private closePicker = () => {
    if (this.pickerAnchor !== null) this.pickerAnchor = null;
  };

  private onPickerPick = (e: CustomEvent<{ pluginId: string }>) => {
    e.stopPropagation();
    this.closePicker();
    this.dispatchEvent(new CustomEvent("device-mount", {
      detail: { pluginId: e.detail.pluginId },
      bubbles: true,
      composed: true,
    }));
  };

  private renderDevicePicker() {
    return html`
      <device-picker
        .anchor=${this.pickerAnchor}
        @device-pick=${this.onPickerPick}
        @picker-close=${this.closePicker}
      ></device-picker>
    `;
  }

  // --- The packer: per-row masonry, order-preserving ------------------------

  /** Gap between packed slots — matches the root column's 24px rhythm. */
  private static readonly PACK_GAP = 24;

  private packLayout: {
    items: { el: HTMLElement; idx: number; x: number; y: number; w: number; h: number }[];
    gap: number;
  } | null = null;

  private packedOnce = false;
  private packRaf = 0;

  private schedulePack = () => {
    if (this.packRaf) return;
    this.packRaf = requestAnimationFrame(() => {
      this.packRaf = 0;
      this.packRow();
    });
  };

  /** Lay the row out like a desk of mixed-size gear, the way a person
   * racks hardware: walk children in the user's order and set each into
   * the leftmost gap that holds it without making the desk taller (ties
   * go to the top). Free rectangles, not a skyline — a pocket between
   * placed units stays a real gap, so a device that fits a hole fills
   * the hole. Only when no gap fits under that ceiling does a device
   * take the highest spot available, growing the desk the least.
   * Pure presentation — the stored order never changes here. The prepared
   * "+" bay packs last, so it sits exactly where the next mount lands. */
  private packRow() {
    const branch = this.shadowRoot?.querySelector(".branch.row") as HTMLElement | null;
    if (!branch) return;
    const items = [...branch.querySelectorAll(":scope > .unit, :scope > .prepared-slot")] as HTMLElement[];
    if (items.length === 0) {
      branch.style.height = "";
      this.packLayout = null;
      return;
    }
    const firstPack = !this.packedOnce;
    if (firstPack) branch.classList.add("no-anim");
    const gap = DeviceSlot.PACK_GAP;
    const rowW = branch.clientWidth;
    // Free rectangles over the open desk (maximal rects, unbounded below):
    // placing an item splits every free rect it overlaps into the side
    // remainders; rects contained in another prune away. Candidate spots
    // are the free rects' top-left corners — exactly the corners of holes.
    type Rect = { x: number; y: number; w: number; h: number };
    let free: Rect[] = [{ x: 0, y: 0, w: rowW, h: Infinity }];
    const layout: NonNullable<typeof this.packLayout>["items"] = [];
    let ceiling = 0; // height the desk already pays for (tallest placed bottom)
    items.forEach((el, idx) => {
      const w = Math.min(el.offsetWidth || 1, rowW);
      const h = el.offsetHeight;
      let tuck: { x: number; y: number } | null = null; // leftmost gap under the ceiling
      let grow: { x: number; y: number } | null = null; // least new height otherwise
      for (const r of free) {
        if (w > r.w + 0.5 || h > r.h) continue;
        const { x, y } = r;
        if (y + h <= ceiling + 0.5) {
          if (!tuck || x < tuck.x - 0.5 || (x < tuck.x + 0.5 && y < tuck.y)) tuck = { x, y };
        } else if (!grow || y < grow.y - 0.5 || (y < grow.y + 0.5 && x < grow.x)) {
          grow = { x, y };
        }
      }
      const best = tuck ?? grow ?? { x: 0, y: ceiling + (layout.length ? gap : 0) };
      el.style.transform = `translate(${best.x}px, ${best.y}px)`;
      layout.push({ el, idx, x: best.x, y: best.y, w, h });
      ceiling = Math.max(ceiling, best.y + h);
      // Split: the placed footprint claims a gap halo on EVERY side (not
      // just right/bottom — a later device tucked left of or above this one
      // must keep its margin too); each overlapped free rect leaves its
      // four side remainders.
      const P = { x: best.x - gap, y: best.y - gap, w: w + 2 * gap, h: h + 2 * gap };
      const split: Rect[] = [];
      for (const r of free) {
        const overlaps = P.x < r.x + r.w && P.x + P.w > r.x && P.y < r.y + r.h && P.y + P.h > r.y;
        if (!overlaps) {
          split.push(r);
          continue;
        }
        if (P.x > r.x) split.push({ x: r.x, y: r.y, w: P.x - r.x, h: r.h });
        if (P.x + P.w < r.x + r.w) split.push({ x: P.x + P.w, y: r.y, w: r.x + r.w - (P.x + P.w), h: r.h });
        if (P.y > r.y) split.push({ x: r.x, y: r.y, w: r.w, h: P.y - r.y });
        if (P.y + P.h < r.y + r.h) split.push({ x: r.x, y: P.y + P.h, w: r.w, h: r.y + r.h - (P.y + P.h) });
      }
      // Prune: drop degenerate slivers and any rect contained in another
      // (exact duplicates keep their first copy).
      free = split.filter((r, i) => {
        if (r.w <= 1 || r.h <= 1) return false;
        return !split.some((s, j) => {
          if (j === i) return false;
          const contains = s.x <= r.x + 0.5 && s.y <= r.y + 0.5 &&
            s.x + s.w >= r.x + r.w - 0.5 && s.y + s.h >= r.y + r.h - 0.5;
          if (!contains) return false;
          const equal = Math.abs(s.x - r.x) <= 0.5 && Math.abs(s.y - r.y) <= 0.5 &&
            Math.abs(s.w - r.w) <= 0.5 && (s.h === r.h || Math.abs(s.h - r.h) <= 0.5);
          return equal ? j < i : true;
        });
      });
    });
    const usedW = Math.max(...layout.map((it) => it.x + it.w));
    const usedH = Math.max(...layout.map((it) => it.y + it.h));
    // Center the desk as a block; items keep their relative pack.
    const offsetX = Math.max(0, (rowW - usedW) / 2);
    if (offsetX > 0.5) {
      for (const it of layout) {
        it.x += offsetX;
        it.el.style.transform = `translate(${it.x}px, ${it.y}px)`;
      }
    }
    branch.style.height = `${Math.max(0, usedH)}px`;
    this.packLayout = { items: layout, gap };
    if (firstPack) {
      this.packedOnce = true;
      requestAnimationFrame(() => requestAnimationFrame(() => branch.classList.remove("no-anim")));
    }
  }

  private static isPluginDrag(e: DragEvent): boolean {
    return e.dataTransfer?.types.includes("text/x-plugin-id") ?? false;
  }

  private onPlugDragOver = (e: DragEvent, index: number) => {
    if (!DeviceSlot.isPluginDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (this.plugOverIndex !== index) this.plugOverIndex = index;
  };

  private onPlugDrop = (e: DragEvent) => {
    if (!DeviceSlot.isPluginDrag(e)) return;
    e.preventDefault();
    this.plugOverIndex = -1;
    const pluginId = e.dataTransfer?.getData("text/x-plugin-id");
    if (!pluginId) return;
    this.dispatchEvent(new CustomEvent("device-mount", {
      detail: { pluginId },
      bubbles: true,
      composed: true,
    }));
  };

  private renderChildSlot(childConfig: SlotConfig, isLastRow = false) {
    // Instances are keyed by SLOT id: two slots can host the same
    // device. repeat() keys element identity to slot identity, so
    // unmounting slot k tears down slot k's element — an unkeyed map
    // would recycle elements by index and detach the wrong one.
    const childPlugin = this.plugins?.get(childConfig.id);
    return html`
      <device-slot
        .showAddTile=${isLastRow}
        .config=${childConfig}
        .plugin=${childPlugin}
        .plugins=${this.plugins}
        .bus=${this.bus}
        .midi=${this.midi}
        .audioContext=${this.audioContext}
        .router=${this.router}
        .mixers=${this.mixers}
        .outputStage=${this.outputStage}
        .selectedSlotIds=${this.selectedSlotIds}
        .disabledOutputs=${this.disabledOutputs}
      ></device-slot>
    `;
  }

  // --- Drag-and-drop arrangement (HTML5 DnD; the slot label is the handle) ---

  /** Set on the LAST row by the root: this row pads with prepared slots. */
  @property({ attribute: false })
  showAddTile = false;

  @state()
  private plugOverIndex = -1;

  // Any size change re-packs the desk: the row's own width (window, rail,
  // dock, density) and every child's height (fold/unfold, device growth).
  // Leaf slots share the observer harmlessly — packRow() no-ops without a
  // row branch.
  private resizeObserver = new ResizeObserver(() => this.schedulePack());

  @state()
  private dropIndex = -1;

  @state()
  private markerStyle: string | null = null;

  @state()
  private dragging = false;

  private static isSlotDrag(e: DragEvent): boolean {
    return e.dataTransfer?.types.includes("text/x-slot-id") ?? false;
  }

  private onDragStart = (e: DragEvent) => {
    e.dataTransfer?.setData("text/x-slot-id", this.config.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    this.dragging = true;
  };

  private onDragEnd = () => {
    this.dragging = false;
  };

  private onRowDragOver = (e: DragEvent) => {
    if (!DeviceSlot.isSlotDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const branch = this.shadowRoot?.querySelector(".branch.row");
    const lay = this.packLayout;
    if (!branch || !lay) return;
    // Map the pointer to the nearest device on the desk; drop before it
    // when the pointer sits in its upper half, after it otherwise. The
    // index is an ORDER index (the slot-move contract); the marker is a
    // shelf line in that gap, as wide as the target device.
    const r = branch.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const { gap } = lay;
    const devices = lay.items.filter((it) => it.el.classList.contains("unit"));
    if (devices.length === 0) return;
    let nearest = devices[0];
    let bestD = Infinity;
    for (const it of devices) {
      const dx = Math.max(it.x - px, 0, px - (it.x + it.w));
      const dy = Math.max(it.y - py, 0, py - (it.y + it.h));
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        nearest = it;
      }
    }
    const before = py < nearest.y + nearest.h / 2;
    // Units pack in order, so item k IS unit k: the drop lands before the
    // unit's device or after its last insert (an ORDER index, as ever).
    const unit = this.units[nearest.idx];
    if (!unit) return;
    const index = before ? unit.first : unit.first + 1 + unit.inserts.length;
    const my = before ? Math.max(0, nearest.y - gap / 2 - 2) : nearest.y + nearest.h + gap / 2 - 2;
    const style = `transform: translate(${nearest.x}px, ${my}px); width: ${nearest.w}px;`;
    if (index !== this.dropIndex) this.dropIndex = index;
    if (style !== this.markerStyle) this.markerStyle = style;
  };

  private onRowDragLeave = (e: DragEvent) => {
    // dragleave fires on every child transition — only clear when the
    // pointer actually left the row's box.
    const branch = this.shadowRoot?.querySelector(".branch.row");
    if (!branch) return;
    const r = branch.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) return;
    this.dropIndex = -1;
    this.markerStyle = null;
  };

  private onRowDrop = (e: DragEvent) => {
    if (!DeviceSlot.isSlotDrag(e)) return;
    e.preventDefault();
    const slotId = e.dataTransfer?.getData("text/x-slot-id");
    const index = this.dropIndex === -1 ? (this.config.children?.length ?? 0) : this.dropIndex;
    this.dropIndex = -1;
    this.markerStyle = null;
    if (!slotId) return;
    this.dispatchEvent(new CustomEvent("slot-move", {
      detail: { slotId, targetRowId: this.config.id, index },
      bubbles: true,
      composed: true,
    }));
  };

  /** Desk sizing comes from the REGISTRATION descriptor (controllers
   * carry their own descriptor copies, which don't know about it). */
  private isNaturalWidth(): boolean {
    const id = this.plugin?.descriptor.id;
    return id ? pluginRegistry.get(id)?.descriptor.naturalWidth === true : false;
  }

  private renderLeaf() {
    if (!this.plugin) return nothing;

    return html`
      <div
        class=${classMap({ leaf: true, natural: this.isNaturalWidth(), dragging: this.dragging, locating: this.locating, waiting: this.insertWaiting })}
        title=${this.insertWaiting ? "its strip is not routed — the insert waits for it" : nothing}
      >
        <div class=${classMap({ "slot-header": true, folded: this.collapsed })}>
          <button
            class="fold-btn"
            title=${this.collapsed ? "unfold" : "fold"}
            @click=${this.onFoldToggle}
          >${this.collapsed ? "▸" : "▾"}</button>
          ${this.isInsert
            ? html`<span class="slot-label pinned">${this.config.name}</span>
                ${this.insertVoice ? html`<span class="insert-voice">${this.insertVoice}</span>` : nothing}`
            : html`<span
                class="slot-label"
                draggable="true"
                title="drag to arrange"
                @dragstart=${this.onDragStart}
                @dragend=${this.onDragEnd}
              >${this.config.name}</span>`}
          <div class="slot-controls">
            ${this.renderPresetBrowser()}
            ${this.renderKbButton()}
            ${this.renderLearnButton()}
            ${this.renderSyncButton()}
            ${this.renderDeviceSelector()}
            ${this.renderChannelSelector()}
            ${this.renderRouteStepper()}
            ${this.renderEjectButton()}
          </div>
        </div>
        <div class=${classMap({ "slot-body": true, "learn-active": this.learning, hidden: this.collapsed })}>
          ${this.renderPluginElement()}
        </div>
      </div>
    `;
  }

  private renderPluginElement() {
    if (!this.plugin) return nothing;
    const reg = pluginRegistry.get(this.plugin.descriptor.id);
    if (!reg) return nothing;
    const tag = unsafeStatic(reg.elementTag);
    // kbArmed: arming gates ALL computer-keyboard input to a device — notes
    // (via KeyboardController targets) and any document-level shortcuts the
    // device claims (sequels' transport/pattern keys check this).
    return staticHtml`
      <${tag}
        .plugin=${this.plugin}
        .audioContext=${this.audioContext}
        .bus=${this.bus}
        .midiChannel=${this.midiChannel}
        .kbArmed=${this.kbActive}
        .transportSynced=${this.config.sync === true}
      ></${tag}>
    `;
  }

  private ejectTimer: ReturnType<typeof setTimeout> | null = null;

  @state()
  private ejecting = false;

  // Folded to the header strip: the device keeps running and stays wired
  // (hidden via CSS, never unmounted), so a collapsed synth still plays.
  @state()
  private collapsed = false;

  // --- Locate: the shell calls this when a mixer strip's nameplate is
  // clicked — the strip is the way back to a device the board hides. ---

  @state()
  private locating = false;

  private locateTimer: ReturnType<typeof setTimeout> | null = null;

  /** Scroll this device into view and pulse its frame. */
  locate(): void {
    this.scrollIntoView({ behavior: "smooth", block: "start" });
    this.locating = true;
    if (this.locateTimer !== null) clearTimeout(this.locateTimer);
    this.locateTimer = setTimeout(() => {
      this.locating = false;
      this.locateTimer = null;
    }, 1700);
  }

  private onFoldToggle = () => {
    // Folded gear keeps its footprint: pin a naturalWidth device's expanded
    // width while the body hides, so the lid closing never shrinks the panel.
    // The pin rides a CSS var the .leaf reads — pinning only the host left
    // the fit-content leaf free to shrink and float inside it. A slot
    // restored already-folded has no measurement yet; it stays natural until
    // its first unfold. Fixed-width devices keep --rack-slot-width on their
    // own.
    if (this.isNaturalWidth()) {
      if (this.collapsed) this.style.removeProperty("--folded-pin");
      else this.style.setProperty("--folded-pin", `${this.offsetWidth}px`);
    }
    this.collapsed = !this.collapsed;
    this.config.collapsed = this.collapsed;
    this.notifyConfigChanged();
  };

  // Hold-to-eject: ~600 ms press with a visual fill; releasing early cancels.
  private onEjectDown = () => {
    this.ejecting = true;
    this.ejectTimer = setTimeout(() => {
      this.ejectTimer = null;
      this.ejecting = false;
      this.dispatchEvent(new CustomEvent("slot-eject", {
        detail: { slotId: this.config.id },
        bubbles: true,
        composed: true,
      }));
    }, 600);
  };

  private onEjectCancel = () => {
    if (this.ejectTimer !== null) {
      clearTimeout(this.ejectTimer);
      this.ejectTimer = null;
    }
    this.ejecting = false;
  };

  private renderEjectButton() {
    if (!this.plugin) return nothing;
    return html`
      <button
        class=${classMap({ "eject-btn": true, holding: this.ejecting })}
        title="hold to eject"
        @pointerdown=${this.onEjectDown}
        @pointerup=${this.onEjectCancel}
        @pointerleave=${this.onEjectCancel}
      >EJECT</button>
    `;
  }

  private renderKbButton() {
    if (!this.plugin || !isMidiConsumer(this.plugin)) return nothing;

    return html`
      <button
        class=${classMap({ "kb-btn": true, active: this.kbActive })}
        @click=${this.onKbToggle}
      >KB</button>
    `;
  }

  // SYNC: this device follows the master transport (child clock mode).
  private onSyncToggle = () => {
    this.config.sync = this.config.sync !== true;
    this.requestUpdate();
    this.notifyConfigChanged();
    this.dispatchEvent(new CustomEvent("slot-sync-changed", {
      detail: { slotId: this.config.id, sync: this.config.sync },
      bubbles: true,
      composed: true,
    }));
  };

  private renderSyncButton() {
    if (!this.plugin || !isTransportChild(this.plugin)) return nothing;
    return html`
      <button
        class=${classMap({ "sync-btn": true, active: this.config.sync === true })}
        title="follow the master transport"
        @click=${this.onSyncToggle}
      >SYNC</button>
    `;
  }

  private renderLearnButton() {
    if (!this.plugin || !isLearnable(this.plugin)) return nothing;

    return html`
      <button
        class=${classMap({ "learn-btn": true, active: this.learning })}
        title="MIDI learn — click a control, then move a CC"
        @click=${this.toggleLearnMode}
      >LEARN</button>
    `;
  }

  private renderPresetBrowser() {
    if (!this.plugin || !hasPresets(this.plugin) || this.presets.length === 0) return nothing;

    const name = this.presetName;
    return html`
      <div class="control-group preset-browser">
        <button class="ch-btn" @click=${this.onPresetPrev}>-</button>
        <lcd-element .text=${name}></lcd-element>
        <button class="ch-btn" @click=${this.onPresetNext}>+</button>
      </div>
    `;
  }

  private renderDeviceSelector() {
    if (!this.plugin || !isMidiConsumer(this.plugin)) return nothing;

    return html`
      <div class="control-group">
        <label class="control-label">CTRL</label>
        <select class="device-select" @change=${this.onDeviceChange}>
          <option value="internal" ?selected=${this.inputDevice === "internal"}>INT.</option>
          <option value="all" ?selected=${this.inputDevice === "all"}>ALL</option>
          ${this.availableInputs.map(
            (name) => html`<option value=${name} ?selected=${this.inputDevice === name}>${name}</option>`
          )}
        </select>
      </div>
    `;
  }

  private renderChannelSelector() {
    if (!this.plugin) return nothing;

    return html`
      ${isMidiConsumer(this.plugin)
        ? html`
            <div class="control-group">
              <label class="control-label">IN</label>
              <div class="channel-control">
                <button class="ch-btn" @click=${() => this.onInChannelChange(-1)}>-</button>
                <lcd-element .text=${this.inChannelDisplay}></lcd-element>
                <button class="ch-btn" @click=${() => this.onInChannelChange(1)}>+</button>
              </div>
            </div>
          `
        : nothing}
      ${isMidiSourcePlugin(this.plugin)
        ? html`
            <div class="control-group">
              <label class="control-label">OUT</label>
              <div class="channel-control">
                <button class="ch-btn" @click=${() => this.onOutChannelChange(-1)}>-</button>
                <lcd-element .text=${this.outChannelDisplay}></lcd-element>
                <button class="ch-btn" @click=${() => this.onOutChannelChange(1)}>+</button>
              </div>
            </div>
            <div
              class=${classMap({ "control-group": true, "hw-missing": this.hwPortMissing })}
              title=${this.hwPortMissing
                ? "device not connected"
                : "hardware MIDI out — OFF or an output port"}
            >
              <label class="control-label">HW</label>
              <div class="channel-control hw-port">
                <button class="ch-btn" @click=${() => this.stepHwPort(-1)}>-</button>
                <lcd-element .text=${this.hwPort ?? "OFF"}></lcd-element>
                <button class="ch-btn" @click=${() => this.stepHwPort(1)}>+</button>
              </div>
            </div>
            <div
              class=${classMap({ "control-group": true, "hw-off": this.hwPort === null })}
              title=${this.hwPort === null ? "no hardware out routed" : "hardware channel"}
            >
              <label class="control-label">HW CH</label>
              <div class="channel-control">
                <button class="ch-btn" ?disabled=${this.hwPort === null} @click=${() => this.stepHwChannel(-1)}>-</button>
                <lcd-element .text=${`CH ${this.hwChannel + 1}`}></lcd-element>
                <button class="ch-btn" ?disabled=${this.hwPort === null} @click=${() => this.stepHwChannel(1)}>+</button>
              </div>
            </div>
          `
        : nothing}
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      width: 100%;
    }

    .branch {
      display: flex;
      flex-direction: column;
      gap: 24px;
      width: 100%;
      align-items: center;
    }

    /* A non-root branch is a ROW — the DESK: the packer lays children out
     * absolutely (masonry in the user's order), so the container is just a
     * positioned canvas whose height the packer sets. */
    :host(:not([root])) .branch {
      display: block;
      position: relative;
    }

    /* Slots are FIXED-width — never let a narrow viewport compress one
     * (a squeezed device crushes its panels into a vertical pile). The
     * rack viewport scrolls horizontally instead, like the board does. */
    :host(:not([root])) .branch device-slot {
      width: calc(var(--rack-slot-width, calc(650px + 3em)) * var(--density));
      flex: none;
    }

    /* A UNIT is one piece of gear on the desk: a device, with the inserts
     * its strips own racked under it. The inserts are ordinary gear — what
     * says "attached" is the tight gap (the desk's own gap is three times
     * wider) and the device they sit under. */
    .unit,
    .unit-inserts {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: calc(var(--insert-gap) * var(--density));
    }

    .unit {
      width: max-content;
    }

    /* One stack, one right edge: every insert takes the widest one's width. */
    .unit-inserts > device-slot {
      min-width: 100%;
    }

    :host([insert]) .leaf.natural {
      width: auto;
    }

    /* Packed children slide to their place when the desk re-settles
     * (mount, eject, fold); the first layout pass runs without animation
     * so nothing flies in from the origin. */
    .branch.row > .unit,
    .branch.row > .prepared-slot {
      position: absolute;
      top: 0;
      left: 0;
      transition: transform 0.25s ease;
    }

    .branch.row.no-anim > .unit,
    .branch.row.no-anim > .prepared-slot {
      transition: none;
    }

    /* The insertion marker is a shelf line in the target gap, placed by
     * the same geometry the packer computed. */
    .drop-marker {
      position: absolute;
      top: 0;
      left: 0;
      height: 4px;
      border-radius: 2px;
      background: var(--lcd-led-on-color);
      pointer-events: none;
    }

    .leaf.dragging {
      opacity: 0.45;
    }

    /* A prepared slot: an empty rack bay inviting a device — drop one from
     * the menu, or click to pop the device picker. Stretches to its line
     * height. */
    .prepared-slot {
      width: calc(var(--rack-slot-width, calc(650px + 3em)) * var(--density));
      min-height: 120px;
      align-self: stretch;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      background: transparent;
      border: 2px dashed var(--browser-rail-border);
      border-radius: 0.5rem;
      opacity: 0.45;
      cursor: pointer;
      transition: opacity 0.15s, border-color 0.15s, background 0.15s;
    }

    .prepared-slot.over,
    .prepared-slot:hover {
      opacity: 1;
      border-color: var(--lcd-led-on-color);
      background: color-mix(in srgb, var(--lcd-led-on-color) 6%, transparent);
    }

    .prepared-plus {
      font-size: 2.4em;
      line-height: 1;
      color: var(--lcd-led-on-color);
    }

    .leaf {
      display: flex;
      flex-direction: column;
      width: calc(var(--rack-slot-width, calc(650px + 3em)) * var(--density));
      margin: 0 auto;
      border-radius: 0.5rem;
    }

    .leaf.natural {
      width: fit-content;
      /* Folded footprint pin — set by onFoldToggle on the host. */
      min-width: var(--folded-pin, 0px);
    }

    .leaf.locating {
      animation: locate-pulse 0.8s ease-out 2;
    }

    @keyframes locate-pulse {
      0% {
        box-shadow: 0 0 0 0 color-mix(in srgb, var(--lcd-led-on-color) 90%, transparent);
      }
      70% {
        box-shadow: 0 0 0 6px color-mix(in srgb, var(--lcd-led-on-color) 35%, transparent);
      }
      100% {
        box-shadow: 0 0 0 0 transparent;
      }
    }

    /* The frame band: one control row tall (22px, the transport diet's
     * idiom) plus a whisker of padding — the chrome serves the gear. */
    .slot-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: var(--slot-header-pad, 4px 0.75em);
      background: var(--main-panel-color);
      border-radius: 0.5rem 0.5rem 0 0;
    }

    /* Arrangeable speaks grab; the press flips to grabbing (U9). The HTML5
     * drag itself shows the browser's move cursor — this covers the press. */
    .slot-label:active {
      cursor: grabbing;
    }

    .slot-label {
      cursor: grab;
      font-family: var(--main-panel-label-font-family, "Bungee Outline", cursive);
      font-size: 1em;
      font-weight: 700;
      color: var(--main-panel-label-color);
      letter-spacing: 0.08em;
      margin-right: auto;
    }

    /* An insert is arranged on its strip, not on the desk. */
    .slot-label.pinned {
      cursor: default;
    }

    .slot-label.pinned:has(+ .insert-voice) {
      margin-right: 0;
    }

    .insert-voice {
      margin-right: auto;
      font-size: 0.6em;
      font-weight: 600;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .leaf.waiting {
      opacity: 0.45;
    }

    .slot-controls {
      display: flex;
      align-items: center;
      /* 8px not 12px: with six control groups the gaps alone were 60px, which
         was most of what pushed the SEQUELS header onto a second row. */
      gap: 8px;
      /* Wraps instead of overflowing: SEQUELS carries IN + OUT + DEVICE + KB,
         and MONOLOG's header already exceeded the slot at narrow widths. */
      flex-wrap: wrap;
      justify-content: flex-end;
    }

    .control-group {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .control-label {
      font-size: 0.55em;
      font-weight: 600;
      color: var(--light-secondary);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .channel-control {
      display: flex;
      align-items: stretch;
      height: var(--slot-control-height, 22px);
      /* Widest content is "OMNI" / "CH 16" — ~30px at 9px monospace. */
      --lcd-screen-width: 40px;
      --lcd-font-size: 9px;
    }

    .ch-btn {
      font-size: 0.6em;
      font-weight: bold;
      width: 20px;
      background: var(--button-disposed-background-color);
      color: var(--button-disposed-label-color);
      border: var(--button-border);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .ch-btn:active {
      background: var(--button-active-background-color);
      color: var(--button-active-label-color);
    }

    .ch-btn:disabled {
      opacity: var(--slot-ghost-opacity, 0.35);
      cursor: default;
    }

    /* Port names need more glass than "CH 16". */
    .channel-control.hw-port {
      --lcd-screen-width: var(--slot-hw-lcd-width, 72px);
    }

    /* Mixer names size like port names. */
    .channel-control.route-out {
      --lcd-screen-width: var(--slot-hw-lcd-width, 72px);
    }

    /* Nothing to choose (no other mixer): the group ghosts in place. */
    .control-group.route-dead lcd-element,
    .control-group.route-dead .control-label {
      opacity: var(--slot-ghost-opacity, 0.35);
    }

    /* A routed port that vanished, or no route at all: the group ghosts in
     * place (conditional relevance — never removed). */
    .control-group.hw-missing lcd-element,
    .control-group.hw-off lcd-element,
    .control-group.hw-off .control-label {
      opacity: var(--slot-ghost-opacity, 0.35);
    }

    .device-select {
      font-size: 0.55em;
      padding: 2px 4px;
      height: var(--slot-control-height, 22px);
      background: var(--dark-secondary);
      color: var(--lighter);
      border: 1px solid var(--light-secondary);
      cursor: pointer;
      max-width: 120px;
    }

    .learn-btn,
    .sync-btn,
    .kb-btn {
      font-size: 0.55em;
      font-weight: 700;
      padding: 3px 8px;
      height: var(--slot-control-height, 22px);
      background: var(--button-disposed-background-color);
      color: var(--button-disposed-label-color);
      border: var(--button-border);
      cursor: pointer;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      transition: background 0.15s, color 0.15s;
    }

    .learn-btn.active,
    .sync-btn.active,
    .kb-btn.active {
      background: var(--button-active-background-color);
      color: var(--button-active-label-color);
    }

    .learn-btn.active {
      animation: learn-blink 0.8s ease-in-out infinite alternate;
    }

    .fold-btn {
      width: 20px;
      height: var(--slot-control-height, 22px);
      padding: 0;
      background: transparent;
      color: var(--main-panel-label-color);
      border: none;
      cursor: pointer;
      font-size: 0.7em;
      opacity: 0.7;
      transition: opacity 0.15s;
    }

    .fold-btn:hover {
      opacity: 1;
    }

    /* A folded slot is just its header strip: round all corners. */
    .slot-header.folded {
      border-radius: 0.5rem;
    }

    .slot-body.hidden {
      display: none;
    }

    .eject-btn {
      position: relative;
      overflow: hidden;
      font-size: 0.55em;
      font-weight: 700;
      padding: 3px 8px;
      height: var(--slot-control-height, 22px);
      background: var(--button-disposed-background-color);
      color: var(--button-disposed-label-color);
      border: var(--button-border);
      cursor: pointer;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      user-select: none;
      -webkit-user-select: none;
      touch-action: none;
    }

    /* Hold-to-eject fill: sweeps left to right over the hold duration. */
    .eject-btn::after {
      content: "";
      position: absolute;
      inset: 0;
      background: var(--eject-fill-color);
      transform: scaleX(0);
      transform-origin: left;
      opacity: 0.85;
      mix-blend-mode: multiply;
      pointer-events: none;
    }

    .eject-btn.holding::after {
      animation: eject-fill 600ms linear forwards;
    }

    @keyframes eject-fill {
      from { transform: scaleX(0); }
      to { transform: scaleX(1); }
    }

    @keyframes learn-blink {
      from { opacity: 1; }
      to { opacity: 0.5; }
    }

    .preset-browser {
      /* Longest factory name is "MS-20 RIPPER" — ~65px at 9px monospace. */
      --lcd-screen-width: 84px;
      --lcd-font-size: 9px;
    }

    .slot-body {
      width: 100%;
      border-radius: 0 0 0.5rem 0.5rem;
      overflow: hidden;
      transition: box-shadow 0.2s, outline 0.2s;
    }

    .slot-body.learn-active {
      outline: 2px solid var(--led-veil-strong);
      box-shadow: inset 0 0 20px var(--lcd-led-off-color);
    }
  `];
}
