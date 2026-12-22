import { LitElement, html, css, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { repeat } from "lit/directives/repeat.js";
import { MixerCore, OutputStage, MASTER_ID, CLICK_ID, MAX_CHANNELS } from "../../mixer";
import "./channel-strip";
import "../device-picker";
import { DevicePicker, PickerAnchor } from "../device-picker";

@customElement("mixer-element")
export class MixerElement extends LitElement {
  @property({ attribute: false })
  engine?: MixerCore;

  /** The shell's permanent output stage — the MASTER/CLICK strips and the
   * GR LED read it; channel strips live on the core. */
  @property({ attribute: false })
  output?: OutputStage;

  /** Dock fold state — owned by the shell (persisted with the session). */
  @property({ type: Boolean })
  collapsed = false;

  /** Board density (persisted ui chrome): the EQ / SENDS strip sections can
   * leave the board entirely — the Ableton mixer-controls idiom, so the
   * board has a useful compact state between "open" and "folded". */
  @property({ type: Boolean })
  showEq = true;

  @property({ type: Boolean })
  showSends = true;

  /** Dragged board height in px (null = natural). Owned by the shell, which
   * clamps it so the rack always keeps a usable minimum. */
  @property({ attribute: false })
  bodyHeight: number | null = null;

  /** Board-focus mode (volatile, a gesture): the board takes the whole
   * middle of the workspace; the shell hides the rack row meanwhile. */
  @property({ type: Boolean })
  maximized = false;

  /** Peak level per strip id (slot ids + the MASTER/CLICK bus ids). */
  @state() private meterLevels = new Map<string, number>();

  private rafId = 0;

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (!this.collapsed) this.startMetering();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.engine?.removeEventListener("channels-changed", this.onChannelsChanged);
    this.engine?.removeEventListener("send-edges-changed", this.onChannelsChanged);
    this.engine?.removeEventListener("strip-values-changed", this.onChannelsChanged);
    cancelAnimationFrame(this.rafId);
  }

  private onVisibilityChange = () => {
    cancelAnimationFrame(this.rafId);
    if (!document.hidden && !this.collapsed) this.startMetering();
  };

  /** Strips follow mount/unmount — the engine says when the list moved.
   * The send-edge set rides the same handler: a freed or opened edge
   * re-ghosts the knobs (canSend is re-asked on every render). Directory
   * writes (MOTION sweeps, learned CCs) ride it too, as
   * "strip-values-changed": the panel knob follows the sweep — Lit batches
   * the control-rate stream into at most one render per frame. */
  private onChannelsChanged = () => {
    this.requestUpdate();
  };

  // Meters only draw while the dock is open — a folded mixer keeps playing
  // but spends no frames on analysers.
  protected updated(changed: PropertyValues): void {
    if (changed.has("engine")) {
      const previous = changed.get("engine") as MixerCore | undefined;
      previous?.removeEventListener("channels-changed", this.onChannelsChanged);
      previous?.removeEventListener("send-edges-changed", this.onChannelsChanged);
      previous?.removeEventListener("strip-values-changed", this.onChannelsChanged);
      this.engine?.addEventListener("channels-changed", this.onChannelsChanged);
      this.engine?.addEventListener("send-edges-changed", this.onChannelsChanged);
      this.engine?.addEventListener("strip-values-changed", this.onChannelsChanged);
    }
    if (changed.has("collapsed")) {
      cancelAnimationFrame(this.rafId);
      if (!this.collapsed && !document.hidden) this.startMetering();
    }
  }

  private onFoldToggle = () => {
    this.dispatchEvent(new CustomEvent("mixer-collapse-changed", {
      detail: { collapsed: !this.collapsed },
      bubbles: true,
      composed: true,
    }));
  };

  private sectionsChanged(eq: boolean, sends: boolean) {
    this.dispatchEvent(new CustomEvent("mixer-sections-changed", {
      detail: { eq, sends },
      bubbles: true,
      composed: true,
    }));
  }

  private onMaximizeToggle = () => {
    this.dispatchEvent(new CustomEvent("mixer-maximize-changed", {
      detail: { maximized: !this.maximized },
      bubbles: true,
      composed: true,
    }));
  };

  // --- Board resize: the handle rides the board's top edge; the shell owns
  // and clamps the height (rack minimum), we only report pointer deltas. ---

  private dragStartY = 0;
  private dragStartHeight = 0;

  private resize(height: number | null) {
    this.dispatchEvent(new CustomEvent("mixer-resize", {
      detail: { height },
      bubbles: true,
      composed: true,
    }));
  }

  private onHandleDown = (e: PointerEvent) => {
    const body = this.shadowRoot?.querySelector(".mixer-body");
    if (!body) return;
    this.dragStartY = e.clientY;
    this.dragStartHeight = body.getBoundingClientRect().height;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  private onHandleMove = (e: PointerEvent) => {
    if (!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) return;
    this.resize(this.dragStartHeight + (this.dragStartY - e.clientY));
  };

  private onHandleUp = (e: PointerEvent) => {
    const handle = e.currentTarget as HTMLElement;
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    this.dispatchEvent(new CustomEvent("mixer-resize-end", { bubbles: true, composed: true }));
  };

  private onHandleDblClick = () => {
    this.resize(null);
    this.dispatchEvent(new CustomEvent("mixer-resize-end", { bubbles: true, composed: true }));
  };

  private startMetering(): void {
    const update = () => {
      const engine = this.engine;
      const output = this.output;
      if (engine && output) {
        // Every strip has a mounted device behind it, so read them all; when
        // no level moved, skip the state write so a silent mixer does not
        // re-render its strips every frame.
        const next = new Map<string, number>();
        for (const ch of engine.channels) {
          const [l, r] = engine.getMeterLevel(ch.slotId);
          next.set(ch.slotId, Math.max(l, r));
        }
        const [ml, mr] = output.getMasterMeterLevel();
        next.set(MASTER_ID, Math.max(ml, mr));
        const [cl, cr] = output.getClickMeterLevel();
        next.set(CLICK_ID, Math.max(cl, cr));
        // The limiter's gain reduction (dB, negative) rides the same frame
        // loop — it drives the MASTER strip's GR LED.
        next.set("gr", output.getLimiterReduction());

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
      }
      this.rafId = requestAnimationFrame(update);
    };
    this.rafId = requestAnimationFrame(update);
  }

  // Strip edits land in the engine, then bubble a composed "change" so the
  // shell snapshots the session (mixer state persists with the slots).
  private notifyMixerChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  private onGainChange(e: CustomEvent) {
    const { id, value } = e.detail;
    if (id === MASTER_ID) {
      this.output?.setMasterGain(value);
    } else if (id === CLICK_ID) {
      this.output?.setClickGain(value);
    } else {
      this.engine?.setGain(id, value);
    }
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  private onPanChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.engine?.setPan(id, value);
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  private onMuteChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.engine?.setMute(id, value);
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  private onSoloChange(e: CustomEvent) {
    const { id, value } = e.detail;
    this.engine?.setSolo(id, value);
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  private onEqChange(e: CustomEvent) {
    const { id, band, value } = e.detail;
    this.engine?.setEq(id, band, value);
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  private onSendChange(e: CustomEvent) {
    const { id, busId, value } = e.detail;
    this.engine?.setSend(id, busId, value);
    this.notifyMixerChanged();
    this.requestUpdate();
  }

  /** One SEND knob per effect loop. Ghosting is per edge: self, and any
   * return→effect edge the engine's cycle check refuses (canSend). */
  private stripSends(slotId: string, levels: Record<string, number>) {
    return (this.engine?.sends ?? []).map((bus) => ({
      busId: bus.effectSlotId,
      label: bus.label,
      accent: bus.accent,
      level: levels[bus.effectSlotId] ?? 0,
      self: bus.effectSlotId === slotId,
      allowed: this.engine?.canSend(slotId, bus.effectSlotId) ?? false,
    }));
  }

  // --- The prepared bay: ONE empty cell closes the console, exactly where
  // the next mounted device's strip will land — the board spans what it
  // spans instead of padding the dock with empty capacity. It mirrors the
  // rack's single prepared "+" bay: a drop target for a device dragged off
  // the rail, and a BUTTON — clicking pops the shared device-picker.

  @state()
  private ghostOver = false;

  @state()
  private pickerAnchor: PickerAnchor | null = null;

  private static isPluginDrag(e: DragEvent): boolean {
    return e.dataTransfer?.types.includes("text/x-plugin-id") ?? false;
  }

  private onGhostDragOver = (e: DragEvent) => {
    if (!MixerElement.isPluginDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (!this.ghostOver) this.ghostOver = true;
  };

  private onGhostDrop = (e: DragEvent) => {
    if (!MixerElement.isPluginDrag(e)) return;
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
    this.pickerAnchor = DevicePicker.anchorFor((e.currentTarget as HTMLElement).getBoundingClientRect());
  }

  private closePicker = () => {
    if (this.pickerAnchor !== null) this.pickerAnchor = null;
  };

  private onPickerPick = (e: CustomEvent<{ pluginId: string }>) => {
    e.stopPropagation();
    this.closePicker();
    this.mountPicked(e.detail.pluginId);
  };

  private renderPreparedBay(used: number) {
    if (used >= MAX_CHANNELS) return nothing;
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
    const engine = this.engine;
    const output = this.output;
    if (!engine || !output) return html``;

    const sized = this.bodyHeight !== null && !this.maximized;
    return html`
      <div class=${classMap({ "mixer-panel": true, maximized: this.maximized })}>
        ${this.collapsed || this.maximized ? nothing : html`
        <div
          class="resize-handle"
          title="drag to resize the board — double-click for natural height"
          @pointerdown=${this.onHandleDown}
          @pointermove=${this.onHandleMove}
          @pointerup=${this.onHandleUp}
          @dblclick=${this.onHandleDblClick}
        ></div>`}
        <div class="mixer-header">
          <button
            class="fold-btn"
            title=${this.collapsed ? "unfold mixer" : "fold mixer"}
            @click=${this.onFoldToggle}
          >${this.collapsed ? "▸" : "▾"}</button>
          <span class="mixer-label">MIXER</span>
          <button
            class=${classMap({ "section-btn": true, active: this.showEq })}
            ?disabled=${this.collapsed}
            title=${this.showEq ? "hide the EQ section" : "show the EQ section"}
            @click=${() => this.sectionsChanged(!this.showEq, this.showSends)}
          >EQ</button>
          <button
            class=${classMap({ "section-btn": true, active: this.showSends })}
            ?disabled=${this.collapsed}
            title=${this.showSends ? "hide the send section" : "show the send section"}
            @click=${() => this.sectionsChanged(this.showEq, !this.showSends)}
          >SENDS</button>
          <button
            class=${classMap({ "max-btn": true, active: this.maximized })}
            ?disabled=${this.collapsed}
            title=${this.maximized ? "restore the board" : "maximize the board"}
            @click=${this.onMaximizeToggle}
          >⤢</button>
        </div>
        ${this.collapsed ? nothing : html`
        <div
          class=${classMap({ "mixer-body": true, sized })}
          style=${sized ? `height: ${this.bodyHeight}px` : nothing}
        >
          <div class="console">
          <div class="channels-scroll">
            ${repeat(engine.channels, (ch) => ch.slotId, (ch) => html`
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
                .sends=${this.stripSends(ch.slotId, ch.strip.sends)}
                .isReturn=${this.engine?.hasSendBus(ch.slotId) ?? false}
                .hideEq=${!this.showEq}
                .hideSends=${!this.showSends}
                .meterLevel=${this.meterLevels.get(ch.slotId) ?? 0}
                @gain-change=${this.onGainChange}
                @pan-change=${this.onPanChange}
                @mute-change=${this.onMuteChange}
                @solo-change=${this.onSoloChange}
                @eq-change=${this.onEqChange}
                @send-change=${this.onSendChange}
              ></channel-strip>
            `)}
            ${this.renderPreparedBay(engine.channels.length)}
          </div>
          <div class="master-section">
            <channel-strip
              .channelId=${CLICK_ID}
              .master=${true}
              .label=${"CLICK"}
              .sends=${this.stripSends(CLICK_ID, {})}
              .hideEq=${!this.showEq}
              .hideSends=${!this.showSends}
              .gain=${output.clickGain}
              .pan=${0}
              .mute=${false}
              .solo=${false}
              .meterLevel=${this.meterLevels.get(CLICK_ID) ?? 0}
              @gain-change=${this.onGainChange}
            ></channel-strip>
            <channel-strip
              .channelId=${MASTER_ID}
              .master=${true}
              .limiter=${true}
              .sends=${this.stripSends(MASTER_ID, {})}
              .hideEq=${!this.showEq}
              .hideSends=${!this.showSends}
              .gainReduction=${this.meterLevels.get("gr") ?? 0}
              .gain=${output.masterGain}
              .pan=${0}
              .mute=${false}
              .solo=${false}
              .meterLevel=${this.meterLevels.get(MASTER_ID) ?? 0}
              @gain-change=${this.onGainChange}
            ></channel-strip>
          </div>
          </div>
        </div>`}
        <device-picker
          heading="ADD TO MIXER"
          .anchor=${this.pickerAnchor}
          .omitKinds=${["sequencer", "module"] as const}
          @device-pick=${this.onPickerPick}
          @picker-close=${this.closePicker}
        ></device-picker>
      </div>
    `;
  }

  static styles = css`
    /* A block of the DAW core dock (the dock draws the shared border). */
    :host {
      display: block;
      width: 100%;
    }

    .mixer-panel {
      display: flex;
      flex-direction: column;
    }

    /* Board focus (maximized): the shell gives this element the whole
     * middle row — the body takes it, scrolling if the window is shorter
     * than a strip. */
    .mixer-panel.maximized {
      height: 100%;
    }

    .mixer-panel.maximized .mixer-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
    }

    /* The board's top edge is a resize handle (the IDE dock idiom). */
    .resize-handle {
      height: 5px;
      margin-bottom: -5px;
      position: relative;
      z-index: 1;
      cursor: ns-resize;
      touch-action: none;
    }

    .resize-handle:hover {
      background: color-mix(in srgb, var(--lcd-led-on-color) 55%, transparent);
    }

    /* A dragged height: the body scrolls rather than clip strip controls —
     * squeezed chrome must never make a control unreachable. */
    .mixer-body.sized {
      overflow-y: auto;
      max-height: var(--mixer-body-max-height, calc(100vh - 280px));
    }

    .mixer-body.sized .console,
    .mixer-body.sized .channels-scroll,
    .mixer-body.sized .master-section,
    .mixer-panel.maximized .console,
    .mixer-panel.maximized .channels-scroll,
    .mixer-panel.maximized .master-section {
      height: max-content;
      min-height: 100%;
    }

    /* Inside a sized/maximized board the strips stretch to the container
     * (the :host height:100% can't — a max-content parent resolves it to
     * auto), so a tall board reads as a tall desk, never a dead band. */
    .mixer-body.sized .channels-scroll > channel-strip,
    .mixer-body.sized .master-section > channel-strip,
    .mixer-panel.maximized .channels-scroll > channel-strip,
    .mixer-panel.maximized .master-section > channel-strip {
      height: auto;
      align-self: stretch;
    }

    .mixer-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 1.5em;
      background: var(--main-panel-color);
    }

    .fold-btn {
      width: 20px;
      height: 20px;
      padding: 0;
      background: transparent;
      color: var(--main-panel-label-color);
      border: none;
      cursor: pointer;
      opacity: 0.7;
    }

    .fold-btn:hover {
      opacity: 1;
    }

    .mixer-label {
      font-size: 1.1em;
      font-weight: 700;
      color: var(--main-panel-label-color);
      letter-spacing: 0.08em;
      margin-right: 1em;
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

    .section-btn:disabled,
    .max-btn:disabled {
      opacity: 0.25;
      cursor: default;
    }

    .max-btn {
      margin-left: auto;
      width: 22px;
      height: 20px;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--main-panel-label-color);
      cursor: pointer;
      opacity: 0.7;
    }

    .max-btn:hover {
      opacity: 1;
    }

    .max-btn.active {
      color: var(--lcd-led-on-color);
      opacity: 1;
    }

    .mixer-body {
      display: flex;
      /* The console sits centered in the dock, echoing the desk's
       * centered pack — a left-anchored object reads lopsided wide. */
      justify-content: center;
      overflow: hidden;
    }

    /* The console spans what it spans: one content-width object — channel
     * strips, the prepared bay, then CLICK/MASTER closing it — sitting in
     * the dock like gear on the desk, never padded to the window. */
    .console {
      display: flex;
      background: var(--mixer-bg);
      max-width: 100%;
    }

    /* Contiguous desk cells at a fixed width (the desk-cell cap); a
     * squeezed window scrolls the channels, never shrinks a control. */
    .channels-scroll > channel-strip {
      flex: 0 0 auto;
      width: calc(var(--mixer-strip-max-width, 96px) * var(--density));
    }

    .master-section > channel-strip {
      width: 64px;
    }

    /* A prepared channel: an empty desk cell inviting a device — same
     * affordance as the rack's prepared "+" slots, but also a real button:
     * clicking pops the device menu over the cell. */
    .ghost-strip {
      flex: 0 0 auto;
      width: calc(var(--mixer-strip-max-width, 96px) * var(--density));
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

    .channels-scroll {
      display: flex;
      overflow-x: auto;
      overflow-y: hidden;
      flex: 0 1 auto;
      scrollbar-width: thin;
      scrollbar-color: var(--mixer-fader-track) transparent;
    }

    .channels-scroll::-webkit-scrollbar {
      height: 4px;
    }

    .channels-scroll::-webkit-scrollbar-thumb {
      background: var(--mixer-fader-track);
      border-radius: 2px;
    }

    .master-section {
      display: flex;
      border-left: 2px solid var(--mixer-fader-track);
      flex-shrink: 0;
    }
  `;
}
