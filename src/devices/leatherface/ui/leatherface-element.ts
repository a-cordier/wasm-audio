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

import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { keyed } from "lit/directives/keyed.js";
import type { Plugin } from "../../../core/types";
import { ControlID } from "../../../control/types";
import { DIVISIONS, stepDivision } from "../../../core/divisions";
import { LeatherfaceController } from "../leatherface-controller";
import {
  BladeName,
  MAX_STEPS,
  MODE_CHANCE,
  MODE_STEP,
  PeakSource,
  LeatherfacePattern,
  LeatherfaceState,
  createLeatherfaceState,
} from "../types/leatherface-state";
import { LeatherfaceEvent } from "../types/leatherface-event";
import { formatPeak, parsePeak } from "../peak";
import { BUILT_BLADES, BladeKnob, BladeSpec } from "../blades";
import { Block, FULL_DEPTH, StepsClip } from "../blocks";
import { PAGE_STEPS } from "./leatherface-grid";
import { captureBus, CaptureSource } from "../../../core/capture-bus";
import type { GridCommand } from "./grid-keys";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";
import { controlReadout, findAncestorSlotName } from "../../../components/common/controls/control-readout";
import { PatternClipboard, StepRange, normalizedRange } from "../../../components/common/grid/step-gestures";

import "./leatherface-grid";
import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import { renderInsertZone, insertZoneStyles } from "../../../components/common/controls/insert-zone";
import "../../../components/common/lcd/lcd-element";

/**
 * The leatherface panel: the MODE across the top (who decides: dice or the drawn
 * pattern), CLOCK (what runs the device, the step and the pattern's length), the grid of blades
 * with their odds, then the strip of the SELECTED blade — its settings, and
 * PERFORM's momentary TRIG, which fires it on pointerdown and never notifies
 * a session change: a trigger isn't a setting. What the mode in force does
 * not use ghosts in place.
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createLeatherfaceState();

const MODES = [
  { mode: MODE_CHANCE, label: "CHANCE", title: "Each blade rolls its own odds at every step" },
  { mode: MODE_STEP, label: "STEP", title: "The drawn pattern decides" },
];

/** One clipboard for every mounted instance: the selected steps, or the whole
 * pattern with its length. */
type LeatherfaceClip = { kind: "steps"; clip: StepsClip } | { kind: "pattern"; pattern: LeatherfacePattern };
const clipboard = new PatternClipboard<LeatherfaceClip>();

/** The strip is two steppers wide: one more goes where the knobs would. */
const STEPPERS_BESIDE_LEN = 1;

/** A blade's setting by its name in the specs (blades.ts). */
const fieldValue = (section: object, key: string) => (section as Record<string, { value: number }>)[key].value;

/** The room's tap is called IN on the bus; here that would read as ours. */
const sourceName = ({ id, label }: PeakSource) => (id === "in" ? "AUDIO IN" : label.toUpperCase());

const PAGES = Array.from({ length: MAX_STEPS / PAGE_STEPS }, (_, i) => i);

