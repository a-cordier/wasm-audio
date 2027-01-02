import { LitElement, html, css, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

import { MonologController } from "../monolog-controller";
import { MonologState, createMonologState } from "../types/monolog-state";
import { MonologEvent } from "../types/monolog-event";
import { MonologLfoDestination } from "../types/lfo-destination";
import { ControlID } from "../../../control/types";
import { DIVISIONS, stepDivision } from "../../../core/divisions";
import { MidiBus } from "../../../midi/bus/bus";
import { Channel } from "../../../midi/types";
import type { Plugin } from "../../../core/types";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/fader-element";
import "../../../components/common/controls/keys-element";
import "../../../components/common/controls/control-learn-wrapper";
import "../../../components/common/lcd/lcd-element";
import "../../../components/common/panel-wrapper-element";
import "../../../components/common/row-element";
import "../../polyticks/ui/panels/oscillator/wave-selector-element";
import { OscillatorMode } from "../../polyticks/types/oscillator-mode";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";
import "./filter-model-selector-element";

// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createMonologState();

@customElement("monolog-element")
export class MonologElement extends LitElement {
  private oscState: MonologState["osc"] | null = null;
  private filterState: MonologState["filter"] | null = null;
  private ampEnvState: MonologState["ampEnv"] | null = null;
  private filterEnvState: MonologState["filterEnv"] | null = null;
  private lfoState: MonologState["lfo"] | null = null;
  private perfState: MonologState["performance"] | null = null;

  private _pendingKeyUpdate = false;

  @property({ type: Object })
  private pressedKeys = new Set<number>();

  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @property({ attribute: false })
  bus?: MidiBus;

  @property({ attribute: false })
  midiChannel: Channel | "omni" = "omni";

  private get controller(): MonologController {
    return this.plugin as MonologController;
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin || !this.audioContext) return;
    const s = this.controller.getState();
    this.oscState = s.osc;
    this.filterState = s.filter;
    this.ampEnvState = s.ampEnv;
    this.filterEnvState = s.filterEnv;
    this.lfoState = s.lfo;
    this.perfState = s.performance;
    this.registerHandlers();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.plugin) this.unregisterHandlers();
  }

  private scheduleKeyUpdate() {
    if (this._pendingKeyUpdate) return;
    this._pendingKeyUpdate = true;
    requestAnimationFrame(() => {
      this._pendingKeyUpdate = false;
      this.pressedKeys = new Set(this.pressedKeys);
    });
  }

  // Stable handler identities so add/removeEventListener stay symmetric.
  private onNoteOn = (e: Event) => {
    this.pressedKeys.add((e as CustomEvent).detail.midiValue);
    this.scheduleKeyUpdate();
  };
  private onNoteOff = (e: Event) => {
    this.pressedKeys.delete((e as CustomEvent).detail.midiValue);
    this.scheduleKeyUpdate();
  };
  private onOsc = (e: Event) => { this.oscState = (e as CustomEvent).detail; this.requestUpdate(); };
  private onFilter = (e: Event) => { this.filterState = (e as CustomEvent).detail; this.requestUpdate(); };
  private onAmpEnv = (e: Event) => { this.ampEnvState = (e as CustomEvent).detail; this.requestUpdate(); };
  private onFilterEnv = (e: Event) => { this.filterEnvState = (e as CustomEvent).detail; this.requestUpdate(); };
  private onLfo = (e: Event) => { this.lfoState = (e as CustomEvent).detail; this.requestUpdate(); };
  private onPerformance = (e: Event) => { this.perfState = (e as CustomEvent).detail; this.requestUpdate(); };

  private registerHandlers() {
    const c = this.controller;
    c.addEventListener(MonologEvent.NOTE_ON, this.onNoteOn);
    c.addEventListener(MonologEvent.NOTE_OFF, this.onNoteOff);
    c.addEventListener(MonologEvent.OSC, this.onOsc);
    c.addEventListener(MonologEvent.FILTER, this.onFilter);
    c.addEventListener(MonologEvent.AMP_ENV, this.onAmpEnv);
    c.addEventListener(MonologEvent.FILTER_ENV, this.onFilterEnv);
    c.addEventListener(MonologEvent.LFO, this.onLfo);
    c.addEventListener(MonologEvent.PERFORMANCE, this.onPerformance);
  }

  private unregisterHandlers() {
    const c = this.controller;
    c.removeEventListener(MonologEvent.NOTE_ON, this.onNoteOn);
    c.removeEventListener(MonologEvent.NOTE_OFF, this.onNoteOff);
    c.removeEventListener(MonologEvent.OSC, this.onOsc);
    c.removeEventListener(MonologEvent.FILTER, this.onFilter);
    c.removeEventListener(MonologEvent.AMP_ENV, this.onAmpEnv);
    c.removeEventListener(MonologEvent.FILTER_ENV, this.onFilterEnv);
    c.removeEventListener(MonologEvent.LFO, this.onLfo);
    c.removeEventListener(MonologEvent.PERFORMANCE, this.onPerformance);
  }

  private get resolvedChannel(): Channel {
    return this.midiChannel === "omni" ? (0 as Channel) : this.midiChannel;
  }

  render() {
    return html`
      <div class="monolog">
        <row-element label="Sound">
          <div class="panels-row sound">
            ${this.renderOscPanel()}
            ${this.renderFilterPanel()}
            ${this.renderAmpEnvPanel()}
          </div>
        </row-element>
        <row-element label="Modulation">
          <div class="panels-row mod">
            ${this.renderFilterEnvPanel()}
            ${this.renderLfoPanel()}
            ${this.renderPerformancePanel()}
          </div>
        </row-element>
        <row-element label="Keyboard" ?collapsed=${true}>
          <div class="keyboard">
            <panel-wrapper-element>
              <div class="keys">
                <keys-element
                  .pressedKeys=${this.pressedKeys}
                  .bus=${this.bus}
                  .channel=${this.resolvedChannel}
                  .lowerKey=${24}
                  .higherKey=${48}
                ></keys-element>
              </div>
            </panel-wrapper-element>
          </div>
        </row-element>
      </div>
    `;
  }

  private renderOscPanel() {
    if (!this.oscState) return nothing;
    const subOctaveLow = (this.oscState.subOctave.value ?? 0) < 64;
    return html`
      <panel-wrapper-element label="OSC" style="--panel-wrapper-background-color: var(--monolog-osc-panel-color)">
        <div class="panel-stack">
          <div class="knob-row">
            <div class="toggle-group">
              <wave-selector-element
                .value=${this.oscState.mode.value}
                .modes=${[OscillatorMode.SAWTOOTH, OscillatorMode.SQUARE, OscillatorMode.TRIANGLE]}
                @change=${(e: CustomEvent) => this.controller.setOscMode(e.detail.value)}
              ></wave-selector-element>
              <span class="toggle-label">WAVEFORM</span>
            </div>
            <control-learn-wrapper .controlID=${ControlID.ML_DETUNE}>
              <knob-element .value=${this.oscState.detune.value} .defaultValue=${DEFAULTS.osc.detune.value} .label=${"DETUNE"}
                @change=${(e: CustomEvent) => this.controller.setDetune(e.detail.value)}></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ML_DRIFT}>
              <knob-element .value=${this.oscState.drift.value} .defaultValue=${DEFAULTS.osc.drift.value} .label=${"DRIFT"}
                @change=${(e: CustomEvent) => this.controller.setDrift(e.detail.value)}></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ML_PW}>
              <knob-element .value=${this.oscState.pulseWidth.value} .defaultValue=${DEFAULTS.osc.pulseWidth.value} .label=${"PW"}
                @change=${(e: CustomEvent) => this.controller.setPulseWidth(e.detail.value)}></knob-element>
            </control-learn-wrapper>
          </div>
          <div class="knob-row sub-row">
            <div class="toggle-group">
              <wave-selector-element
                .value=${this.oscState.subWave.value}
                .modes=${[OscillatorMode.SQUARE, OscillatorMode.SAWTOOTH, OscillatorMode.SINE]}
                @change=${(e: CustomEvent) => this.controller.setSubWave(e.detail.value)}
              ></wave-selector-element>
              <span class="toggle-label">SUB WAVE</span>
            </div>
            <div class="toggle-group">
              <button
                class=${classMap({ "toggle-btn": true, active: !subOctaveLow })}
                @click=${() => this.controller.setSubOctave(subOctaveLow ? 127 : 0)}
              >${subOctaveLow ? "-1" : "-2"}</button>
              <span class="toggle-label">OCT</span>
            </div>
            <control-learn-wrapper .controlID=${ControlID.ML_SUB_LEVEL}>
              <knob-element .value=${this.oscState.subLevel.value} .defaultValue=${DEFAULTS.osc.subLevel.value} .label=${"SUB"}
                @change=${(e: CustomEvent) => this.controller.setSubLevel(e.detail.value)}></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ML_NOISE_LEVEL}>
              <knob-element .value=${this.oscState.noiseLevel.value} .defaultValue=${DEFAULTS.osc.noiseLevel.value} .label=${"NOISE"}
                @change=${(e: CustomEvent) => this.controller.setNoiseLevel(e.detail.value)}></knob-element>
            </control-learn-wrapper>
          </div>
        </div>
      </panel-wrapper-element>
    `;
  }

  private renderFilterPanel() {
    if (!this.filterState) return nothing;
    return html`
      <panel-wrapper-element label="FILTER" style="--panel-wrapper-background-color: var(--monolog-filter-panel-color)">
        <div class="panel-stack">
          <filter-model-selector-element
            .value=${this.filterState.model.value}
            @change=${(e: CustomEvent) => this.controller.setFilterModel(e.detail.value)}
          ></filter-model-selector-element>
          <div class="filter-knobs">
            <div class="fk">
              <div class="fk-knob filter-cutoff">
                <control-learn-wrapper .controlID=${ControlID.ML_CUTOFF}>
                  <knob-element .value=${this.filterState.cutoff.value} .defaultValue=${DEFAULTS.filter.cutoff.value}
                    @change=${(e: CustomEvent) => this.controller.setCutoff(e.detail.value)}></knob-element>
                </control-learn-wrapper>
              </div>
              <label>CUTOFF</label>
            </div>
            <div class="fk">
              <div class="fk-knob filter-res">
                <control-learn-wrapper .controlID=${ControlID.ML_RESONANCE}>
                  <knob-element .value=${this.filterState.resonance.value} .defaultValue=${DEFAULTS.filter.resonance.value}
                    @change=${(e: CustomEvent) => this.controller.setResonance(e.detail.value)}></knob-element>
                </control-learn-wrapper>
              </div>
              <label>RES</label>
            </div>
            <div class="fk">
              <div class="fk-knob filter-drive">
                <control-learn-wrapper .controlID=${ControlID.ML_DRIVE}>
                  <knob-element .value=${this.filterState.drive.value} .defaultValue=${DEFAULTS.filter.drive.value}
                    @change=${(e: CustomEvent) => this.controller.setDrive(e.detail.value)}></knob-element>
                </control-learn-wrapper>
              </div>
              <label>DRIVE</label>
            </div>
          </div>
        </div>
      </panel-wrapper-element>
    `;
  }

  private renderAmpEnvPanel() {
    if (!this.ampEnvState) return nothing;
    return html`
      <panel-wrapper-element label="AMP" style="--panel-wrapper-background-color: var(--monolog-env-panel-color)">
        <div class="fader-row">
          <control-learn-wrapper .controlID=${ControlID.ML_AMP_ATTACK}>
            <fader-element .value=${this.ampEnvState.attack.value} .defaultValue=${DEFAULTS.ampEnv.attack.value} .label=${"A"}
              @change=${(e: CustomEvent) => this.controller.setAmpAttack(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_AMP_DECAY}>
            <fader-element .value=${this.ampEnvState.decay.value} .defaultValue=${DEFAULTS.ampEnv.decay.value} .label=${"D"}
              @change=${(e: CustomEvent) => this.controller.setAmpDecay(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_AMP_SUSTAIN}>
            <fader-element .value=${this.ampEnvState.sustain.value} .defaultValue=${DEFAULTS.ampEnv.sustain.value} .label=${"S"}
              @change=${(e: CustomEvent) => this.controller.setAmpSustain(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_AMP_RELEASE}>
            <fader-element .value=${this.ampEnvState.release.value} .defaultValue=${DEFAULTS.ampEnv.release.value} .label=${"R"}
              @change=${(e: CustomEvent) => this.controller.setAmpRelease(e.detail.value)}></fader-element>
          </control-learn-wrapper>
        </div>
      </panel-wrapper-element>
    `;
  }

  private renderFilterEnvPanel() {
    if (!this.filterEnvState) return nothing;
    return html`
      <panel-wrapper-element label="MOD" style="--panel-wrapper-background-color: var(--monolog-env-panel-color)">
        <div class="fader-row">
          <control-learn-wrapper .controlID=${ControlID.ML_FLT_ATTACK}>
            <fader-element .value=${this.filterEnvState.attack.value} .defaultValue=${DEFAULTS.filterEnv.attack.value} .label=${"A"}
              @change=${(e: CustomEvent) => this.controller.setFilterAttack(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_FLT_DECAY}>
            <fader-element .value=${this.filterEnvState.decay.value} .defaultValue=${DEFAULTS.filterEnv.decay.value} .label=${"D"}
              @change=${(e: CustomEvent) => this.controller.setFilterDecay(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_FLT_AMOUNT}>
            <fader-element .value=${this.filterEnvState.amount.value} .defaultValue=${DEFAULTS.filterEnv.amount.value} .label=${"AMT"}
              @change=${(e: CustomEvent) => this.controller.setFilterAmount(e.detail.value)}></fader-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_FLT_VELOCITY}>
            <fader-element .value=${this.filterEnvState.velocity.value} .defaultValue=${DEFAULTS.filterEnv.velocity.value} .label=${"VEL"}
              @change=${(e: CustomEvent) => this.controller.setFilterVelocity(e.detail.value)}></fader-element>
          </control-learn-wrapper>
        </div>
      </panel-wrapper-element>
    `;
  }

  private renderLfoPanel() {
    if (!this.lfoState) return nothing;
    const dest = this.lfoState.destination.value;
    const keySyncOn = (this.lfoState.keySync.value ?? 127) >= 64;
    const synced = (this.lfoState.sync.value ?? 0) >= 64;
    const div = this.lfoState.div.value ?? 4;
    return html`
      <panel-wrapper-element label="LFO" style="--panel-wrapper-background-color: var(--monolog-lfo-panel-color)">
        <div class="panel-stack lfo-stack">
          <div class="knob-row">
            <div class="dest-group">
              <button class=${classMap({ "dest-btn": true, active: dest === MonologLfoDestination.PITCH })}
                @click=${() => this.controller.setLfoDestination(MonologLfoDestination.PITCH)}>PITCH</button>
              <button class=${classMap({ "dest-btn": true, active: dest === MonologLfoDestination.CUTOFF })}
                @click=${() => this.controller.setLfoDestination(MonologLfoDestination.CUTOFF)}>CUT</button>
              <button class=${classMap({ "dest-btn": true, active: dest === MonologLfoDestination.PULSE_WIDTH })}
                @click=${() => this.controller.setLfoDestination(MonologLfoDestination.PULSE_WIDTH)}>PW</button>
            </div>
            <button
              class=${classMap({ "toggle-btn": true, active: keySyncOn })}
              ?disabled=${synced}
              title=${synced ? "the master clock owns the phase while SYNC is on" : "retrigger LFO phase on note-on"}
              @click=${() => this.controller.setLfoKeySync(keySyncOn ? 0 : 127)}
            >KEY</button>
          </div>
          <div class="knob-row sync-row">
            <button
              class=${classMap({ "toggle-btn": true, active: synced })}
              title="follow the master clock"
              @click=${() => this.controller.setLfoSync(synced ? 0 : 127)}
            >SYNC</button>
            <div class="stepper"
              title=${synced ? "Cycle length — follows the master clock" : "Free-running — SYNC hands the cycle to the master clock"}>
              <label class="stepper-label">DIV</label>
              <button class="inc-btn" ?disabled=${!synced} @click=${() => this.controller.setLfoDiv(stepDivision(div, -1))}>-</button>
              <lcd-element .text=${DIVISIONS[div]?.label ?? "?"}></lcd-element>
              <button class="inc-btn" ?disabled=${!synced} @click=${() => this.controller.setLfoDiv(stepDivision(div, 1))}>+</button>
            </div>
          </div>
          <div class="knob-row">
            <control-learn-wrapper .controlID=${ControlID.ML_LFO_RATE}>
              <knob-element .value=${this.lfoState.rate.value} .defaultValue=${DEFAULTS.lfo.rate.value} .label=${"RATE"}
                ?disabled=${synced}
                title=${synced ? "Free-run speed — the master clock sets the rate while SYNC is on" : ""}
                @change=${(e: CustomEvent) => this.controller.setLfoRate(e.detail.value)}></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ML_LFO_AMOUNT}>
              <knob-element .value=${this.lfoState.amount.value} .defaultValue=${DEFAULTS.lfo.amount.value} .label=${"AMT"}
                @change=${(e: CustomEvent) => this.controller.setLfoAmount(e.detail.value)}></knob-element>
            </control-learn-wrapper>
            <control-learn-wrapper .controlID=${ControlID.ML_LFO_DELAY}>
              <knob-element .value=${this.lfoState.delay.value} .defaultValue=${DEFAULTS.lfo.delay.value} .label=${"DELAY"}
                @change=${(e: CustomEvent) => this.controller.setLfoDelay(e.detail.value)}></knob-element>
            </control-learn-wrapper>
          </div>
        </div>
      </panel-wrapper-element>
    `;
  }

  private renderPerformancePanel() {
    if (!this.perfState) return nothing;
    const legatoActive = (this.perfState.legato.value ?? 0) >= 64;
    return html`
      <panel-wrapper-element label="EXP" style="--panel-wrapper-background-color: var(--monolog-perf-panel-color)">
        <div class="knob-row">
          <control-learn-wrapper .controlID=${ControlID.ML_GLIDE}>
            <knob-element .value=${this.perfState.glide.value} .defaultValue=${DEFAULTS.performance.glide.value} .label=${"GLIDE"}
              @change=${(e: CustomEvent) => this.controller.setGlide(e.detail.value)}></knob-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_ACCENT}>
            <knob-element .value=${this.perfState.accent.value} .defaultValue=${DEFAULTS.performance.accent.value} .label=${"ACC"}
              @change=${(e: CustomEvent) => this.controller.setAccent(e.detail.value)}></knob-element>
          </control-learn-wrapper>
          <control-learn-wrapper .controlID=${ControlID.ML_DIRT}>
            <knob-element .value=${this.perfState.dirt.value} .defaultValue=${DEFAULTS.performance.dirt.value} .label=${"DIRT"}
              @change=${(e: CustomEvent) => this.controller.setDirt(e.detail.value)}></knob-element>
          </control-learn-wrapper>
          <div class="toggle-group leg-group">
            <button
              class=${classMap({ "toggle-btn": true, active: legatoActive })}
              @click=${() => this.controller.setLegato(legatoActive ? 0 : 127)}
            >LEG</button>
          </div>
        </div>
      </panel-wrapper-element>
    `;
  }

  static get styles() {
    return [pressableStyles, css`
      .monolog {
        width: 100%;
        background-color: var(--monolog-panel-color);
        border-radius: 0 0 0.5rem 0.5rem;
        padding: 1.5em;
        box-sizing: border-box;
        --knob-size: 26px;
        --control-label-color: var(--monolog-hw-label);
        --control-label-font-size: 0.7em;
        --panel-wrapper-label-color: var(--monolog-accent);
        --control-cursor-color: var(--monolog-accent);
      }

      .panels-row {
        display: grid;
        gap: 0.5rem;
        align-items: stretch;
        grid-auto-rows: 1fr;
      }

      .panels-row > * {
        min-width: 0;
      }

      .panels-row.sound {
        grid-template-columns: 5fr 5fr 3fr;
      }

      .panels-row.mod {
        grid-template-columns: 4fr 5fr 4fr;
      }

      .knob-row {
        display: flex;
        align-items: flex-end;
        justify-content: space-evenly;
        gap: 0.5em;
        width: 100%;
      }

      /* Two-row panels (OSC, FILTER): a selector/first row stacked over a
         controls row, so a panel can hold more than one row fits across. */
      .panel-stack {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 0.6em;
        width: 100%;
      }

      /* Asymmetric filter knobs (polyticks style): the three differ in size,
         but every knob is vertically centred on a shared line while the labels
         sit on one baseline below — each knob is centred in a flexible band
         above a fixed label row, and the row stretches all bands to equal
         height. */
      /* Space between the panel title and the type buttons. */
      .panel-stack > filter-model-selector-element {
        margin-top: 0.7em;
      }

      .filter-knobs {
        display: flex;
        justify-content: space-evenly;
        align-items: stretch;
        width: 100%;
      }

      .fk {
        display: flex;
        flex-direction: column;
        align-items: center;
      }

      /* Band height = the largest knob, so knobs centre on one line and labels
         sit just below (a compact knob-to-label gap) rather than the band
         stretching to fill the panel. */
      .fk-knob {
        height: 46px;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .fk label {
        display: block;
        color: var(--control-label-color);
        font-size: var(--control-label-font-size);
        text-align: center;
        margin-top: 0.2em;
      }

      .filter-cutoff { --knob-size: 46px; }
      .filter-res { --knob-size: 34px; }
      .filter-drive { --knob-size: 28px; }

      /* AMP envelope uses faders (polyticks style) instead of knobs. */
      .fader-row {
        display: flex;
        align-items: flex-end;
        justify-content: space-evenly;
        gap: 0.4em;
        width: 100%;
        --fader-width: 26px;
        --fader-height: 72px;
      }

      .toggle-group {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.4em;
      }

      /* LEGATO has no label of its own: make the LEG button span the full cell
         height (knob + label) so it reads as a deliberate switch filling its
         column rather than a small floating button. */
      .leg-group {
        align-self: stretch;
      }

      .leg-group .toggle-btn {
        height: 100%;
      }

      .toggle-label {
        font-size: var(--control-label-font-size, 0.8em);
        color: var(--monolog-hw-label);
      }

      wave-selector-element,
      filter-model-selector-element {
        --button-border-radius: 2px;
        --button-width: auto;
        --button-height: 18px;
        --button-font-size: 0.55em;
        --button-padding: 0 8px;
        --icon-size: 10px;
        --button-disposed-background-color: var(--monolog-hw-raised);
        --button-disposed-label-color: var(--monolog-hw-label);
        --button-border-color: var(--monolog-hw-border);
        --button-active-background-color: var(--monolog-lit-bg);
        --button-active-label-color: var(--monolog-lit-label);
        --button-active-border-color: var(--monolog-accent);
        width: auto;
      }

      .dest-group {
        display: flex;
        gap: 2px;
      }

      .dest-btn {
        height: 18px;
        font-size: 0.55em;
        font-weight: 700;
        padding: 0 8px;
        background: var(--monolog-hw-raised);
        color: var(--monolog-hw-label);
        border: 1px solid var(--monolog-hw-border);
        cursor: pointer;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        transition: background 0.15s, color 0.15s;
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
      }

      .dest-btn.active {
        background: var(--monolog-lit-bg);
        color: var(--monolog-lit-label);
        border-color: var(--monolog-accent);
      }

      .toggle-btn {
        height: 18px;
        font-size: 0.55em;
        font-weight: 700;
        padding: 0 8px;
        background: var(--monolog-hw-raised);
        color: var(--monolog-hw-label);
        border: 1px solid var(--monolog-hw-border);
        cursor: pointer;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        transition: background 0.15s, color 0.15s;
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
      }

      .toggle-btn.active {
        background: var(--monolog-lit-bg);
        color: var(--monolog-lit-label);
        border-color: var(--monolog-accent);
      }

      /* LFO: label-less buttons, sized up a touch, with roomier knobs using the
         space freed by dropping the button labels. */
      .lfo-stack {
        --knob-size: 32px;
      }

      .lfo-stack .dest-btn,
      .lfo-stack .toggle-btn {
        height: 24px;
        font-size: 0.6em;
      }

      /* SYNC sits beside the DIV stepper it enables — its own thin row, so
         the button row above never overflows the panel's column. */
      .sync-row {
        justify-content: flex-start;
        gap: 0.6em;
      }

      /* DIV stepper — the MOTION [-] lcd [+] idiom. */
      .stepper {
        display: flex;
        align-items: center;
        gap: 3px;
        --lcd-screen-width: 3.2em;
        --lcd-font-size: 10px;
      }

      .stepper-label {
        font-size: 0.55em;
        font-weight: 700;
        letter-spacing: 0.05em;
        color: var(--monolog-hw-label);
        margin-right: 0.3em;
      }

      .inc-btn {
        height: 24px;
        width: 22px;
        font-size: 0.7em;
        font-weight: 700;
        background: var(--monolog-hw-raised);
        color: var(--monolog-hw-label);
        border: 1px solid var(--monolog-hw-border);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        transition: background 0.15s, color 0.15s;
      }

      .inc-btn:hover:not(:disabled) {
        background: var(--monolog-hw-bg);
        color: var(--monolog-accent);
      }

      /* Conditional relevance: ghost in place, never drop from the layout. */
      .inc-btn:disabled,
      .toggle-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }

      .keyboard {
        --key-height: 80px;
        --panel-wrapper-background-color: var(--monolog-osc-panel-color);
      }

      row-element + row-element {
        margin-top: 0.5em;
      }

      .keyboard .keys {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        margin: 0 auto;
        padding: 0.5em 5%;
        box-sizing: border-box;
      }

      @media (max-width: 600px) {
        .monolog { padding: 0.75em; }
        .keyboard { --key-height: 50px; }

        .panels-row.sound,
        .panels-row.mod {
          grid-template-columns: 1fr 1fr;
        }
      }

      @media (max-width: 400px) {
        .panels-row.sound,
        .panels-row.mod {
          grid-template-columns: 1fr;
        }
      }
    `];
  }
}
