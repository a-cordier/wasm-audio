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

import { SequencerController } from "../sequencer-controller";
import { TransportKeys } from "./transport-keys";
import {
  BANK_SIZE,
  DEFAULT_CONFIG,
  DEFAULT_PATTERN_STEPS,
  Direction,
  MAX_STEPS,
  MAX_TRANSPOSE,
  PATTERN_COUNT,
  Subdivision,
  SwitchMode,
  TransportState,
} from "../types";
import { ControlID } from "../../../control/types";
import { ToolbarEvent } from "./panels/sequencer-toolbar";
import { PatternEvent } from "./panels/pattern-selector-panel";
import { StepData } from "./panels/step-grid-panel";
import { SynthChangeEvent } from "../../../types/events";
import type { Plugin } from "../../../core/types";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";
import {
  PatternClipboard,
  StepRange,
  normalizedRange,
} from "../../../components/common/grid/step-gestures";

import "./panels/sequencer-toolbar";
import "./panels/pattern-selector-panel";
import "./panels/step-grid-panel";

/** What Ctrl/Cmd+C puts on the device-kind clipboard: a selection's steps,
 * or a whole pattern (steps + length). Module-scoped, so a copy pastes
 * across pattern slots and across SEQUELS instances; feel travels. */
type SequelsClip =
  | { kind: "steps"; steps: StepData[] }
  | { kind: "pattern"; steps: StepData[]; length: number };

const stepClipboard = new PatternClipboard<SequelsClip>();