@customElement("leatherface-element")
export class LeatherfaceElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state()
  private params: Pick<LeatherfaceState, "clock" | "peakSource" | "blades"> | null = null;

  @state()
  private pattern: LeatherfacePattern | null = null;

  /** Which blade the strip and TRIG address, and the grid page: panel
   * state, never saved. */
  @state()
  private selected: BladeName = "repeat";

  @state()
  private page = 0;

  /** The selected steps' anchor and head; head < 0 = no selection. Never
   * saved, gone with the pattern they were marked on. */
  @state()
  private selAnchor = -1;

  @state()
  private selHead = -1;

  /** What the readout's DEPTH stands for: the blocks the last gesture set. */
  private deepened: Block[] = [];

  /** The worklet's status words, as of the last frame drawn. */
  @state()
  private playing = -1;

  @state()
  private active = 0;

  @state()
  private loud = false;

  /** What PEAK can listen to besides the input: the bus, as it stands. */
  @state()
  private sources: CaptureSource[] = [];

  private unsubscribeSources: (() => void) | null = null;

  /** The dry/wet blend, and whether routing has the device inserted (its
   * zone is part of an insert's panel only). */
  @state()
  private blend: LeatherfaceState["blend"] | null = null;

  @state()
  private inserted = false;

  /** SONG has the device resting. */
  @state()
  private muted = false;

  /** The clock in force, the master's or the device's own. */
  @state()
  private running = false;

  @state()
  private bpm = 0;

  private rafId = 0;

  /** The playhead and LEDs spend frames only while the panel is on screen
   * (the console meters' rule: intersection, not resize). */
  private visible = false;

  private intersectionObserver = new IntersectionObserver((entries) => {
    const visible = entries[entries.length - 1]?.isIntersecting === true;
    if (visible === this.visible) return;
    this.visible = visible;
    this.syncFrames();
  });

  private get controller(): LeatherfaceController {
    return this.plugin as LeatherfaceController;
  }

  // Stable handler identities — symmetric add/remove, as everywhere.
  private onParams = (e: Event) => {
    this.params = (e as CustomEvent).detail;
    if (!this.stepping) this.deselect();
  };

  private onPattern = (e: Event) => {
    const steps = this.pattern?.steps;
    this.syncPattern();
    if ((e as CustomEvent).detail.replaced || this.pattern?.steps !== steps) this.deselect();
  };

  private syncPattern() {
    this.pattern = this.controller.getPattern();
    this.page = Math.min(this.page, this.pageCount - 1);
    this.deepened = [];
  }

  private onBlend = (e: Event) => {
    this.blend = { ...(e as CustomEvent).detail };
    this.inserted = this.controller.inserted;
  };

  private onMute = (e: Event) => {
    this.muted = (e as CustomEvent).detail.muted;
  };

  private onClock = (e: Event) => {
    const { running, bpm } = (e as CustomEvent).detail;
    this.running = running;
    this.bpm = bpm;
  };

  private onVisibilityChange = () => this.syncFrames();

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    const { clock, peakSource, blades, blend } = this.controller.getState();
    this.params = { clock, peakSource, blades };
    this.blend = blend;
    this.inserted = this.controller.inserted;
    this.muted = this.controller.isMuted();
    this.running = this.controller.running;
    this.bpm = this.controller.bpm;
    this.syncPattern();
    this.sources = captureBus.list();
    this.unsubscribeSources = captureBus.subscribe(() => (this.sources = captureBus.list()));
    this.controller.addEventListener(LeatherfaceEvent.PARAMS, this.onParams);
    this.controller.addEventListener(LeatherfaceEvent.PATTERN, this.onPattern);
    this.controller.addEventListener(LeatherfaceEvent.BLEND, this.onBlend);
    this.controller.addEventListener(LeatherfaceEvent.MUTE, this.onMute);
    this.controller.addEventListener(LeatherfaceEvent.CLOCK, this.onClock);
    this.intersectionObserver.observe(this);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.visible = false;
    this.syncFrames();
    this.unsubscribeSources?.();
    this.unsubscribeSources = null;
    if (!this.plugin) return;
    this.controller.removeEventListener(LeatherfaceEvent.PARAMS, this.onParams);
    this.controller.removeEventListener(LeatherfaceEvent.PATTERN, this.onPattern);
    this.controller.removeEventListener(LeatherfaceEvent.BLEND, this.onBlend);
    this.controller.removeEventListener(LeatherfaceEvent.MUTE, this.onMute);
    this.controller.removeEventListener(LeatherfaceEvent.CLOCK, this.onClock);
  }

  private syncFrames() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.visible && !document.hidden && this.plugin) this.rafId = requestAnimationFrame(this.onFrame);
  }

  /** Lit drops equal values, so a frame where nothing moved renders nothing. */
  private onFrame = () => {
    this.playing = this.controller.playingStep;
    this.active = this.controller.activeBlades;
    this.loud = this.controller.peakReached;
    this.rafId = requestAnimationFrame(this.onFrame);
  };

  private get pageCount(): number {
    return Math.ceil((this.pattern?.steps ?? 1) / PAGE_STEPS);
  }

  // Composed so the shell hears it and snapshots the session.
  private notifyChanged() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  /** A user edit: write it, then let the session know. */
  private edit(write: () => void) {
    write();
    this.notifyChanged();
  }

  private get stepping(): boolean {
    return this.params?.clock.mode.value === MODE_STEP;
  }

  // --- the selection ---

  private get selection(): StepRange | null {
    return this.selHead < 0 ? null : normalizedRange(this.selAnchor, this.selHead);
  }

  private deselect() {
    this.selAnchor = -1;
    this.selHead = -1;
  }

  /** A press re-anchors; with Shift it selects up to here. */
  private onStepPress({ step, select }: { step: number; select: boolean }) {
    if (!select || this.selAnchor < 0) this.selAnchor = step;
    this.selHead = select ? step : -1;
  }

  private extendSelection(delta: number) {
    if (this.selAnchor < 0) this.selAnchor = this.page * PAGE_STEPS;
    const head = this.selHead < 0 ? this.selAnchor : this.selHead;
    this.selHead = Math.max(0, Math.min(this.pattern!.steps - 1, head + delta));
    this.page = Math.floor(this.selHead / PAGE_STEPS);
  }

  // --- the pattern verbs, whatever asks for them: a key or a button ---

  private onGridCommand(command: GridCommand) {
    switch (command.verb) {
      case "extend":
        return this.extendSelection(command.delta);
      case "nudge":
        return this.nudgeDepth(command.delta);
      case "rotate":
        return this.rotate(command.delta);
      case "clear":
        return this.clear();
      case "deselect":
        return this.deselect();
      case "copy":
        return this.copy();
      case "paste":
        return this.paste();
    }
  }

  private rotate(delta: number) {
    this.edit(() => this.controller.rotatePattern(delta));
  }

  private clear() {
    const range = this.selection;
    this.edit(() => (range ? this.controller.clearSteps(range) : this.controller.clearPattern()));
  }

  private copy() {
    const range = this.selection;
    clipboard.set(
      range
        ? { kind: "steps", clip: this.controller.copySteps(range) }
        : { kind: "pattern", pattern: this.controller.getPattern() }
    );
  }

  /** Steps land where the selection starts, else at step 1; a pattern takes
   * the place of the whole pattern. */
  private paste() {
    const held = clipboard.get();
    if (!held) return;
    this.edit(() =>
      held.kind === "steps"
        ? this.controller.pasteSteps(this.selection?.start ?? 0, held.clip)
        : this.controller.pastePattern(held.pattern)
    );
  }

  // --- DEPTH ---

  /** Written as the drag moves; the session hears of it on release. */
  private dragDepth({ blade, step, depth }: Block) {
    this.setDepths([{ blade, step, depth }]);
  }

  /** Every block the selection touches, each from where it stands. */
  private nudgeDepth(delta: number) {
    if (!this.selection) return;
    const blocks = this.controller.blocksIn(this.selection);
    if (!blocks.length) return;
    this.edit(() =>
      this.setDepths(blocks.map((b) => ({ ...b, depth: Math.max(1, Math.min(FULL_DEPTH, b.depth + delta)) })))
    );
  }

  private setDepths(blocks: Block[]) {
    for (const { blade, step, depth } of blocks) this.controller.setDepth(blade, step, depth);
    this.deepened = blocks; // after the writes: each one is a pattern change
    const depths = blocks.map((b) => b.depth);
    const [low, high] = [Math.min(...depths), Math.max(...depths)];
    controlReadout.publish({
      context: findAncestorSlotName(this),
      name: "DEPTH",
      text: low === high ? String(low) : `${low}–${high}`,
      source: this,
    });
  }

  /** The readout's typed entry: one DEPTH for the blocks last set. Nothing to
   * write to once the pattern has moved on. */
  applyTypedText(text: string): boolean {
    const typed = Number(text);
    if (!text.trim() || !Number.isFinite(typed) || !this.stepping || !this.deepened.length) return false;
    const depth = Math.max(1, Math.min(FULL_DEPTH, Math.round(typed)));
    this.edit(() => this.setDepths(this.deepened.map((b) => ({ ...b, depth }))));
    return true;
  }

  render() {
    if (!this.params || !this.pattern) return html``;
    const { clock, peakSource, blades } = this.params;
    const { steps } = this.pattern;
    const { stepping, selection } = this;
    const blade = BUILT_BLADES.find((b) => b.name === this.selected)!;
    return html`
      <div class="effect">
        <div class="modes">
          ${MODES.map(({ mode, label, title }) => html`
            <button
              class=${classMap({ "mode-btn": true, active: mode === clock.mode.value })}
              title=${title}
              @click=${() => this.edit(() => this.controller.setMode(mode))}
            >${label}</button>
          `)}
        </div>
        <div class="zone clock">
          ${this.renderTransport(clock.sync.value === 1)}
          <div class="clock-head">
            <div class="which">
              <label class="zone-label">CLOCK</label>
              <div class="which-pattern">${this.renderPatternStepper(clock.pattern.value, stepping)}</div>
            </div>
            ${this.renderPeak(clock.peak.value, peakSource, stepping)}
          </div>
          <div class="controls">
            ${this.stepper("DIV", DIVISIONS[clock.div.value]?.label ?? "?", "The length of a step", true, (delta) =>
              this.controller.setDiv(stepDivision(clock.div.value, delta))
            )}
            ${this.stepper("STEPS", String(steps), stepping ? "The pattern's length" : "Steps play in STEP", stepping, (delta) =>
              this.controller.setSteps(steps + delta)
            )}
            <div class="pages">
              ${PAGES.map((i) => html`
                <button
                  class=${classMap({ "page-btn": true, active: i === this.page })}
                  ?disabled=${!stepping || i >= this.pageCount}
                  title=${!stepping ? "Steps play in STEP" : i >= this.pageCount ? "The pattern ends before this page" : `Steps ${i * PAGE_STEPS + 1}–${(i + 1) * PAGE_STEPS}`}
                  @click=${() => (this.page = i)}
                >${i + 1}</button>
              `)}
            </div>
            <div class="pattern-tools">
              ${this.tool("inc-btn", "◀", "Rotate the pattern one step earlier", stepping, () => this.rotate(-1))}
              ${this.tool("inc-btn", "▶", "Rotate the pattern one step later", stepping, () => this.rotate(1))}
              ${this.tool("page-btn", "CLEAR", selection ? "Clear the selected steps" : "Clear the pattern", stepping, () => this.clear())}
            </div>
          </div>
        </div>
        <leatherface-grid
          .pattern=${this.pattern}
          .patternIndex=${clock.pattern.value}
          .blades=${{ ...blades }}
          .stepping=${stepping}
          .page=${this.page}
          .selected=${this.selected}
          .selection=${selection}
          .playing=${this.playing}
          .active=${this.active}
          @blade-select=${(e: CustomEvent) => (this.selected = e.detail.blade)}
          @block-draw=${({ detail: d }: CustomEvent) => this.edit(() => this.controller.drawBlock(d.blade, d.start, d.end))}
          @cells-erase=${({ detail: d }: CustomEvent) => this.edit(() => this.controller.eraseCells(d.blade, d.start, d.end))}
          @depth-drag=${(e: CustomEvent) => this.dragDepth(e.detail)}
          @depth-release=${this.notifyChanged}
          @step-press=${(e: CustomEvent) => this.onStepPress(e.detail)}
          @step-sweep=${(e: CustomEvent) => (this.selHead = e.detail.step)}
          @grid-command=${(e: CustomEvent) => this.onGridCommand(e.detail)}
          @chance-change=${({ detail: d }: CustomEvent) => this.edit(() => this.controller.setChance(d.blade, d.value))}
        ></leatherface-grid>
        <div class="strip">
          ${keyed(blade.name, this.renderBlade(blade, blades[blade.name], stepping))}
          <div class="zone perform">
            <label class="zone-label">PERFORM</label>
            <control-learn-wrapper .controlID=${blade.trig}>
              <button
                class="trig-btn"
                title=${blade.trigTitle}
                @pointerdown=${() => this.controller.trigger(blade.name)}
              >TRIG</button>
            </control-learn-wrapper>
          </div>
          ${renderInsertZone({
            controlID: ControlID.LF_MIX,
            value: this.blend?.mix.value ?? DEFAULTS.blend.mix.value,
            defaultValue: DEFAULTS.blend.mix.value,
            inserted: this.inserted,
            onChange: (v) => this.edit(() => this.controller.setMix(v)),
          })}
        </div>
      </div>
    `;
  }

  /** What runs the device. Under SYNC the master does: play and BPM show what
   * it is doing. */
  private renderTransport(synced: boolean) {
    const { running, bpm } = this;
    return html`
      <div class="controls transport">
        <button
          class=${classMap({ "sync-btn": true, active: synced })}
          title="Run with the master transport"
          @click=${() => this.edit(() => this.controller.setSync(!synced))}
        >SYNC</button>
        <button
          class=${classMap({ "play-btn": true, active: running })}
          ?disabled=${synced}
          title=${synced ? "The master transport runs the device while SYNC is on" : running ? "Stop" : "Play from step 1"}
          @click=${() => this.edit(() => this.controller.setRun(!running))}
        >${running ? "■" : "▶"}</button>
        ${this.stepper("BPM", String(bpm), synced ? "The master sets the tempo while SYNC is on" : "The device's own tempo", !synced, (delta) =>
          this.controller.setBpm(bpm + delta)
        )}
      </div>
    `;
  }

  /** Which pattern plays, or M while SONG has the device muted. */
  private renderPatternStepper(index: number, stepping: boolean) {
    const text = this.muted ? "M" : this.controller.patternLabel(index);
    const title = this.muted ? "Muted by SONG: only TRIG fires" : stepping ? "The pattern that plays" : "Steps play in STEP";
    return this.stepper("PAT", text, title, stepping, (delta) => this.controller.selectPatternAt(index + delta));
  }

  /** The other half of the odds: what a step must have heard for the next one
   * to roll. The light says the running step got there. */
  private renderPeak(value: number, source: PeakSource | null, stepping: boolean) {
    const title = stepping ? "Peaks count in CHANCE" : "Blades only fire on the step after a hit this loud";
    return html`
      <div class=${classMap({ peak: true, ghost: stepping })} title=${title}>
        ${this.renderPeakSource(source, stepping ? title : value > 0 ? "" : "PEAK is off")}
        <span class=${classMap({ led: true, lit: this.loud })}></span>
        <label class="ctrl-label">PEAK</label>
        <control-learn-wrapper .controlID=${ControlID.LF_PEAK}>
          <knob-element
            .value=${value}
            .range=${{ min: 0, max: 127 }}
            .step=${1}
            .label=${"PEAK"}
            .defaultValue=${DEFAULTS.clock.peak.value}
            .format=${formatPeak}
            .parse=${parsePeak}
            ?disabled=${stepping}
            @change=${(e: CustomEvent) => this.edit(() => this.controller.setPeak(e.detail.value))}
          ></knob-element>
        </control-learn-wrapper>
      </div>
    `;
  }

  /** `idle`: why it does nothing right now, "" = it does. */
  private renderPeakSource(source: PeakSource | null, idle: string) {
    const at = source ? this.sources.findIndex((s) => s.id === source.id) : -1;
    const gone = source !== null && at < 0;
    const name = source ? sourceName(gone ? source : this.sources[at]) : "INPUT";
    const title = idle || (gone ? `${name} is not on the desk: nothing fires` : `The peaks of ${name} count`);
    return html`
      <div class=${classMap({ "peak-source": true, gone })}>
        ${this.stepper("SOURCE", name, title, !idle, (delta) => this.stepPeakSource(at, delta))}
      </div>
    `;
  }

  /** Round the input and every tap; one that is gone counts as the input. */
  private stepPeakSource(at: number, delta: number) {
    const stops = [null, ...this.sources];
    this.controller.setPeakSource(stops[(at + 1 + delta + stops.length) % stops.length]);
  }

  /** The selected row's settings, under its own name. Keyed by it: a knob
   * handed to the next blade would flash its value as someone else's write. */
  private renderBlade(
    { name, label, steppers, knobs }: BladeSpec,
    section: LeatherfaceState["blades"][BladeName],
    stepping: boolean
  ) {
    const len = section.len.value;
    const options = steppers.map((option) => {
      const value = fieldValue(section, option.key);
      return this.stepper(option.label, option.text(value), option.title, true, (delta) =>
        this.controller.setBladeOption(name, option, value + delta)
      );
    });
    return html`
      <div class="zone blade">
        <label class="zone-label">${label}</label>
        <div class="controls">
          ${this.stepper("LEN", String(len), stepping ? "How many steps TRIG holds" : "How many steps a hit holds", true, (delta) =>
            this.controller.setLen(name, len + delta)
          )}
          ${options.slice(0, STEPPERS_BESIDE_LEN)}
        </div>
        <div class="knobs">
          ${options.slice(STEPPERS_BESIDE_LEN)}
          ${knobs.map((knob) => this.knob(name, knob, section))}
        </div>
      </div>
    `;
  }

  private stepper(label: string, text: string, title: string, enabled: boolean, onStep: (delta: number) => void) {
    return html`
      <div class=${classMap({ stepper: true, ghost: !enabled, [label.toLowerCase()]: true })} title=${title}>
        <label class="ctrl-label">${label}</label>
        <button class="inc-btn" ?disabled=${!enabled} @click=${() => this.edit(() => onStep(-1))}>-</button>
        <lcd-element .text=${text}></lcd-element>
        <button class="inc-btn" ?disabled=${!enabled} @click=${() => this.edit(() => onStep(1))}>+</button>
      </div>
    `;
  }

  private tool(look: string, text: string, title: string, enabled: boolean, onPress: () => void) {
    return html`
      <button class=${look} ?disabled=${!enabled} title=${enabled ? title : "Steps play in STEP"} @click=${onPress}>${text}</button>
    `;
  }

  private knob(blade: BladeName, { key, label, controlId, format, parse, readoutLabel }: BladeKnob, section: object) {
    return html`
      <control-learn-wrapper .controlID=${controlId}>
        <knob-element
          .value=${fieldValue(section, key)}
          .range=${{ min: 0, max: 127 }}
          .step=${1}
          .label=${label}
          .defaultValue=${fieldValue(DEFAULTS.blades[blade], key)}
          .format=${format}
          .parse=${parse}
          .readoutLabel=${readoutLabel}
          @change=${(e: CustomEvent) => this.edit(() => this.controller.setBladeParam(blade, key, e.detail.value))}
        ></knob-element>
      </control-learn-wrapper>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      /* One Pantone accent per device; tints the controls. */
      --control-cursor-color: var(--leatherface-accent);
      --control-label-color: var(--light-secondary);
    }

    .effect {
      display: flex;
      flex-direction: column;
      /* At least this wide; a longer slot header stretches it. */
      min-width: calc(var(--leatherface-panel-width) * var(--density));
      background: var(--main-panel-color);
      border-radius: 0 0 0.5rem 0.5rem;
      padding: 1em;
      box-sizing: border-box;
    }

    .modes {
      display: flex;
      gap: 3px;
    }

    .mode-btn {
      flex: 1 1 0;
      height: calc(22px * var(--density));
      border: 1px solid var(--button-border-color);
      border-radius: 3px;
      background: var(--button-disposed-background-color);
      color: var(--button-disposed-label-color);
      font-size: 0.62em;
      font-weight: bold;
      letter-spacing: 0.08em;
      cursor: pointer;
    }

    .mode-btn.active {
      background: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
      color: var(--darker);
    }

    /* Neutral charcoal zones, nudged toward the function — the camaïeu. */
    .zone {
      display: flex;
      flex-direction: column;
      gap: 0.6em;
      padding: 0.6em 0.8em;
      border-radius: 0.4rem;
    }

    .zone.clock {
      background: var(--leatherface-clock-panel-color);
    }

    /* Its row carries the most: what is left between its groups. */
    .clock .controls {
      gap: 0.8em;
    }

    .zone.blade {
      flex: 1 1 0;
      background: var(--leatherface-burst-panel-color);
    }

    .zone.perform {
      background: var(--leatherface-perform-panel-color);
    }

    .sync-btn,
    .play-btn {
      height: 20px;
      padding: 0 0.8em;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.62em;
      font-weight: bold;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }

    /* The two glyphs are not as wide as each other. */
    .play-btn {
      width: 3.6em;
      padding: 0;
    }

    .sync-btn.active,
    .play-btn.active {
      background: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
      color: var(--darker);
    }

    .play-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .strip {
      display: flex;
      gap: 0.6em;
    }

    .controls {
      display: flex;
      align-items: center;
      gap: 1.4em;
    }

    .zone-label {
      align-self: flex-start;
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
    }

    .clock-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .which {
      display: flex;
      align-items: center;
      gap: 1em;
    }

    /* Both are taller than the line they sit on, and must not grow it. */
    .which-pattern,
    .peak {
      display: flex;
      align-items: center;
      height: 0;
    }

    .peak {
      gap: 0.4em;
    }

    .peak-source {
      margin-right: 1em;
    }

    .peak-source .stepper {
      --lcd-screen-width: 84px;
    }

    .peak-source.gone lcd-element {
      opacity: 0.4;
    }

    .peak.ghost .led,
    .peak.ghost > .ctrl-label {
      opacity: 0.4;
    }

    /* The label beside it names the knob; its own only feeds the readout. */
    .peak knob-element {
      display: block;
      --knob-size: 20px;
      --control-label-font-size: 0;
      --knob-label-gap: 0px;
    }

    /* No text line under the knob: it sits on the label's middle. */
    .peak control-learn-wrapper {
      line-height: 0;
    }

    .led {
      flex: none;
      width: calc(7px * var(--density));
      height: calc(7px * var(--density));
      border: 1px solid var(--medium);
      border-radius: 50%;
      background: var(--mixer-meter-bg);
      box-sizing: border-box;
      transition: box-shadow 0.08s;
    }

    .led.lit {
      background: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
      box-shadow: 0 0 6px var(--leatherface-accent);
    }

    .stepper {
      display: flex;
      align-items: center;
      gap: 0.3em;
      --lcd-screen-width: 42px;
    }

    /* Two digits at most. */
    .stepper.steps {
      --lcd-screen-width: 30px;
    }

    /* One. */
    .stepper.pat {
      --lcd-screen-width: 22px;
    }

    /* SWAP, HOLD: four letters, wide ones. */
    .stepper.order,
    .stepper.ratio {
      --lcd-screen-width: 48px;
    }

    .stepper.ghost {
      opacity: 0.4;
    }

    .ctrl-label {
      font-size: 0.62em;
      color: var(--light-secondary);
      margin-right: 0.2em;
    }

    .inc-btn {
      width: 20px;
      height: 20px;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.8em;
      cursor: pointer;
    }

    .inc-btn:hover:not(:disabled) {
      background: var(--medium);
    }

    .inc-btn:disabled,
    .page-btn:disabled {
      cursor: default;
    }

    .pages {
      display: flex;
      gap: 0.3em;
      margin-left: auto;
    }

    .pattern-tools {
      display: flex;
      align-items: center;
      gap: 0.3em;
    }

    .pattern-tools .inc-btn {
      padding: 0;
    }

    .page-btn {
      min-width: 2.2em;
      padding: 0.25em 0.5em;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.65em;
      cursor: pointer;
    }

    .page-btn.active {
      background: var(--leatherface-accent);
      border-color: var(--leatherface-accent);
      color: var(--darker);
    }

    .page-btn:disabled,
    .pattern-tools .inc-btn:disabled {
      opacity: 0.4;
    }

    /* A blade with nothing to turn keeps the row: stepping through the blades
       must not resize the device. */
    .knobs {
      display: flex;
      justify-content: space-evenly;
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
      min-height: calc(var(--knob-size, 34px) * var(--density) + var(--knob-label-gap) + 1em);
    }

    /* A stepper down there keeps to the ones above it. */
    .knobs > .stepper {
      align-self: flex-start;
      margin-right: auto;
    }

    .perform control-learn-wrapper {
      margin: auto 0;
    }

    /* Momentary pad — fires on press (pointerdown), lights while held. */
    .trig-btn {
      min-height: calc(52px * var(--density));
      min-width: calc(64px * var(--density));
      border: 1px solid var(--leatherface-accent);
      border-radius: 4px;
      background: var(--dark-secondary);
      color: var(--leatherface-accent);
      font-size: 0.72em;
      font-weight: bold;
      letter-spacing: 0.1em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }

    .trig-btn:hover {
      background: var(--medium);
    }

    .trig-btn:active {
      background: var(--leatherface-accent);
      color: var(--darker);
    }
  `, insertZoneStyles];
}
