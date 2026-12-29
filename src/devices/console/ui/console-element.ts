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
import { insertHostId } from "../../../core/slot";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { repeat } from "lit/directives/repeat.js";
import type { DeviceKind, Plugin } from "../../../core/types";
import { MixerCore, MAX_CHANNELS, getRoutingService } from "../../../mixer";
import { ConsoleController } from "../console-controller";
import "./channel-strip";
import "../../../components/device-picker";
import { DevicePicker, PickerAnchor } from "../../../components/device-picker";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";
import "../../../components/common/lcd/lcd-element";

/**
 * The console's rack panel (item 29, stage 3): the strips ARE the device.
 * What used to be the docked board's console group — hardware-desk strips,
 * contiguous, hairline-divided, closed by one prepared "+" bay — renders
 * right on the desk, gear that spans what it spans (naturalWidth). The
 * fixed MASTER/CLICK buses live on the shell's OUTPUT chrome now; a strip
 * nameplate still locates its feeder, and the EQ / SENDS density toggles
 * are per console (device chrome, travels with presets).
 */
/** The master's slot in the per-strip meter map (never a channel id). */
const MASTER_METER = "\u0000master";

/** What the console's own bay cannot take, and what a strip's "+" cannot. */
const NOT_STRIPPED: DeviceKind[] = ["sequencer", "module"];
const NOT_EFFECTS: DeviceKind[] = ["instrument", "sequencer", "module", "input", "mixer"];

