import { LitElement, html, css, nothing, TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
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

  /** MIDI-learn scope on a strip control — the fixed buses stay out (their
   * controls are not strip addresses), so masters render the bare control. */
  private learnWrap(controlId: number | null, inner: TemplateResult): TemplateResult {
    if (this.master || controlId === null) return inner;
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
      ? "not available on this bus"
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

  private renderEqKnob(label: string, band: EqBand, value: number, busTitle: string) {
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
        ?disabled=${this.master}
        title=${this.master ? busTitle : (isFreq ? `${Math.round(value)} Hz` : `${value.toFixed(1)} dB`)}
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
    // Conditional relevance: the fixed buses have no pan/mute/solo — the
    // controls stay in place and ghost rather than leave the layout.
    const busTitle = this.master ? "not available on this bus" : "";

    return html`
      <div class="strip ${this.master ? "master" : ""}">
        <div
          class=${classMap({ label: true, locatable: !this.master })}
          style=${this.accent ? `border-bottom-color: ${this.accent}` : ""}
          title=${this.master ? nothing : "show device in rack"}
          @click=${this.onLabelClick}
        >${this.isReturn ? "⏎ " : ""}${this.master ? (this.label || "MASTER") : this.label}</div>
        ${this.hideEq
          ? nothing
          : html`<div class="eq-zone">
              ${this.renderEqKnob("HI", "high", this.eqHigh, busTitle)}
              ${this.renderEqKnob("MID", "mid", this.eqMid, busTitle)}
              ${this.renderEqKnob("FREQ", "midFreq", this.eqMidFreq, busTitle)}
              ${this.renderEqKnob("LO", "low", this.eqLow, busTitle)}
            </div>`}
        ${this.sends.length > 0 && !this.hideSends
          ? html`<div class="send-zone">
              <div class="zone-caption">SENDS</div>
              ${this.sends.map((s) => this.renderSendKnob(s))}
            </div>`
          : nothing}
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
          <button class=${classMap(muteClasses)} ?disabled=${this.master} title=${busTitle} @click=${this.onMuteClick}>M</button>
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

    .strip.master {
      background: color-mix(in srgb, var(--mixer-strip-bg) 80%, var(--mixer-fader-thumb) 6%);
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

    .zone-caption {
      font-family: "Space Mono", monospace;
      font-size: 6px;
      font-weight: 700;
      letter-spacing: 0.2em;
      color: var(--mixer-label-color);
      opacity: 0.55;
      line-height: 1;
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