@customElement("sequencer-element")
export class SequencerElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  // Set by device-slot from the KB arming state: the computer keyboard only
  // addresses armed devices, transport/pattern shortcuts included.
  @property({ attribute: false })
  kbArmed = false;

  // Set by device-slot from the slot's SYNC flag: tempo follows the master.
  @property({ attribute: false })
  transportSynced = false;

  private get sequencer(): SequencerController {
    return this.plugin as SequencerController;
  }

  @state()
  private transport: number = TransportState.STOPPED;

  @state()
  private recording = false;

  @state()
  private recordFlash = false;

  @state()
  private dub = true;

  @state()
  private currentStep = -1;

  @state()
  private bpm = DEFAULT_CONFIG.bpm;

  @state()
  private swing = DEFAULT_CONFIG.swing;

  @state()
  private gate = DEFAULT_CONFIG.gate;

  @state()
  private subdivision: number = DEFAULT_CONFIG.subdivision;

  @state()
  private direction: number = DEFAULT_CONFIG.direction;

  @state()
  private loop = DEFAULT_CONFIG.loop;

  @state()
  private switchMode: number = DEFAULT_CONFIG.switchMode;

  @state()
  private steps = DEFAULT_PATTERN_STEPS;

  @state()
  private selectedNote = 60;

  @state()
  private selectedVelocity = 100;

  @state()
  private pattern: StepData[] = emptyPattern();

  @state()
  private selectedPattern = 0;

  @state()
  private bank = 0;

  @state()
  private filled: boolean[] = new Array(PATTERN_COUNT).fill(false);

  @state()
  private editCursor = -1;

  /** Slide-paint arm state for the step grid. */
  @state()
  private slideMode = false;

  @state()
  private chanceMode = false;

  @state()
  private human = DEFAULT_CONFIG.human;

  @state()
  private transpose = DEFAULT_CONFIG.transpose;

  // 7/16 by default: a dense Euclidean ratio that yields a musical pattern the
  // moment you hit GEN, rather than a sparse four-on-the-floor.
  @state()
  private pulses = 7;

  @state()
  private rotation = 0;

  // A touch of velocity humanize on by default so generated lines breathe.
  @state()
  private velocityRandom = 20;

  // Slide randomizer stays off by default: ties are dramatic and want a
  // legato monolog to actually glide, so it's opt-in.
  @state()
  private slideRandom = 0;

  @state()
  private metronome = DEFAULT_CONFIG.metronome;

  @state()
  private scale = 0;

  @state()
  private contour = 0;

  /** Selection anchor/head (grid indices); head < 0 = no selection. */
  @state()
  private selAnchor = -1;

  @state()
  private selHead = -1;

  private get selection(): StepRange | null {
    return this.selAnchor >= 0 && this.selHead >= 0
      ? normalizedRange(this.selAnchor, this.selHead)
      : null;
  }

  private readonly keys = new TransportKeys();
  private recordFlashTimer: ReturnType<typeof setTimeout> | null = null;

  private onPosition = (e: Event) => {
    this.currentStep = (e as CustomEvent).detail.step;
  };

  private onTransport = (e: Event) => {
    this.transport = (e as CustomEvent).detail.state;
    // Also covers transport changes we did not initiate — a preset load, or
    // the worklet self-stopping at the end of a non-looping sequence.
    this.syncCursor();
  };

  private onConfigChange = () => {
    this.syncConfig();
  };

  private onPatternChange = () => {
    this.syncPattern();
  };

  private onRecordState = (e: Event) => {
    this.recording = (e as CustomEvent).detail.recording;
    this.syncCursor();
  };

  private onCursor = () => {
    this.syncCursor();
  };

  private onRecordMode = (e: Event) => {
    this.dub = (e as CustomEvent).detail.mode === "overdub";
  };

  private onRecorded = (e: Event) => {
    const { index, note, velocity, slide } = (e as CustomEvent).detail;
    const next = [...this.pattern];
    next[index] = { note, velocity, slide: slide === true, chance: this.pattern[index]?.chance ?? 0 };
    this.pattern = next;
    // Mirror what was captured into the brush so the next manual step matches.
    this.selectedNote = note;
    this.selectedVelocity = velocity;
    this.refreshFilled();
    this.syncCursor();
    this.flashRecord();
  };

  /** Brief pulse on the REC button — confirms a note actually landed. */
  private flashRecord() {
    this.recordFlash = true;
    if (this.recordFlashTimer !== null) clearTimeout(this.recordFlashTimer);
    this.recordFlashTimer = setTimeout(() => {
      this.recordFlash = false;
      this.recordFlashTimer = null;
    }, 120);
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;

    this.sequencer.addEventListener("position", this.onPosition);
    this.sequencer.addEventListener("transport", this.onTransport);
    this.sequencer.addEventListener("config-change", this.onConfigChange);
    this.sequencer.addEventListener("pattern-change", this.onPatternChange);
    this.sequencer.addEventListener("record-state", this.onRecordState);
    this.sequencer.addEventListener("recorded", this.onRecorded);
    this.sequencer.addEventListener("cursor", this.onCursor);
    this.sequencer.addEventListener("record-mode", this.onRecordMode);

    this.syncConfig();
    this.syncPattern();
    this.dub = this.sequencer.recordMode === "overdub";

    this.keys.attach({
      togglePlayPause: () => this.togglePlayPause(),
      stop: () => this.stop(),
      selectSlot: (slot) => this.selectPattern(this.bank * BANK_SIZE + slot),
      selectBank: (bank) => this.selectBank(bank),
      toggleRecord: () => this.setRecording(!this.recording),
      clearPattern: () => this.clearPattern(),
      moveCursor: (delta) => this.moveCursor(delta),
      tieStep: () => this.tieStep(),
      restStep: () => this.restStep(),
      copyPattern: () => this.copyPattern(),
      pastePattern: () => this.pastePattern(),
      extendSelection: (delta) => this.extendSelection(delta),
      clearSelection: () => this.clearSelection(),
      rotatePattern: (delta) => this.sequencer.rotatePattern(delta),
      adjustVelocity: (delta) => this.adjustSelectedVelocity(delta),
    }, () => this.kbArmed);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.keys.detach();
    if (this.recordFlashTimer !== null) clearTimeout(this.recordFlashTimer);

    if (!this.plugin) return;
    this.sequencer.removeEventListener("position", this.onPosition);
    this.sequencer.removeEventListener("transport", this.onTransport);
    this.sequencer.removeEventListener("config-change", this.onConfigChange);
    this.sequencer.removeEventListener("pattern-change", this.onPatternChange);
    this.sequencer.removeEventListener("record-state", this.onRecordState);
    this.sequencer.removeEventListener("recorded", this.onRecorded);
    this.sequencer.removeEventListener("cursor", this.onCursor);
    this.sequencer.removeEventListener("record-mode", this.onRecordMode);
  }

  // --- Sync from controller ---

  private syncConfig() {
    const config = this.sequencer.getState().config;
    this.bpm = config.bpm;
    this.swing = config.swing;
    this.gate = config.gate;
    this.subdivision = config.subdivision;
    this.direction = config.direction;
    this.loop = config.loop;
    this.switchMode = config.switchMode;
    this.transpose = config.transpose;
    this.metronome = config.metronome;
    this.human = config.human;
    this.scale = this.sequencer.scale;
    this.contour = this.sequencer.contour;
    this.transport = this.sequencer.transportState;
  }

  /** Rebuilds the grid mirror from the shared buffer. */
  private syncPattern() {
    // A pattern switch drops the selection: its indices meant the old slot.
    if (this.sequencer.selectedPattern !== this.selectedPattern) this.clearSelection();
    this.selectedPattern = this.sequencer.selectedPattern;
    this.bank = this.sequencer.bank;
    this.steps = this.sequencer.getPatternSteps();
    this.pattern = this.sequencer.readPattern();
    this.refreshFilled();
    this.pulses = Math.min(this.pulses, this.steps);
    this.recording = this.sequencer.recording;
    this.syncCursor();
  }

  private refreshFilled() {
    const filled = new Array(PATTERN_COUNT);
    for (let i = 0; i < PATTERN_COUNT; i++) {
      filled[i] = this.sequencer.patternHasContent(i);
    }
    this.filled = filled;
  }

  private syncCursor() {
    this.editCursor = this.recording && !this.sequencer.isPlaying ? this.sequencer.editCursor : -1;
  }

  // --- Transport ---

  private togglePlayPause() {
    // SYNC on: the master transport owns start/stop (conditional-relevance
    // rule — the toolbar buttons are ghosted, and Space lands here too).
    if (this.transportSynced) return;
    this.audioContext.resume();
    this.sequencer.togglePlayPause();
    this.syncCursor();
  }

  private stop() {
    if (this.transportSynced) return;
    this.sequencer.stop();
    this.syncCursor();
  }

  // --- Patterns ---

  private selectPattern(index: number) {
    if (index < 0 || index >= PATTERN_COUNT) return;
    this.sequencer.selectPattern(index);
    this.syncPattern();
  }

  private selectBank(bank: number) {
    // The bank is a view: it changes which ten slots are on screen, and the
    // next digit press is what actually changes the playing pattern.
    this.sequencer.bank = bank;
    this.bank = this.sequencer.bank;
  }

  /** With a selection, CLEAR/Backspace empty just it; else the pattern. */
  private clearPattern() {
    const sel = this.selection;
    if (sel) {
      for (let i = sel.start; i <= sel.end; i++) this.sequencer.clearStep(i);
    } else {
      this.sequencer.clearPattern();
    }
    this.syncPattern();
  }

  /** Copy the selection's steps, else the whole pattern — feel included. */
  private copyPattern() {
    const sel = this.selection;
    if (sel) {
      // Read the controller, not the render mirror — the source of truth.
      const steps: StepData[] = [];
      for (let i = sel.start; i <= sel.end; i++) steps.push({ ...this.sequencer.getStep(i) });
      stepClipboard.set({ kind: "steps", steps });
    } else {
      stepClipboard.set({
        kind: "pattern",
        steps: this.sequencer.readPattern().map((s) => ({ ...s })),
        length: this.steps,
      });
    }
    this.requestUpdate();
  }

  /** A steps clip lands at the selection start (else the edit cursor, else
   * step 0); a pattern clip replaces the whole pattern, length included. */
  private pastePattern() {
    const clip = stepClipboard.get();
    if (!clip) return;
    if (clip.kind === "pattern") {
      this.sequencer.setPatternSteps(clip.length);
      clip.steps.forEach((s, i) => this.writeStep(i, s));
    } else {
      const at = this.selection?.start ?? (this.editCursor >= 0 ? this.editCursor : 0);
      clip.steps.forEach((s, i) => {
        if (at + i < MAX_STEPS) this.writeStep(at + i, s);
      });
    }
    this.syncPattern();
  }

  /** One pasted step, feel and all; an empty source step erases the target. */
  private writeStep(index: number, s: StepData) {
    if (s.note > 0) {
      this.sequencer.setStep(index, s.note, s.velocity, s.slide);
      this.sequencer.setChance(index, s.chance);
    } else {
      this.sequencer.clearStep(index);
    }
  }

  // --- Selection (Shift+drag/click on the grid, Shift+arrows on the keys) ---

  private extendSelection(delta: number) {
    if (this.selAnchor < 0) {
      this.selAnchor = this.editCursor >= 0 ? this.editCursor : 0;
    }
    const head = this.selHead >= 0 ? this.selHead : this.selAnchor;
    this.selHead = Math.max(0, Math.min(this.steps - 1, head + delta));
  }

  private clearSelection() {
    this.selAnchor = -1;
    this.selHead = -1;
  }

  /** ↑/↓: velocity of every selected step (Shift = fine — the U7 modifier). */
  private adjustSelectedVelocity(delta: number) {
    const sel = this.selection;
    if (!sel) return;
    for (let i = sel.start; i <= sel.end; i++) {
      const cur = this.sequencer.getStep(i);
      if (cur.note <= 0) continue;
      const velocity = Math.max(1, Math.min(127, cur.velocity + delta));
      this.sequencer.setStep(i, cur.note, velocity, cur.slide);
    }
    this.syncPattern();
  }

  private moveCursor(delta: number) {
    if (!this.recording || this.sequencer.isPlaying) return;
    this.sequencer.moveCursor(delta);
  }

  // Tie/rest are step-write gestures: gated exactly like the cursor keys.

  private tieStep() {
    if (!this.recording || this.sequencer.isPlaying) return;
    this.sequencer.tieStep();
  }

  private restStep() {
    if (!this.recording || this.sequencer.isPlaying) return;
    this.sequencer.restStep();
  }

  // --- Record ---

  private setRecording(on: boolean) {
    // device-slot owns the subscription now, filtered by the slot's IN channel
    // and DEVICE selectors — arming is just a flag on the controller.
    this.sequencer.recording = on;
  }

  render() {
    return html`
      <div class="sequencer-layout">
        <row-element label="Transport">
          <sequencer-toolbar
            .bpm=${this.bpm}
            .synced=${this.transportSynced}
            .subdivision=${this.subdivision}
            .transport=${this.transport}
            .recording=${this.recording}
            .recordFlash=${this.recordFlash}
            .dub=${this.dub}
            .direction=${this.direction}
            .loop=${this.loop}
            .transpose=${this.transpose}
            .metronome=${this.metronome}
            .hasClipboard=${stepClipboard.has}
            @change=${this.onToolbarChange}
          ></sequencer-toolbar>
        </row-element>
        <row-element label="Patterns">
          <pattern-selector-panel
            .bank=${this.bank}
            .selectedPattern=${this.selectedPattern}
            .switchMode=${this.switchMode}
            .filled=${this.filled}
            .pulses=${this.pulses}
            .steps=${this.steps}
            .scale=${this.scale}
            .contour=${this.contour}
            .rotation=${this.rotation}
            .velocityRandom=${this.velocityRandom}
            .slideRandom=${this.slideRandom}
            @change=${this.onPatternSelectorChange}
          ></pattern-selector-panel>
        </row-element>
        <row-element label="Pattern">
          <div class="pattern-section">
          <div class="pattern-header">
            <div class="pattern-controls">
              <div class="lcd-control">
                <label class="ctrl-label">STEPS</label>
                <div class="lcd-row">
                  <button class="inc-btn" @click=${() => this.setSteps(Math.max(1, this.steps - 1))}>-</button>
                  <lcd-element .text=${String(this.steps)}></lcd-element>
                  <button class="inc-btn" @click=${() => this.setSteps(Math.min(MAX_STEPS, this.steps + 1))}>+</button>
                </div>
              </div>
              <control-learn-wrapper .controlID=${ControlID.SEQ_SWING}>
                <knob-element
                  .value=${this.swing}
                  .range=${{ min: 0, max: 100 }}
                  .step=${1}
                  .label=${"SWING"}
                  .defaultValue=${DEFAULT_CONFIG.swing}
                  label-position="left"
                  @change=${(e: CustomEvent) => this.setSwing(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
              <control-learn-wrapper .controlID=${ControlID.SEQ_GATE}>
                <knob-element
                  .value=${this.gate}
                  .range=${{ min: 5, max: 100 }}
                  .step=${1}
                  .label=${"GATE"}
                  .defaultValue=${DEFAULT_CONFIG.gate}
                  label-position="left"
                  @change=${(e: CustomEvent) => this.setGate(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
              <control-learn-wrapper .controlID=${ControlID.SEQ_HUMAN}>
                <knob-element
                  .value=${this.human}
                  .range=${{ min: 0, max: 100 }}
                  .step=${1}
                  .label=${"HUMAN"}
                  .defaultValue=${DEFAULT_CONFIG.human}
                  label-position="left"
                  title="Micro-timing: every step lands a touch early or late"
                  @change=${(e: CustomEvent) => this.setHuman(e.detail.value)}
                ></knob-element>
              </control-learn-wrapper>
            </div>
          </div>
          <step-grid-panel
            .steps=${this.steps}
            .currentStep=${this.currentStep}
            .pattern=${this.pattern}
            .selectedNote=${this.selectedNote}
            .selectedVelocity=${this.selectedVelocity}
            .editCursor=${this.editCursor}
            .slideMode=${this.slideMode}
            .chanceMode=${this.chanceMode}
            .selection=${this.selection}
            @step-toggle=${this.onStepToggle}
            @step-slide=${this.onStepSlide}
            @step-chance=${this.onStepChance}
            @step-press=${this.onStepPress}
            @step-sweep=${this.onStepSweep}
            @step-velocity=${this.onStepVelocity}
            @pattern-rotate=${(e: CustomEvent) => this.sequencer.rotatePattern(e.detail.delta)}
            @slide-mode=${this.onSlideMode}
            @chance-mode=${this.onChanceMode}
            @note-select=${this.onNoteSelect}
            @velocity-select=${this.onVelocitySelect}
          ></step-grid-panel>
        </div>
        </row-element>
      </div>
    `;
  }

  private onToolbarChange(e: SynthChangeEvent<ToolbarEvent>) {
    const { type, value } = e.detail;
    switch (type) {
      case ToolbarEvent.PLAY_PAUSE:
        this.togglePlayPause();
        break;
      case ToolbarEvent.STOP:
        this.stop();
        break;
      case ToolbarEvent.RECORD:
        this.setRecording((value as number) === 1);
        break;
      case ToolbarEvent.RECORD_MODE:
        this.sequencer.recordMode = (value as number) === 1 ? "overdub" : "replace";
        break;
      case ToolbarEvent.BPM:
        this.bpm = value as number;
        this.sequencer.setBpm(this.bpm);
        break;
      case ToolbarEvent.SUBDIVISION:
        this.subdivision = value as number;
        this.sequencer.setSubdivision(this.subdivision as Subdivision);
        break;
      case ToolbarEvent.DIRECTION:
        this.direction = value as number;
        this.sequencer.setDirection(this.direction as Direction);
        break;
      case ToolbarEvent.LOOP:
        this.loop = (value as number) === 1;
        this.sequencer.setLoop(this.loop);
        break;
      case ToolbarEvent.METRONOME:
        this.metronome = (value as number) === 1;
        this.sequencer.setMetronome(this.metronome);
        break;
      case ToolbarEvent.COPY:
        this.copyPattern();
        break;
      case ToolbarEvent.PASTE:
        this.pastePattern();
        break;
      case ToolbarEvent.CLEAR:
        this.clearPattern();
        break;
      case ToolbarEvent.TRANSPOSE:
        this.transpose = Math.max(-MAX_TRANSPOSE, Math.min(MAX_TRANSPOSE, value as number));
        this.sequencer.setTranspose(this.transpose);
        break;
    }
  }

  private onPatternSelectorChange(e: SynthChangeEvent<PatternEvent>) {
    const { type, value } = e.detail;
    switch (type) {
      case PatternEvent.SELECT_SLOT:
        this.selectPattern(this.bank * BANK_SIZE + (value as number));
        break;
      case PatternEvent.SELECT_BANK:
        this.selectBank(value as number);
        break;
      case PatternEvent.SWITCH_MODE:
        this.switchMode = value as number;
        this.sequencer.setSwitchMode(this.switchMode as SwitchMode);
        break;
      case PatternEvent.PULSES:
        this.pulses = Math.max(0, Math.min(this.steps, value as number));
        break;
      case PatternEvent.GENERATE:
        this.sequencer.generateEuclidean(this.pulses, this.selectedNote, this.selectedVelocity, this.rotation, this.velocityRandom, this.slideRandom);
        this.syncPattern();
        break;
      case PatternEvent.SCALE:
        this.sequencer.scale = value as number;
        this.scale = this.sequencer.scale;
        break;
      case PatternEvent.CONTOUR:
        this.sequencer.contour = value as number;
        this.contour = this.sequencer.contour;
        break;
      case PatternEvent.ROTATION:
        this.rotation = value as number;
        break;
      case PatternEvent.VELOCITY_RANDOM:
        this.velocityRandom = Math.max(0, Math.min(100, value as number));
        break;
      case PatternEvent.SLIDE_RANDOM:
        this.slideRandom = Math.max(0, Math.min(100, value as number));
        break;
    }
  }

  private setSteps(value: number) {
    this.steps = value;
    this.sequencer.setPatternSteps(value);
  }

  private setSwing(value: number) {
    this.swing = value;
    this.sequencer.setSwing(this.swing);
  }

  private setGate(value: number) {
    this.gate = value;
    this.sequencer.setGate(this.gate);
  }

  private onStepToggle(e: CustomEvent) {
    const { index, note, velocity, action, slide } = e.detail;
    const withSlide = slide === true;
    const newPattern = [...this.pattern];
    if (action === "off") {
      this.sequencer.clearStep(index);
      newPattern[index] = { note: 0, velocity: 0, slide: false, chance: 0 };
    } else {
      // A fresh paint is a fresh step: feel resets with the rest of it
      // (clearStep in the buffer sheds the chance byte; setStep repaints).
      this.sequencer.setStep(index, note, velocity, withSlide);
      newPattern[index] = { note, velocity, slide: withSlide, chance: this.pattern[index]?.chance ?? 0 };
    }
    this.pattern = newPattern;
    this.refreshFilled();
  }

  /** A press re-anchors; Shift makes it a selection at once (click-extend). */
  private onStepPress(e: CustomEvent) {
    const { index, select } = e.detail;
    if (select) {
      if (this.selAnchor < 0) this.selAnchor = index;
      this.selHead = index;
    } else {
      this.selAnchor = index;
      this.selHead = -1;
    }
  }

  private onStepSweep(e: CustomEvent) {
    this.selHead = e.detail.index;
  }

  /** Live velocity drag on a pad: write-through, note and slide untouched. */
  private onStepVelocity(e: CustomEvent) {
    const { index, velocity } = e.detail;
    const cur = this.sequencer.getStep(index);
    if (cur.note <= 0) return;
    this.sequencer.setStep(index, cur.note, velocity, cur.slide);
    const newPattern = [...this.pattern];
    newPattern[index] = { ...cur, velocity };
    this.pattern = newPattern;
  }

  private onStepSlide(e: CustomEvent) {
    const { index, slide } = e.detail;
    this.sequencer.setSlide(index, slide);
    const newPattern = [...this.pattern];
    const step = newPattern[index];
    if (step) newPattern[index] = { ...step, slide };
    this.pattern = newPattern;
  }

  private onStepChance(e: CustomEvent) {
    const { index, chance } = e.detail;
    this.sequencer.setChance(index, chance);
    const newPattern = [...this.pattern];
    const step = newPattern[index];
    if (step) newPattern[index] = { ...step, chance };
    this.pattern = newPattern;
  }

  private onSlideMode(e: CustomEvent) {
    this.slideMode = e.detail.slideMode === true;
    if (this.slideMode) this.chanceMode = false;
  }

  private onChanceMode(e: CustomEvent) {
    this.chanceMode = e.detail.chanceMode === true;
    if (this.chanceMode) this.slideMode = false;
  }

  private setHuman(value: number) {
    this.human = value;
    this.sequencer.setHuman(this.human);
  }

  private onNoteSelect(e: CustomEvent) {
    this.selectedNote = e.detail.note;
  }

  private onVelocitySelect(e: CustomEvent) {
    this.selectedVelocity = e.detail.velocity;
  }

  static get styles() {
    return [pressableStyles, css`
      :host {
        display: block;
        width: 100%;
        --knob-size: var(--control-size-sm);
        --control-label-color: var(--light-secondary);
      }

      .sequencer-layout {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        width: 100%;
        background-color: var(--main-panel-color);
        border-radius: 0 0 0.5rem 0.5rem;
        padding: 1em;
        box-sizing: border-box;
      }

      .pattern-section {
        display: flex;
        flex-direction: column;
        gap: 0.5em;
        background: var(--seq-steps-panel-color, var(--sequencer-panel-color));
        border-radius: 0.4rem;
        padding: 0.8em 1em;
      }

      .pattern-header {
        display: flex;
        align-items: center;
        gap: 0.8em;
      }

      .pattern-controls {
        display: flex;
        align-items: center;
        gap: 0.8em;
      }

      .lcd-control {
        display: flex;
        align-items: center;
        gap: 0.4em;
      }

      .ctrl-label {
        font-size: var(--control-label-font-size);
        color: var(--light-secondary);
      }

      .lcd-row {
        display: flex;
        align-items: center;
        gap: 0.2em;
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
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }

      .inc-btn:hover {
        background: var(--medium);
      }

    `];
  }
}

function emptyPattern(): StepData[] {
  return Array.from({ length: MAX_STEPS }, () => ({ note: 0, velocity: 0, slide: false, chance: 0 }));
}