@customElement("console-element")
export class ConsoleElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  /** Peak level per strip id (this core's channels only). */
  @state()
  private meterLevels = new Map<string, number>();

  @state()
  private ghostOver = false;

  @state()
  private pickerAnchor: PickerAnchor | null = null;

  /** The strip whose "+" opened the picker (null = the console's own bay). */
  @state()
  private pickerFor: { key: string; label: string } | null = null;

  /** A strip's SENDS "+" opened the picker: effects only, mounted as a
   * send loop for the whole console. */
  @state()
  private pickerSend = false;

  private rafId = 0;

  /** Meters spend frames only while the panel is actually on screen — a
   * folded slot (display:none), a scroll past the viewport or a hidden tab
   * stops the loop, the fold discipline the docked board had. Intersection,
   * not resize: a ResizeObserver never fires across a display:none round
   * trip that lands on the same size. */
  private visible = false;

  private intersectionObserver = new IntersectionObserver((entries) => {
    const visible = entries[entries.length - 1]?.isIntersecting === true;
    if (visible === this.visible) return;
    this.visible = visible;
    this.syncMetering();
  });

  private get controller(): ConsoleController {
    return this.plugin as ConsoleController;
  }

  private get core(): MixerCore {
    return this.controller.core;
  }

  private onCoreChanged = () => this.requestUpdate();

  private onVisibilityChange = () => this.syncMetering();

  connectedCallback() {
    super.connectedCallback();
    this.intersectionObserver.observe(this);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (!this.plugin) return;
    // Strips follow mount/unmount; the send-edge set re-ghosts knobs; and
    // directory writes (MOTION sweeps, learned CCs) ride the same handler as
    // "strip-values-changed" — Lit batches the control-rate stream into at
    // most one render per frame.
    this.core.addEventListener("channels-changed", this.onCoreChanged);
    this.core.addEventListener("send-edges-changed", this.onCoreChanged);
    this.core.addEventListener("strip-values-changed", this.onCoreChanged);
    this.controller.addEventListener("chrome-changed", this.onCoreChanged);
    // Insert chains live on the feed edges, mirrored on the routing service.
    getRoutingService().addEventListener("inserts-changed", this.onCoreChanged);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.visible = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (!this.plugin) return;
    this.core.removeEventListener("channels-changed", this.onCoreChanged);
    this.core.removeEventListener("send-edges-changed", this.onCoreChanged);
    this.core.removeEventListener("strip-values-changed", this.onCoreChanged);
    this.controller.removeEventListener("chrome-changed", this.onCoreChanged);
    getRoutingService().removeEventListener("inserts-changed", this.onCoreChanged);
  }

  private syncMetering() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.visible && !document.hidden && this.plugin) this.startMetering();
  }

  private startMetering(): void {
    const update = () => {
      // A folded slot hides the panel with display:none, which never
      // reaches the ResizeObserver — the loop sees the lost box here and
      // stops; unfolding re-creates the box, which DOES fire the observer.
      if (this.offsetWidth === 0) {
        this.visible = false;
        this.rafId = 0;
        return;
      }
      // When no level moved, skip the state write so a silent console does
      // not re-render its strips every frame.
      const next = new Map<string, number>();
      for (const ch of this.core.channels) {
        const [l, r] = this.core.getMeterLevel(ch.slotId);
        next.set(ch.slotId, Math.max(l, r));
      }
      next.set(MASTER_METER, this.controller.getMasterLevel());
      let changed = next.size !== this.meterLevels.size;
      if (!changed) {
        for (const [id, level] of next) {
          if (this.meterLevels.get(id) !== level) {
            changed = true;
            break;
          }
        }
      }
      if (changed) this.meterLevels = next;
      this.rafId = requestAnimationFrame(update);
    };
    this.rafId = requestAnimationFrame(update);
  }

  // Strip edits land in the core, then bubble a composed "change" so the
  // shell snapshots the session (strip settings persist on the feeders'
  // slot entries).
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  private onGainChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.core.setGain(id, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onPanChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.core.setPan(id, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onMuteChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.core.setMute(id, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onSoloChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.core.setSolo(id, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onEqChange(e: CustomEvent) {
    const { id, band, value } = e.detail;
    this.core.setEq(id, band, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onSendChange(e: CustomEvent) {
    const { id, busId, value } = e.detail;
    this.core.setSend(id, busId, value);
    this.notifyChanged();
    this.requestUpdate();
  }

  // --- The MASTER strip: the same events, landing on the console's own
  // master stage (saved with the device — "change" snapshots the session).

  private onMasterGain(e: CustomEvent) {
    this.controller.master.setGain(e.detail.value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onMasterMute(e: CustomEvent) {
    this.controller.master.setMute(e.detail.value);
    this.notifyChanged();
    this.requestUpdate();
  }

  private onMasterEq(e: CustomEvent) {
    this.controller.master.setEq(e.detail.band, e.detail.value);
    this.notifyChanged();
    this.requestUpdate();
  }

  /** The master's SENDS zone is all ghosts — a master never sends. Each
   * knob still says which reason holds: `allowed` is false where the
   * loop's return reaches this console (the edge would close a cycle). */
  private masterSends(consoleId: string) {
    const graph = getRoutingService();
    return graph.buses.map((bus) => ({
      busId: bus.effectSlotId,
      label: bus.label,
      accent: bus.accent,
      level: 0,
      self: false,
      allowed: graph.canRoute(consoleId, bus.effectSlotId),
    }));
  }

  /** One SEND knob per effect loop — the GLOBAL list (fork E): any strip on
   * any console grows a knob per loop. Ghosting is per edge: self, and any
   * cycle-capable edge the unified DAG refuses (canSend). */
  private stripSends(slotId: string, levels: Record<string, number>) {
    return getRoutingService().buses.map((bus) => ({
      busId: bus.effectSlotId,
      label: bus.label,
      accent: bus.accent,
      level: levels[bus.effectSlotId] ?? 0,
      self: bus.effectSlotId === slotId,
      allowed: this.core.canSend(slotId, bus.effectSlotId),
    }));
  }

  private setSections(eq: boolean, sends: boolean) {
    this.controller.setSections(eq, sends);
    this.notifyChanged();
  }

  // --- The prepared bay: ONE empty cell closes the console, exactly where
  // the next mounted device's strip will land. It mirrors the rack's single
  // prepared "+" bay: a drop target for a device dragged off the rail, and
  // a BUTTON — clicking pops the shared device-picker.

  private static isPluginDrag(e: DragEvent): boolean {
    return e.dataTransfer?.types.includes("text/x-plugin-id") ?? false;
  }

  private onGhostDragOver = (e: DragEvent) => {
    if (!ConsoleElement.isPluginDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (!this.ghostOver) this.ghostOver = true;
  };

  private onGhostDrop = (e: DragEvent) => {
    if (!ConsoleElement.isPluginDrag(e)) return;
    e.preventDefault();
    this.ghostOver = false;
    const pluginId = e.dataTransfer?.getData("text/x-plugin-id");
    if (!pluginId) return;
    this.mountPicked(pluginId);
  };

  private mountPicked(pluginId: string) {
    this.dispatchEvent(new CustomEvent("device-mount", {
      detail: { pluginId },
      bubbles: true,
      composed: true,
    }));
  }

  private onGhostClick(e: MouseEvent) {
    this.pickerFor = null;
    this.pickerSend = false;
    this.pickerAnchor = DevicePicker.anchorFor((e.currentTarget as HTMLElement).getBoundingClientRect());
  }

  /** A strip's "+": the same picker, narrowed to effects, and its pick
   * lands IN SERIES on that strip instead of on a strip of its own. */
  private onStripInsertPick = (e: CustomEvent<{ key: string; label: string; rect: DOMRect }>) => {
    e.stopPropagation();
    this.pickerSend = false;
    this.pickerFor = { key: e.detail.key, label: e.detail.label };
    this.pickerAnchor = DevicePicker.anchorFor(e.detail.rect);
  };

  /** The SENDS zone's "+": the picker narrowed to effects again, but the
   * pick mounts an ordinary SEND loop — exactly what the bay or the rail
   * would mount, reached from where its knobs will appear. */
  private onStripSendPick = (e: CustomEvent<{ rect: DOMRect }>) => {
    e.stopPropagation();
    this.pickerFor = null;
    this.pickerSend = true;
    this.pickerAnchor = DevicePicker.anchorFor(e.detail.rect);
  };

  private closePicker = () => {
    if (this.pickerAnchor !== null) this.pickerAnchor = null;
  };

  private onPickerPick = (e: CustomEvent<{ pluginId: string }>) => {
    e.stopPropagation();
    const strip = this.pickerFor;
    this.closePicker();
    if (!strip) {
      this.mountPicked(e.detail.pluginId);
      return;
    }
    this.dispatchEvent(new CustomEvent("strip-insert-add", {
      detail: { key: strip.key, pluginId: e.detail.pluginId },
      bubbles: true,
      composed: true,
    }));
  };

  private renderPreparedBay(used: number) {
    if (used >= MAX_CHANNELS) return null;
    return html`
      <button
        class=${classMap({ "ghost-strip": true, over: this.ghostOver })}
        title="add a device — click, or drop one from the rail"
        @click=${this.onGhostClick}
        @dragover=${this.onGhostDragOver}
        @dragleave=${() => { this.ghostOver = false; }}
        @drop=${this.onGhostDrop}
      >
        <span class="ghost-plus">+</span>
      </button>
    `;
  }

  render() {
    if (!this.plugin) return html``;
    const showEq = this.controller.showEq;
    const showSends = this.controller.showSends;
    const channels = this.core.channels;
    // The longest insert chain on this console: every strip reserves that
    // many rows, so EQs and faders stay on shared lines.
    const graph = getRoutingService();
    const masterKey = this.controller.masterKey;
    const master = this.controller.master.state;
    const masterInserts = masterKey ? graph.insertsOf(masterKey) : [];
    const insertRows = channels.reduce(
      (max, ch) => Math.max(max, graph.insertsOf(ch.slotId).length),
      masterInserts.length,
    );
    return html`
      <div class="console-panel">
        <div class="toolbar">
          <button
            class=${classMap({ "section-btn": true, active: showEq })}
            title=${showEq ? "hide the EQ section" : "show the EQ section"}
            @click=${() => this.setSections(!showEq, showSends)}
          >EQ</button>
          <button
            class=${classMap({ "section-btn": true, active: showSends })}
            title=${showSends ? "hide the send section" : "show the send section"}
            @click=${() => this.setSections(showEq, !showSends)}
          >SENDS</button>
          <div class="ch-load" title="strips in use">
            <label class="ctrl-label">CH</label>
            <lcd-element .text=${`${channels.length}/${MAX_CHANNELS}`}></lcd-element>
          </div>
        </div>
        <div class="desk">
          ${repeat(channels, (ch) => ch.slotId, (ch) => html`
            <channel-strip
              .channelId=${ch.slotId}
              .label=${ch.label}
              .accent=${ch.accent ?? ""}
              .gain=${ch.strip.gain}
              .pan=${ch.strip.pan}
              .mute=${ch.strip.mute}
              .solo=${ch.strip.solo}
              .eqLow=${ch.strip.eq.low}
              .eqMid=${ch.strip.eq.mid}
              .eqMidFreq=${ch.strip.eq.midFreq}
              .eqHigh=${ch.strip.eq.high}
              .inserts=${getRoutingService().insertsOf(ch.slotId)}
              .insertRows=${insertRows}
              .sends=${this.stripSends(ch.slotId, ch.strip.sends)}
              .isReturn=${getRoutingService().hasBus(ch.slotId)}
              .hideEq=${!showEq}
              .hideSends=${!showSends}
              .meterLevel=${this.meterLevels.get(ch.slotId) ?? 0}
              @gain-change=${this.onGainChange}
              @pan-change=${this.onPanChange}
              @mute-change=${this.onMuteChange}
              @solo-change=${this.onSoloChange}
              @eq-change=${this.onEqChange}
              @send-change=${this.onSendChange}
              @strip-insert-pick=${this.onStripInsertPick}
              @strip-send-pick=${this.onStripSendPick}
            ></channel-strip>
          `)}
          ${this.renderPreparedBay(channels.length)}
          ${masterKey
            ? html`<channel-strip
                master
                .channelId=${masterKey}
                .label=${"MASTER"}
                .accent=${this.controller.descriptor.accent ?? ""}
                .gain=${master.gain}
                .mute=${master.mute}
                .eqLow=${master.eq.low}
                .eqMid=${master.eq.mid}
                .eqMidFreq=${master.eq.midFreq}
                .eqHigh=${master.eq.high}
                .inserts=${masterInserts}
                .insertRows=${insertRows}
                .sends=${this.masterSends(insertHostId(masterKey))}
                .hideEq=${!showEq}
                .hideSends=${!showSends}
                .meterLevel=${this.meterLevels.get(MASTER_METER) ?? 0}
                @gain-change=${this.onMasterGain}
                @mute-change=${this.onMasterMute}
                @eq-change=${this.onMasterEq}
                @strip-insert-pick=${this.onStripInsertPick}
              ></channel-strip>`
            : nothing}
        </div>
        <device-picker
          heading=${this.pickerFor ? `INSERT ON ${this.pickerFor.label}` : this.pickerSend ? "ADD SEND · ALL STRIPS" : "ADD TO MIXER"}
          .anchor=${this.pickerAnchor}
          .omitKinds=${this.pickerFor || this.pickerSend ? NOT_EFFECTS : NOT_STRIPPED}
          @device-pick=${this.onPickerPick}
          @picker-close=${this.closePicker}
        ></device-picker>
      </div>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
    }

    .console-panel {
      display: flex;
      flex-direction: column;
      background: var(--main-panel-color);
      border-top: 2px solid var(--console-accent);
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 1em;
    }

    .section-btn {
      font-family: inherit;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      padding: 2px 8px;
      border: 1px solid var(--mixer-btn-bg);
      border-radius: 2px;
      background: transparent;
      color: var(--main-panel-label-color);
      cursor: pointer;
      opacity: 0.45;
    }

    .section-btn.active {
      opacity: 1;
      border-color: var(--lcd-led-on-color);
      color: var(--lcd-led-on-color);
    }

    .ch-load {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      margin-left: auto;
      --lcd-screen-width: 48px;
      --lcd-font-size: 9px;
    }

    .ctrl-label {
      font-size: 0.55em;
      font-weight: 600;
      color: var(--light-secondary);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    /* The desk: contiguous hardware strips behind hairline dividers — the
     * console spans what it spans (the slot is naturalWidth gear). */
    .desk {
      display: flex;
      background: var(--mixer-bg);
    }

    .desk > channel-strip {
      flex: 0 0 auto;
      width: calc(var(--mixer-strip-max-width, 96px) * var(--density));
    }

    /* A prepared channel: an empty desk cell inviting a device — same
     * affordance as the rack's prepared "+" slots, but also a real button:
     * clicking pops the device menu over the cell. */
    .ghost-strip {
      flex: 0 0 auto;
      width: calc(var(--mixer-strip-max-width, 96px) * var(--density));
      min-height: 160px;
      border: none;
      border-right: var(--mixer-strip-border);
      padding: 0;
      background: color-mix(in srgb, var(--mixer-strip-bg) 45%, var(--mixer-bg));
      display: flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      opacity: 0.45;
      cursor: pointer;
      transition: opacity 0.15s, background 0.15s;
    }

    .ghost-strip.over,
    .ghost-strip:hover {
      opacity: 1;
      background: color-mix(in srgb, var(--lcd-led-on-color) 8%, var(--mixer-bg));
    }

    .ghost-plus {
      font-size: 1.1em;
      line-height: 1;
      color: var(--lcd-led-on-color);
      opacity: 0.6;
    }

    .ghost-strip.over .ghost-plus,
    .ghost-strip:hover .ghost-plus {
      opacity: 1;
    }
  `];
}
