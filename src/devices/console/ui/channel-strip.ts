import { LitElement, html, css, nothing, TemplateResult, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { repeat } from "lit/directives/repeat.js";
import { faderMixerMeterSkin } from "../../../components/common/controls/skins/fader-mixer-meter-skin";
import {
  faderToGain,
  gainToFader,
  EqBand,
  EQ_GAIN_DB,
  EQ_MID_FREQ_DEFAULT,
  eqMidFreqToNorm,
  normToEqMidFreq,
  stripTargetId,
  sendControlId,
} from "../../../mixer";
import { ControlID } from "../../../control/types";
import { LearnController, getBindingManager } from "../../../control/binding-manager";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";
import type { InsertRef } from "../../../mixer";
import { MIX_CHANGED } from "../../../core/types";
import "../../../components/common/controls/fader-element";
import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";

const FADER_MAX = 127;
/** GR LED threshold: light once the limiter actually bites. */
const GR_LIT_DB = -0.5;

/** Unity gain's fader throw — the fader's double-click default (U7). */
const UNITY_THROW = gainToFader(1) * FADER_MAX;

/** Fader readout (U7): throw -> dB through the desk law, live while
 * touching — the same figure the strip's bottom readout settles on. */
function throwToDb(value: number): string {
  const gain = faderToGain(value / FADER_MAX);
  if (gain <= 0) return "-∞ dB";
  const db = 20 * Math.log10(gain);
  return `${db >= 0.05 ? "+" : ""}${db.toFixed(1)} dB`;
}

/** Typed entry on the fader: dB in, throw out ("-inf"/"-∞" is all the way
 * down; the law clamps the rest). */
function dbToThrow(text: string): number | null {
  const cleaned = text.replace(/db/i, "").trim();
  if (cleaned === "-∞" || /-inf/i.test(cleaned)) return 0;
  const db = Number.parseFloat(cleaned.replace(",", "."));
  if (Number.isNaN(db)) return null;
  return gainToFader(Math.pow(10, db / 20)) * FADER_MAX;
}

/** One SEND knob's worth of strip data (one per mounted effect loop). */
export interface StripSend {
  busId: string;
  label: string;
  /** The effect's accent — ties the knob to its return strip visually. */
  accent?: string;
  level: number;
  /** True on the loop's own return strip — that knob ghosts (feedback guard). */
  self: boolean;
  /** Engine's cycle check (canSend): false ghosts the knob — on a return
   * strip, an edge into this loop would close a feedback loop. */
  allowed: boolean;
}

// The FREQ knob sweeps the mid exponentially — equal throw per octave. The
// mapping is the mixer's (shared with the strip's automation address, so a
// learned CC lands exactly where the same knob position would).
const freqToKnob = eqMidFreqToNorm;
const knobToFreq = normToEqMidFreq;

/** Strip control → its ControlID (the strip's ParamDirectory addresses). */
const EQ_CONTROL_IDS: Record<EqBand, ControlID> = {
  high: ControlID.MIX_EQ_HI,
  mid: ControlID.MIX_EQ_MID,
  midFreq: ControlID.MIX_EQ_FREQ,
  low: ControlID.MIX_EQ_LO,
};

/** Why a master's pan, solo, sends and learn button are ghosted. */
const MASTER_TITLE = "not available on the master";

@customElement("channel-strip")
export class ChannelStrip extends LitElement {
  /** Channel identity — a slot id, or the reserved MASTER/CLICK bus ids. */
  @property({ type: String }) channelId = "";
  @property({ type: String }) label = "";
  /** Device accent (CSS color or var()) — tints the nameplate underline. */
  @property({ type: String }) accent = "";
  @property({ type: Number }) gain = 0.8;
  @property({ type: Number }) pan = 0;
  @property({ type: Boolean }) mute = false;
  @property({ type: Boolean }) solo = false;
  @property({ type: Number }) meterLevel = 0;
  @property({ type: Boolean }) master = false;
  /** MASTER only: show the limiter's gain-reduction LED. */
  @property({ type: Boolean }) limiter = false;
  /** Limiter gain reduction in dB (negative while limiting). */
  @property({ type: Number }) gainReduction = 0;
  /** 3-band EQ (dB gains + mid center Hz) — ghosted on the fixed buses. */
  @property({ type: Number }) eqLow = 0;
  @property({ type: Number }) eqMid = 0;
  @property({ type: Number }) eqMidFreq = EQ_MID_FREQ_DEFAULT;
  @property({ type: Number }) eqHigh = 0;
  /** Effect-loop sends, one knob each (fresh array per board render). */
  @property({ attribute: false }) sends: StripSend[] = [];
  /** The effects this strip OWNS, in signal order (item 30) — in series
   * on its feeder, ahead of everything else the strip does. */
  @property({ attribute: false }) inserts: readonly InsertRef[] = [];
  /** Slot rows the section reserves: the console's longest chain, so
   * every strip's EQ and fader stay on shared lines. */
  @property({ type: Number }) insertRows = 0;

  /** Where a dragged slot would land in this strip's chain (-1 = nowhere). */
  @state() private insertDropAt = -1;

  /** The slot in flight — `dragover` cannot read drag data, only types,
   * and a slot may only land on the strip it came from. */
  private static draggedInsert: { slotId: string; channelId: string } | null = null;
  /** True when this strip is an effect loop's return. */
  @property({ type: Boolean }) isReturn = false;
  /** Board density (the header's EQ/SENDS toggles): hidden sections leave
   * the layout entirely — chrome density, not conditional relevance. */
  @property({ type: Boolean }) hideEq = false;
  @property({ type: Boolean }) hideSends = false;

  // Learn state: the controller re-renders this strip when learn mode
  // moves, so the L button and the wrappers' highlights stay current.
  private learn = new LearnController(this);

  /** The strip's ParamDirectory address id — learn scope and MOTION target. */
  private get stripSlotId(): string {
    return stripTargetId(this.channelId);
  }

  private get learning(): boolean {
    return getBindingManager().isLearningSlot(this.stripSlotId);
  }

  private toggleLearn() {
    const bm = getBindingManager();
    if (bm.isLearningSlot(this.stripSlotId)) bm.exitLearnMode();
    else bm.enterLearnMode(this.stripSlotId);
  }

  /** MIDI-learn scope on a strip control. The master's controls are not
   * strip addresses (its L ghosts, so its scope is never armed) but they
   * take the same wrapper: it is part of the row geometry, and a master
   * must sit on the channels' lines. */
  private learnWrap(controlId: number | null, inner: TemplateResult): TemplateResult {
    if (controlId === null) return inner;
    return html`<control-learn-wrapper
      .controlID=${controlId as ControlID}
      .slotId=${this.stripSlotId}
    >${inner}</control-learn-wrapper>`;
  }

  /** The nameplate is the way BACK to the device: clicking it asks the
   * shell to scroll the strip's slot into view (buses have no slot). */
  private onLabelClick() {
    if (this.master) return;
    this.dispatchEvent(new CustomEvent("strip-locate", {
      detail: { slotId: this.channelId },
      bubbles: true,
      composed: true,
    }));
  }

  // --- Insert slots: the strip owns its effects. "+" adds one (the console
  // pops the picker), a slot drags to its place in the chain, × removes it,
  // and its name is the way to its panel — the nameplate idiom. ---

  private emit(type: string, detail: Record<string, unknown>) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  /** The SENDS zone's "+": a new send effect for the whole console — the
   * same plus as the insert one, wider reach (its knob lands on EVERY
   * strip), which the picker's heading and the title spell out. */
  private onSendAdd(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.emit("strip-send-pick", { rect });
  }

  private onInsertAdd(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.emit("strip-insert-pick", { key: this.channelId, label: this.label, rect });
  }

  private moveInsert(slotId: string, index: number) {
    const from = this.inserts.findIndex((r) => r.slotId === slotId);
    const to = Math.max(0, Math.min(index, this.inserts.length - 1));
    if (from === -1 || from === to) return;
    this.emit("strip-insert-move", { slotId, index: to });
  }

  /** The GRIP is the only drag handle (the slot itself is not draggable):
   * a knob turns on a vertical drag and a slot moves on one, so the two
   * never share a press — left edge moves, centre turns, right edge
   * removes. The whole slot rides along as the drag image. */
  private onInsertDragStart(e: DragEvent, slotId: string) {
    e.dataTransfer?.setData("text/x-insert-id", slotId);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    const slot = (e.currentTarget as HTMLElement).parentElement;
    if (slot && e.dataTransfer) {
      const r = slot.getBoundingClientRect();
      e.dataTransfer.setDragImage(slot, e.clientX - r.left, e.clientY - r.top);
    }
    ChannelStrip.draggedInsert = { slotId, channelId: this.channelId };
  }

  private onInsertDragEnd = () => {
    ChannelStrip.draggedInsert = null;
    this.insertDropAt = -1;
  };

  /** Upper half of a slot = before it, lower half = after. */
  private onInsertDragOver(e: DragEvent, row: number) {
    if (ChannelStrip.draggedInsert?.channelId !== this.channelId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = e.clientY < r.top + r.height / 2 ? row : row + 1;
    if (at !== this.insertDropAt) this.insertDropAt = at;
  }

  private onInsertDrop(e: DragEvent) {
    const dragged = ChannelStrip.draggedInsert;
    const at = this.insertDropAt;
    this.onInsertDragEnd();
    if (!dragged || dragged.channelId !== this.channelId || at === -1) return;
    e.preventDefault();
    // `at` counts the dragged slot's own row; the chain index does not.
    const from = this.inserts.findIndex((r) => r.slotId === dragged.slotId);
    this.moveInsert(dragged.slotId, from !== -1 && from < at ? at - 1 : at);
  }

  /** Focus-scoped arrows move the slot (the U7 grammar: armed-KB
   * shortcuts never see them). */
  private onInsertKey(e: KeyboardEvent, row: number, slotId: string) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation();
    this.moveInsert(slotId, e.key === "ArrowUp" ? row - 1 : row + 1);
  }

  // Each slot carries its effect's MIX — the one control an insert needs at
  // the desk, as a send has its level. The effect owns the value (panel
  // BLEND zone, MIDI-learn and automation write it too), so the strip
  // follows the effect's MIX_CHANGED rather than holding a copy.

  private mixSources: EventTarget[] = [];
  private onInsertMixChanged = () => this.requestUpdate();

  connectedCallback(): void {
    super.connectedCallback();
    this.syncMixSources(true);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.syncMixSources(false);
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("inserts")) this.syncMixSources(this.isConnected);
  }

  private syncMixSources(connect: boolean) {
    for (const src of this.mixSources) src.removeEventListener(MIX_CHANGED, this.onInsertMixChanged);
    this.mixSources = connect ? this.inserts.flatMap((r) => (r.effect ? [r.effect] : [])) : [];
    for (const src of this.mixSources) src.addEventListener(MIX_CHANGED, this.onInsertMixChanged);
  }

  private renderInsertMix(ref: InsertRef) {
    const effect = ref.effect;
    if (!effect) return nothing;
    return html`<knob-element
      style=${ref.accent ? `--control-cursor-color: ${ref.accent}` : ""}
      .readoutLabel=${`${ref.label} MIX`}
      .range=${{ min: 0, max: 127 }}
      .step=${1}
      .value=${effect.getMix()}
      .defaultValue=${effect.defaultMix}
      .format=${(v: number) => `${Math.round((v / 127) * 100)}%`}
      .parse=${(text: string) => {
        const pct = Number.parseFloat(text.replace("%", "").replace(",", "."));
        return Number.isNaN(pct) ? null : Math.round((Math.max(0, Math.min(100, pct)) / 100) * 127);
      }}
      title=${`${ref.label} dry/wet`}
      @change=${(e: CustomEvent) => effect.setMix(e.detail.value)}
    ></knob-element>`;
  }

  private renderInserts() {
    const fillers = Math.max(0, this.insertRows - this.inserts.length);
    return html`<div class="insert-zone" @dragleave=${(e: DragEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) return;
      this.insertDropAt = -1;
    }} @drop=${this.onInsertDrop}>
      <div class="zone-caption">INSERTS</div>
      ${repeat(this.inserts, (ref) => ref.slotId, (ref, row) => html`
        <div
          class=${classMap({
            "insert-slot": true,
            "drop-before": this.insertDropAt === row,
            "drop-after": this.insertDropAt === row + 1 && row === this.inserts.length - 1,
          })}
          @dragover=${(e: DragEvent) => this.onInsertDragOver(e, row)}
        >
          <div
            class="insert-grip"
            draggable="true"
            title=${`drag to move ${ref.label} in the chain`}
            @dragstart=${(e: DragEvent) => this.onInsertDragStart(e, ref.slotId)}
            @dragend=${this.onInsertDragEnd}
          ></div>
          ${this.renderInsertMix(ref)}
          <button
            class="insert-name"
            title=${`${ref.label} — click to show its panel, ↑/↓ to move it`}
            @click=${() => this.emit("strip-locate", { slotId: ref.slotId })}
            @keydown=${(e: KeyboardEvent) => this.onInsertKey(e, row, ref.slotId)}
          >${ref.label}</button>
          <button
            class="insert-remove"
            title=${`remove ${ref.label}`}
            @click=${() => this.emit("strip-insert-remove", { slotId: ref.slotId })}
          >×</button>
        </div>
      `)}
      <button class="zone-add insert-add" title="add an effect in series on this strip" @click=${this.onInsertAdd}>+</button>
      ${Array.from({ length: fillers }, () => html`<div class="insert-filler"></div>`)}
    </div>`;
  }

  private onFaderChange(e: CustomEvent) {
    // Fader THROW -> amplitude through the desk law (+6 dB up top).
    const value = faderToGain(e.detail.value / FADER_MAX);
    this.dispatchEvent(new CustomEvent("gain-change", { detail: { id: this.channelId, value } }));
  }

  private onPanInput(e: InputEvent) {
    const value = parseFloat((e.target as HTMLInputElement).value);
    this.dispatchEvent(new CustomEvent("pan-change", { detail: { id: this.channelId, value } }));
  }

  /** Double-click = default, the U7 grammar: pan recenters. */
  private onPanReset() {
    if (this.master) return;
    this.dispatchEvent(new CustomEvent("pan-change", { detail: { id: this.channelId, value: 0 } }));
  }

  private onMuteClick() {
    this.dispatchEvent(new CustomEvent("mute-change", { detail: { id: this.channelId, value: !this.mute } }));
  }

  private onSoloClick() {
    this.dispatchEvent(new CustomEvent("solo-change", { detail: { id: this.channelId, value: !this.solo } }));
  }

  private onEqChange(band: EqBand, value: number) {
    this.dispatchEvent(new CustomEvent("eq-change", { detail: { id: this.channelId, band, value } }));
  }

  private onSendChange(busId: string, value: number) {
    this.dispatchEvent(new CustomEvent("send-change", { detail: { id: this.channelId, busId, value } }));
  }

  private renderSendKnob(send: StripSend) {
    // Returns DO send now (item 8, cycle-aware): only the edges that would
    // close a feedback loop ghost — conditional relevance, never removed.
    const ghosted = this.master || send.self || !send.allowed;
    const title = this.master
      ? (send.allowed ? MASTER_TITLE : "would close a feedback loop")
      : send.self
        ? "a return never sends to its own loop (feedback guard)"
        : !send.allowed
          ? "would close a feedback loop"
          : `send to ${send.label} — ${Math.round(send.level * 100)}%`;
    // Self-sends are permanently dead (never an address); DAG-refused edges
    // keep their wrapper — the binding is legal and its writes are inert.
    return this.learnWrap(
      send.self ? null : sendControlId(send.busId),
      html`
      <knob-element
        style=${send.accent ? `--control-cursor-color: ${send.accent}` : ""}
        .label=${send.label}
        .range=${{ min: 0, max: 1 }}
        .step=${0.02}
        .value=${ghosted ? 0 : send.level}
        .defaultValue=${0}
        .format=${(v: number) => `${Math.round(v * 100)}%`}
        .parse=${(text: string) => {
          const pct = Number.parseFloat(text.replace("%", "").replace(",", "."));
          return Number.isNaN(pct) ? null : pct / 100;
        }}
        ?disabled=${ghosted}
        title=${title}
        @change=${(e: CustomEvent) => this.onSendChange(send.busId, e.detail.value)}
      ></knob-element>
    `
    );
  }

  private renderEqKnob(label: string, band: EqBand, value: number) {
    // The FREQ knob carries a normalized 0..1 value (log sweep); gain knobs
    // carry dB directly. Alt-drag is the fine adjust, as everywhere.
    const isFreq = band === "midFreq";
    return this.learnWrap(
      EQ_CONTROL_IDS[band],
      html`
      <knob-element
        .label=${label}
        .range=${isFreq ? { min: 0, max: 1 } : { min: -EQ_GAIN_DB, max: EQ_GAIN_DB }}
        .step=${isFreq ? 0.02 : 0.5}
        .value=${isFreq ? freqToKnob(value) : value}
        .defaultValue=${isFreq ? freqToKnob(EQ_MID_FREQ_DEFAULT) : 0}
        .format=${isFreq
          ? (v: number) => `${Math.round(knobToFreq(v))} Hz`
          : (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`}
        .parse=${isFreq
          ? (text: string) => {
              const hz = Number.parseFloat(text.replace(/hz/i, "").replace(",", "."));
              return Number.isNaN(hz) ? null : freqToKnob(hz);
            }
          : (text: string) => {
              const db = Number.parseFloat(text.replace(/db/i, "").replace(",", "."));
              return Number.isNaN(db) ? null : db;
            }}
        title=${isFreq ? `${Math.round(value)} Hz` : `${value.toFixed(1)} dB`}
        @change=${(e: CustomEvent) =>
          this.onEqChange(band, isFreq ? knobToFreq(e.detail.value) : e.detail.value)}
      ></knob-element>
    `
    );
  }

  private get dbDisplay(): string {
    if (this.gain <= 0) return "-∞";
    const db = 20 * Math.log10(this.gain);
    return db >= 0.05 ? `+${db.toFixed(1)}` : db.toFixed(1);
  }

  render() {
    const muteClasses = { "ctrl-btn": true, mute: true, active: this.mute };
    const soloClasses = { "ctrl-btn": true, solo: true, active: this.solo };
    // Not rounded: the fader's own readout (U7 bubble) renders this throw,
    // and rounding unity's throw would read "-0.1 dB" against the strip's
    // "0.0 dB" bottom line.
    const faderValue = gainToFader(this.gain) * FADER_MAX;
    // The console's LOCAL MASTER is this same strip: INSERTS, EQ, fader
    // with its meter and mute are live. What a master cannot have — pan,
    // solo, sends, a MIDI-learn address — stays in place and GHOSTS
    // (conditional relevance), so every row lines up with the channels.
    const busTitle = this.master ? MASTER_TITLE : "";

    return html`
      <div class="strip">
        <div
          class=${classMap({ label: true, locatable: !this.master })}
          style=${this.accent ? `border-bottom-color: ${this.accent}` : ""}
          title=${this.master ? nothing : "show device in rack"}
          @click=${this.onLabelClick}
        >${this.isReturn ? "⏎ " : ""}${this.master ? (this.label || "MASTER") : this.label}</div>
        ${this.renderInserts()}
        ${this.hideEq
          ? nothing
          : html`<div class="eq-zone">
              ${this.renderEqKnob("HI", "high", this.eqHigh)}
              ${this.renderEqKnob("MID", "mid", this.eqMid)}
              ${this.renderEqKnob("FREQ", "midFreq", this.eqMidFreq)}
              ${this.renderEqKnob("LO", "low", this.eqLow)}
            </div>`}
        ${this.hideSends
          ? nothing
          : html`<div class="send-zone">
              <div class="zone-caption">SENDS</div>
              ${this.sends.map((s) => this.renderSendKnob(s))}
              <button
                class="zone-add send-add"
                ?disabled=${this.master}
                title=${this.master ? MASTER_TITLE : "add a send effect — every strip gets its knob"}
                @click=${this.onSendAdd}
              >+</button>
            </div>`}
        ${this.learnWrap(ControlID.MIX_LEVEL, html`
        <fader-element
          style="--meter-level: ${this.meterLevel}"
          .value=${faderValue}
          .defaultValue=${UNITY_THROW}
          .format=${throwToDb}
          .parse=${dbToThrow}
          .skin=${faderMixerMeterSkin}
          @change=${this.onFaderChange}
        ></fader-element>`)}
        <div class="pan-row">
          ${this.learnWrap(ControlID.MIX_PAN, html`
          <input type="range" class="pan-slider"
            min="-1" max="1" step="0.01"
            .value=${String(this.pan)}
            ?disabled=${this.master}
            title=${busTitle}
            @input=${this.onPanInput}
            @dblclick=${this.onPanReset}
          />`)}
        </div>
        <div class="btn-row">
          <button class=${classMap(muteClasses)} @click=${this.onMuteClick}>M</button>
          <button class=${classMap(soloClasses)} ?disabled=${this.master} title=${busTitle} @click=${this.onSoloClick}>S</button>
          <button
            class=${classMap({ "ctrl-btn": true, learn: true, active: this.learning })}
            ?disabled=${this.master}
            title=${this.master ? busTitle : "MIDI learn — click a strip control, then move a CC"}
            @click=${this.toggleLearn}
          >L</button>
          ${this.limiter
            ? html`<span
                class=${classMap({ "gr-led": true, lit: this.gainReduction < GR_LIT_DB })}
                title="limiter gain reduction"
              ></span>`
            : nothing}
        </div>
        <div class="db-readout">${this.dbDisplay} dB</div>
      </div>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      user-select: none;
      height: 100%;
    }

    /* Hardware-desk strips: contiguous cells divided by hairlines — the
     * strip fills whatever width its console cell gives it. */
    .strip {
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 100%;
      height: 100%;
      background: var(--mixer-strip-bg);
      border-right: var(--mixer-strip-border);
      padding: 4px 2px;
      gap: 4px;
      box-sizing: border-box;
    }


    .label {
      font-family: "Space Mono", monospace;
      font-size: 8px;
      color: var(--mixer-label-color);
      text-transform: uppercase;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      width: 100%;
      line-height: 1.2;
      min-height: 12px;
      border-bottom: 2px solid transparent;
      box-sizing: border-box;
    }

    .label.locatable {
      cursor: pointer;
    }

    .label.locatable:hover {
      color: var(--lighter);
      background: color-mix(in srgb, var(--mixer-label-color) 12%, transparent);
    }

    /* EQ zone: the strip's insert section, tinted by function (camaïeu) —
     * a vertical knob column, as on a hardware desk. */
    .eq-zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      width: 100%;
      padding: 4px 0 2px;
      background: var(--mixer-eq-zone-bg);
      border-radius: 2px;
      --knob-size: 22px;
      --control-label-font-size: 7px;
      --control-label-color: var(--mixer-label-color);
      --control-cursor-color: var(--mixer-fader-thumb);
    }

    /* Send zone: one knob per effect loop, its own functional tint. */
    .send-zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      width: 100%;
      padding: 4px 0 2px;
      background: var(--mixer-send-zone-bg);
      border-radius: 2px;
      --knob-size: 22px;
      --control-label-font-size: 7px;
      --control-label-color: var(--mixer-label-color);
      --control-cursor-color: var(--mixer-fader-thumb);
    }

    .send-zone .label,
    .send-zone knob-element {
      max-width: 100%;
    }

    /* Insert zone: the effects this strip owns, in series on its feeder —
     * top of the strip because they come first in the signal. It speaks
     * the SEND zone's grammar exactly — a tinted zone, a knob in the
     * effect's accent, its name underneath — one per effect, then a faint
     * "+"; the console reserves its longest chain on every strip so the
     * sections below stay on shared lines. */
    .insert-zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      width: 100%;
      padding: 4px 0 2px;
      background: var(--mixer-insert-zone-bg);
      border-radius: 2px;
      box-sizing: border-box;
      --knob-size: 22px;
      --knob-label-gap: 0px;
      --control-cursor-color: var(--mixer-fader-thumb);
      --insert-slot-height: calc(var(--knob-size, 22px) * var(--density) + var(--strip-insert-label-height, 11px));
    }

    .insert-slot,
    .insert-add,
    .insert-filler {
      height: var(--insert-slot-height, 33px);
      width: 100%;
      flex: none;
      box-sizing: border-box;
    }

    /* A slot: the effect's MIX knob over its name, flanked by two edge
     * columns that show with the hand — the GRIP on the left (the only
     * drag handle) and × on the right. Three zones, three gestures. */
    .insert-slot {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
    }

    .insert-slot.drop-before {
      box-shadow: 0 -2px 0 var(--lcd-led-on-color);
    }

    .insert-slot.drop-after {
      box-shadow: 0 2px 0 var(--lcd-led-on-color);
    }

    .insert-slot knob-element {
      flex: none;
    }

    .insert-name,
    .insert-remove,
    .zone-add {
      font-family: inherit;
      color: var(--mixer-label-color);
      background: transparent;
      border: 0;
      margin: 0;
      padding: 0;
      cursor: pointer;
    }

    /* The knob's label, typeset as a send knob's is. */
    .insert-name {
      flex: none;
      max-width: 100%;
      margin-top: 2px;
      font-size: 7px;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* The edge columns: a slot's height tall, level with the knob, well
     * clear of it. They show only when the hand (or keyboard focus) is on
     * the slot — never rows of grips and crosses down the board. */
    .insert-grip,
    .insert-remove {
      position: absolute;
      top: 0;
      bottom: 0;
      width: calc(var(--strip-insert-edge-width, 18px) * var(--density));
      box-sizing: border-box;
      padding: 0 0 var(--strip-insert-label-height, 11px);
      transition: opacity 0.15s;
    }

    /* × is HIDDEN off-hover (never hit by a stray press: it removes); the
     * grip is only transparent — it must stay hit-testable, because the
     * browser re-tests the press point when a drag begins, by which time a
     * fast hand has already left the slot (and touch has no hover at all).
     * An unseen grip can only move a slot, never lose one. */
    .insert-remove {
      visibility: hidden;
      opacity: 0.55;
    }

    .insert-grip {
      opacity: 0;
    }

    .insert-slot:hover .insert-grip {
      opacity: 0.55;
    }

    .insert-slot .insert-grip:hover,
    .insert-remove:hover,
    .insert-remove:focus-visible {
      opacity: 1;
    }

    /* The grip: two columns of dots, drawn in the label colour. */
    .insert-grip {
      left: 0;
      cursor: grab;
      color: var(--mixer-label-color);
      background-image: radial-gradient(circle, currentColor 1px, transparent 1.3px);
      background-size: 4px 4px;
      background-repeat: space;
      background-origin: content-box;
      background-clip: content-box;
      border-style: solid;
      border-color: transparent;
      border-width:
        calc((var(--insert-slot-height, 33px) - var(--strip-insert-label-height, 11px) - 12px) / 2)
        calc((var(--strip-insert-edge-width, 18px) * var(--density) - 8px) / 2);
      padding: 0;
      margin-bottom: var(--strip-insert-label-height, 11px);
    }

    .insert-grip:active {
      cursor: grabbing;
    }

    .insert-remove {
      right: 0;
      display: grid;
      place-items: center;
      font-size: 11px;
      line-height: 1;
      cursor: pointer;
    }

    .insert-slot:hover .insert-remove,
    .insert-slot:has(:focus-visible) .insert-remove {
      visibility: visible;
    }

    /* "+": the console bay's faint plus, no outline — one look for the
     * INSERTS zone (a slot's height, so reserved rows stay aligned) and the
     * SENDS zone (a knob's). */
    .zone-add {
      font-size: 14px;
      line-height: 1;
      color: var(--lcd-led-on-color);
      opacity: 0.6;
      transition: opacity 0.15s;
    }

    .zone-add:hover,
    .zone-add:focus-visible {
      opacity: 1;
    }

    .zone-add:disabled {
      opacity: 0.2;
      cursor: default;
    }

    .send-add {
      flex: none;
      width: 100%;
      height: calc(var(--knob-size, 22px) * var(--density));
    }

    /* A zone's caption is typeset as the knob labels under it (size,
     * weight, colour) with a breath of room above and below. */
    .zone-caption {
      font-family: "Space Mono", monospace;
      font-size: var(--strip-zone-caption-font-size, 7px);
      color: var(--mixer-label-color);
      line-height: 1.2;
      margin: var(--strip-zone-caption-margin, 1px 0 2px);
    }

    fader-element {
      --fader-width: 20px;
      --fader-height: 110px;
    }

    .pan-row {
      width: 100%;
      display: flex;
      justify-content: center;
    }

    .pan-slider {
      -webkit-appearance: none;
      appearance: none;
      width: 40px;
      height: 10px;
      background: var(--mixer-fader-track);
      border-radius: 3px;
      outline: none;
    }

    .pan-slider:disabled {
      opacity: 0.3;
      cursor: default;
    }

    .pan-slider::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 8px;
      height: 12px;
      background: var(--mixer-fader-thumb);
      border-radius: 2px;
      cursor: pointer;
    }

    .pan-slider::-moz-range-thumb {
      width: 8px;
      height: 12px;
      background: var(--mixer-fader-thumb);
      border: none;
      border-radius: 2px;
      cursor: pointer;
    }

    .btn-row {
      display: flex;
      flex-wrap: wrap; /* a squeezed strip stacks L under M/S, never clips */
      justify-content: center;
      gap: 2px;
    }

    /* MIDI learn armed: the strip's controls are pick targets. The blink
     * matches the device slots' LEARN, so the affordance reads the same
     * everywhere (U7). */
    .ctrl-btn.learn.active {
      background: var(--lcd-led-on-color);
      color: var(--mixer-bg);
      animation: learn-blink 0.8s ease-in-out infinite alternate;
    }

    @keyframes learn-blink {
      from { opacity: 1; }
      to { opacity: 0.5; }
    }

    .ctrl-btn {
      font-family: "Space Mono", monospace;
      font-size: 9px;
      font-weight: bold;
      width: 20px;
      height: 18px;
      border: none;
      border-radius: 2px;
      cursor: pointer;
      background: var(--mixer-btn-bg);
      color: var(--mixer-btn-color);
      padding: 0;
      line-height: 18px;
      text-align: center;
    }

    .ctrl-btn:disabled {
      opacity: 0.3;
      cursor: default;
    }

    /* Lit-button legend (U9): the chassis color, like every lit state. */
    .ctrl-btn.mute.active {
      background: var(--mixer-mute-active);
      color: var(--darker);
    }

    .ctrl-btn.solo.active {
      background: var(--mixer-solo-active);
      color: var(--led-label-color);
    }

    .gr-led {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      align-self: center;
      background: var(--mixer-meter-bg);
      border: 1px solid var(--mixer-btn-bg);
      box-sizing: border-box;
    }

    .gr-led.lit {
      background: var(--mixer-limiter-led);
      border-color: var(--mixer-limiter-led);
      box-shadow: 0 0 4px var(--mixer-limiter-led);
    }

    .db-readout {
      font-family: "Space Mono", monospace;
      font-size: 8px;
      color: var(--mixer-db-color);
      text-align: center;
      white-space: nowrap;
    }
  `];
}
