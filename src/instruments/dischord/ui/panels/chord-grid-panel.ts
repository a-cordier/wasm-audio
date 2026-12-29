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
import { html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { SynthPanel } from "../../../../components/common/synth-panel";
import { ChordStepData } from "../../pattern-buffer";
import { chordLabel, QUALITY_NAMES, QUALITY_TAGS } from "../../chords";
import { Quality } from "../../types";
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";
import {
  StepRange,
  capturePointer,
  classifyDrag,
  dragVelocity,
  inRange,
} from "../../../../components/common/grid/step-gestures";

export interface ChordBrush {
  degree: number;
  octave: number;
  velocity: number;
  quality: Quality;
}

/** The CHANCE brush walks these (0 = always): each click steps one down. */
const CHANCE_CYCLE = [0, 75, 50, 25];
function nextChance(current: number): number {
  const i = CHANCE_CYCLE.indexOf(current);
  return CHANCE_CYCLE[(i + 1) % CHANCE_CYCLE.length] ?? 0;
}

/**
 * The chord step canvas. A cell shows its scale degree (the device's whole
 * vocabulary: a step IS a degree), with the quality tag beside it when the
 * step escapes the diatonic default, a small octave mark when shifted, and
 * the folded-corner tie mark shared with sequels' slide.
 */
@customElement("chord-grid-panel")
export class ChordGridPanel extends SynthPanel {
  @property({ type: Number })
  steps = 16;

  @property({ type: Number })
  currentStep = -1;

  /** Step-record edit cursor (-1 = hidden: not armed, or playing). */
  @property({ type: Number })
  editCursor = -1;

  /** Step flashing after an approximated take (-1 = none): the chord fell
   * outside the scale/vocabulary and landed on the nearest fit. */
  @property({ type: Number })
  missStep = -1;

  @property({ type: Array })
  pattern: ChordStepData[] = [];

  /** The paint brush: what a click lays down on an empty step. */
  @property({ attribute: false })
  brush: ChordBrush = { degree: 1, octave: 0, velocity: 100, quality: Quality.DIATONIC };

  /** When on, clicking a step paints/toggles its tie instead of the chord. */
  @property({ type: Boolean })
  tieMode = false;

  /** When on, clicking an active step cycles its fire probability. */
  @property({ type: Boolean })
  chanceMode = false;

  /** Harmony context, only for the hover tooltip's chord name. */
  @property({ type: Number })
  keyRoot = 0;

  @property({ type: Number })
  scale = 0;

  @property({ type: Number })
  voices = 3;

  /** The selected step range (element-owned; Shift+drag/click/arrows). */
  @property({ attribute: false })
  selection: StepRange | null = null;

  /** A velocity drag is in flight: the grid wears the ns-resize cursor so
   * the hand sees the vertical-drag grammar it is in (U9). */
  @state()
  private velDragging = false;

  /** Live readout while a velocity drag is in flight (U7's bubble idiom). */
  @state()
  private bubble: { x: number; y: number; text: string } | null = null;

  private gesture: {
    index: number;
    x: number;
    y: number;
    select: boolean;
    mode: "none" | "velocity" | "inert";
    startVelocity: number;
    rect: DOMRect;
  } | null = null;

  private onWindowUp = () => {
    const g = this.gesture;
    this.gesture = null;
    this.bubble = null;
    this.velDragging = false;
    if (!g || g.select || g.mode !== "none") return;
    // The press never became a drag: it is the plain click it always was.
    this.onStepClick(g.index);
  };

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointerup", this.onWindowUp);
    window.addEventListener("pointercancel", this.onWindowUp);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("pointerup", this.onWindowUp);
    window.removeEventListener("pointercancel", this.onWindowUp);
  }

  render() {
    return html`
      <div class="grid-container">
        <div
          class=${classMap({
            "step-grid": true,
            "tie-paint": this.tieMode || this.chanceMode,
            "vel-drag": this.velDragging,
          })}
          @pointermove=${this.onGridMove}
        >
          ${Array.from({ length: this.steps }, (_, i) => this.renderStep(i))}
        </div>
        ${this.bubble
          ? html`<div class="value-bubble" style="left: ${this.bubble.x}px; top: ${this.bubble.y}px">${this.bubble.text}</div>`
          : nothing}
        <div class="brush-bar">
          <button
            class=${classMap({ "note-btn": true, "tie-btn": true, active: this.tieMode })}
            title="Tie brush: empty steps get a chord that holds into the next step; existing steps toggle the tie (common tones sustain)"
            @click=${this.toggleTieMode}
          >
            TIE
          </button>
          <button
            class=${classMap({ "note-btn": true, "tie-btn": true, active: this.chanceMode })}
            title="Chance brush: clicking an active step cycles its odds of firing (100 → 75 → 50 → 25)"
            @click=${this.toggleChanceMode}
          >
            CHANCE
          </button>
          ${this.brushStepper("DEG", String(this.brush.degree), (d) => this.adjustBrush({ degree: wrap(this.brush.degree - 1 + d, 7) + 1 }))}
          ${this.brushStepper("OCT", octaveLabel(this.brush.octave), (d) => this.adjustBrush({ octave: clamp(this.brush.octave + d, -2, 2) }))}
          ${this.brushStepper("QUAL", QUALITY_NAMES[this.brush.quality], (d) => this.adjustBrush({ quality: wrap(this.brush.quality + d, QUALITY_NAMES.length) as Quality }))}
          <div class="brush-group">
            <label class="brush-label">VEL</label>
            <div class="note-controls">
              <button class="note-btn" @click=${() => this.adjustBrush({ velocity: clamp(this.brush.velocity - 10, 1, 127) })}>-10</button>
              <button class="note-btn" @click=${() => this.adjustBrush({ velocity: clamp(this.brush.velocity - 1, 1, 127) })}>-</button>
              <lcd-element .text=${String(this.brush.velocity)}></lcd-element>
              <button class="note-btn" @click=${() => this.adjustBrush({ velocity: clamp(this.brush.velocity + 1, 1, 127) })}>+</button>
              <button class="note-btn" @click=${() => this.adjustBrush({ velocity: clamp(this.brush.velocity + 10, 1, 127) })}>+10</button>
            </div>
          </div>
          <div class="brush-group">
            <label class="brush-label">ROT</label>
            <div class="note-controls">
              <button class="note-btn" title="Rotate the pattern one step left (wraps)" @click=${() => this.emit("pattern-rotate", { delta: -1 })}>◀</button>
              <button class="note-btn" title="Rotate the pattern one step right (wraps)" @click=${() => this.emit("pattern-rotate", { delta: 1 })}>▶</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // --- The U8 gesture pack: Shift+drag selects, vertical drag = velocity,
  // --- a plain press that never crosses the slop stays the brush click.

  private onStepDown(e: PointerEvent, index: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    capturePointer(e.currentTarget as HTMLElement, e);
    const rect = (this.shadowRoot!.querySelector(".grid-container") as HTMLElement).getBoundingClientRect();
    const step = this.pattern[index];
    this.gesture = {
      index,
      x: e.clientX,
      y: e.clientY,
      select: e.shiftKey,
      mode: "none",
      startVelocity: step && step.degree > 0 ? step.velocity : this.brush.velocity,
      rect,
    };
    this.emit("step-press", { index, select: e.shiftKey });
  }

  private onGridMove = (e: PointerEvent) => {
    const g = this.gesture;
    if (!g || (e.buttons & 1) === 0) return;

    if (g.select) {
      const hit = this.shadowRoot?.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (hit?.dataset.index !== undefined) {
        this.emit("step-sweep", { index: Number(hit.dataset.index) });
      }
      return;
    }

    if (g.mode === "none") {
      const axis = classifyDrag(e.clientX - g.x, e.clientY - g.y);
      if (axis === "vertical") {
        g.mode = "velocity";
        this.velDragging = true;
        const step = this.pattern[g.index];
        if (!step || step.degree <= 0) {
          // An empty pad under a velocity drag gets the brush chord first,
          // then rides the drag — paint and ride in one gesture.
          this.emit("step-toggle", { index: g.index, ...this.brush, action: "on", tie: this.tieMode });
        }
      } else if (axis === "horizontal") {
        g.mode = "inert";
      }
    }

    if (g.mode === "velocity") {
      const velocity = dragVelocity(g.startVelocity, g.y, e.clientY, e.shiftKey);
      this.emit("step-velocity", { index: g.index, velocity });
      this.bubble = {
        x: e.clientX - g.rect.left,
        y: e.clientY - g.rect.top - 18,
        text: `VEL ${velocity}`,
      };
    }
  };

  private emit(type: string, detail: object) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private brushStepper(label: string, value: string, adjust: (delta: number) => void) {
    return html`
      <div class="brush-group">
        <label class="brush-label">${label}</label>
        <div class="note-controls">
          <button class="note-btn" @click=${() => adjust(-1)}>-</button>
          <lcd-element .text=${value}></lcd-element>
          <button class="note-btn" @click=${() => adjust(1)}>+</button>
        </div>
      </div>
    `;
  }

  private renderStep(index: number) {
    const step = this.pattern[index] ?? { degree: 0, octave: 0, velocity: 0, tie: false, quality: 0, chance: 0 };
    const active = step.degree > 0;
    const isPlayhead = index === this.currentStep;
    const isBeat = index % 4 === 0;
    const chance = active ? step.chance : 0;

    // The vel-shade eye toggle (U9): each active pad carries its velocity
    // as a color-mix percentage; inert until :root sets --vel-shade to 1.
    const velMix = active ? `--step-vel-mix: ${30 + Math.round((step.velocity / 127) * 70)}%` : nothing;
    return html`
      <button
        data-index=${index}
        style=${velMix}
        class=${classMap({
          step: true,
          active,
          "chance-75": chance === 75,
          "chance-50": chance === 50,
          "chance-25": chance > 0 && chance <= 25,
          playhead: isPlayhead,
          beat: isBeat,
          cursor: index === this.editCursor,
          miss: index === this.missStep,
          selected: inRange(this.selection, index),
        })}
        @pointerdown=${(e: PointerEvent) => this.onStepDown(e, index)}
        title=${active
          ? `${chordLabel(step.degree, step.octave, step.quality, this.keyRoot, this.scale, this.voices)} · v${step.velocity}${step.tie ? " (tie)" : ""}${chance > 0 ? ` · ${chance}%` : ""}`
          : ""}
      >
        ${active && step.octave !== 0 ? html`<span class="oct-mark">${octaveLabel(step.octave)}</span>` : nothing}
        ${active
          ? html`<span class="step-degree">${step.degree}<span class="qual-tag">${QUALITY_TAGS[step.quality] ?? ""}</span></span>`
          : nothing}
        ${active && step.tie ? html`<span class="tie-mark"></span>` : nothing}
      </button>
    `;
  }

  private toggleTieMode() {
    this.dispatchEvent(
      new CustomEvent("tie-mode", {
        detail: { tieMode: !this.tieMode },
        bubbles: true,
        composed: true,
      })
    );
  }

  private toggleChanceMode() {
    this.dispatchEvent(
      new CustomEvent("chance-mode", {
        detail: { chanceMode: !this.chanceMode },
        bubbles: true,
        composed: true,
      })
    );
  }

  private onStepClick(index: number) {
    const step = this.pattern[index] ?? { degree: 0, octave: 0, velocity: 0, tie: false, quality: 0, chance: 0 };
    const active = step.degree > 0;
    const b = this.brush;

    // Chance is a per-step property, so the brush only cycles EXISTING steps.
    if (this.chanceMode) {
      if (!active) return;
      this.dispatchEvent(
        new CustomEvent("step-chance", {
          detail: { index, chance: nextChance(step.chance) },
          bubbles: true,
          composed: true,
        })
      );
      return;
    }

    // Tie is a brush modifier, not a separate mode: on an empty step it lays
    // the brush chord already tied (paint a held chord on the fly); on an
    // existing step it toggles the tie, leaving the chord alone.
    if (this.tieMode) {
      if (active) {
        this.dispatchEvent(
          new CustomEvent("step-tie", {
            detail: { index, tie: !step.tie },
            bubbles: true,
            composed: true,
          })
        );
      } else {
        this.dispatchEvent(
          new CustomEvent("step-toggle", {
            detail: { index, ...b, action: "on", tie: true },
            bubbles: true,
            composed: true,
          })
        );
      }
      return;
    }

    const sameAsBrush =
      active && step.degree === b.degree && step.octave === b.octave && step.quality === b.quality;

    this.dispatchEvent(
      new CustomEvent("step-toggle", {
        detail: { index, ...b, action: sameAsBrush ? "off" : "on" },
        bubbles: true,
        composed: true,
      })
    );
  }

  private adjustBrush(patch: Partial<ChordBrush>) {
    this.dispatchEvent(
      new CustomEvent("brush-change", {
        detail: { ...this.brush, ...patch },
        bubbles: true,
        composed: true,
      })
    );
  }

  static get styles() {
    return [pressableStyles, css`
      :host {
        display: block;
        --control-label-color: var(--light-secondary);
        container-type: inline-size;
      }

      .grid-container {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        width: 100%;
        gap: 0.4em;
        padding: 0.25em;
      }

      /* Always 16 columns so a step keeps the same size whatever the pattern
         length: a short pattern fills fewer cells, a long one wraps onto
         further rows of 16. */
      .step-grid {
        display: grid;
        grid-template-columns: repeat(16, 1fr);
        gap: 3px;
        width: 100%;
        touch-action: none;
        user-select: none;
      }

      .step {
        position: relative;
        aspect-ratio: 1;
        min-width: 20px;
        min-height: 20px;
        border: 1px solid var(--light-secondary);
        border-radius: 3px;
        background: var(--dark-secondary);
        cursor: pointer;
        transition: background 0.1s, box-shadow 0.1s;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }

      /* Tie paint mode: hint that clicks tie steps rather than toggle them. */
      .step-grid.tie-paint .step {
        cursor: crosshair;
      }

      /* A velocity drag is in flight: the whole grid speaks the vertical
         drag (U9's drag-cursor rule). */
      .step-grid.vel-drag .step {
        cursor: ns-resize;
      }

      /* The tie shows as a folded corner in the bottom-right, its diagonal
         rising toward the next step — the same mark as sequels' slide. */
      .tie-mark {
        position: absolute;
        right: 0;
        bottom: 0;
        width: 10px;
        height: 10px;
        background: var(--darker);
        clip-path: polygon(100% 0, 100% 100%, 0 100%);
        border-bottom-right-radius: 3px;
        pointer-events: none;
      }

      .step.beat {
        border-color: var(--lighter);
      }

      /* Velocity -> brightness is an eye decision (U9), parked behind the
         :root --vel-shade switch (the __setVelShade dev handle): OFF, the
         pad is flat lit and chance owns the fade; ON, depth = velocity
         (the rudiment idiom) and chance moves to opacity. */
      .step.active {
        --pad-mix: calc(100% - var(--vel-shade, 0) * (100% - var(--step-vel-mix, 100%)));
        background: color-mix(in srgb, var(--dischord-accent) var(--pad-mix, 100%), var(--dark-secondary));
        border-color: var(--dischord-accent);
      }

      /* Probability tiers fade the pad: the dimmer the cell, the less likely
         the chord. The border keeps full strength so the step stays findable. */
      .step.active.chance-75 {
        background: color-mix(in srgb, var(--dischord-accent)
          calc((1 - var(--vel-shade, 0)) * 70% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.25);
      }

      .step.active.chance-50 {
        background: color-mix(in srgb, var(--dischord-accent)
          calc((1 - var(--vel-shade, 0)) * 45% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.5);
      }

      .step.active.chance-25 {
        background: color-mix(in srgb, var(--dischord-accent)
          calc((1 - var(--vel-shade, 0)) * 25% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.7);
      }

      .step.playhead {
        box-shadow: 0 0 6px 2px var(--dischord-accent);
        border-color: var(--lighter);
      }

      .step.playhead:not(.active) {
        background: color-mix(in srgb, var(--dischord-accent) 30%, transparent);
      }

      /* The selection: an inset ring in the selection hue (its own token —
         apart from the lit state, learn and every accent), with a veil fill
         where the pad is empty. Playhead glow stacks on top. */
      .step.selected {
        box-shadow: inset 0 0 0 2px var(--grid-selection-color);
        border-color: var(--grid-selection-color);
      }

      .step.selected:not(.active) {
        background: var(--grid-selection-veil);
      }

      .step.playhead.selected {
        box-shadow: 0 0 6px 2px var(--dischord-accent), inset 0 0 0 2px var(--grid-selection-color);
      }

      /* The velocity drag's live readout — U7's touch-only bubble, grid-sized. */
      .value-bubble {
        position: absolute;
        z-index: 30;
        transform: translate(-50%, -100%);
        background: var(--lcd-screen-background);
        color: var(--lcd-text-color);
        border: 1px solid var(--lcd-screen-border-color);
        border-radius: 2px;
        padding: calc(1px * var(--density)) calc(4px * var(--density));
        font-family: "Space Mono", monospace;
        font-size: calc(9px * var(--density));
        line-height: 1.4;
        white-space: nowrap;
        pointer-events: none;
      }

      /* Step-record cursor: where the next captured chord lands. */
      .step.cursor {
        outline: 1px dashed var(--dischord-accent);
        outline-offset: 2px;
      }

      /* An approximated take (outside the scale/vocabulary) flashes its
         landing step — no red in the theme tokens, capture brings its own. */
      .step.miss {
        border-color: var(--dischord-miss-color);
        box-shadow: 0 0 6px 2px var(--dischord-miss-color);
      }

      .step-degree {
        font-size: 0.7em;
        font-weight: bold;
        color: var(--darker);
        pointer-events: none;
        line-height: 1;
        text-align: center;
        user-select: none;
      }

      .qual-tag {
        font-size: 0.7em;
        font-weight: bold;
        vertical-align: super;
      }

      .oct-mark {
        position: absolute;
        top: 1px;
        left: 2px;
        font-size: 0.45em;
        font-weight: bold;
        color: var(--darker);
        pointer-events: none;
        user-select: none;
      }

      .brush-bar {
        display: flex;
        align-items: center;
        gap: 1.2em;
        width: 100%;
        justify-content: center;
        flex-wrap: wrap;
      }

      .brush-group {
        display: flex;
        align-items: center;
        gap: 0.4em;
      }

      .brush-label {
        color: var(--light-secondary);
        font-size: 0.7em;
        font-weight: bold;
        min-width: 2em;
      }

      .note-controls {
        display: flex;
        align-items: center;
        gap: 0.3em;
        --lcd-screen-width: 3.2em;
      }

      .note-btn {
        padding: 0.2em 0.5em;
        border: 1px solid var(--light-secondary);
        border-radius: 3px;
        background: var(--dark-secondary);
        color: var(--lighter);
        font-size: 0.75em;
        cursor: pointer;
        transition: background var(--ui-transition-time);
      }

      .note-btn:hover {
        background: var(--medium);
      }

      /* Tie paint toggle — reads as armed when active, like the brush it is. */
      .tie-btn {
        font-weight: bold;
        letter-spacing: 0.05em;
      }

      .tie-btn.active {
        background: var(--dischord-accent);
        border-color: var(--dischord-accent);
        color: var(--darker);
      }

      @container (max-width: 20em) {
        .step-grid {
          grid-template-columns: repeat(8, 1fr);
        }
      }

      @container (max-width: 10em) {
        .step-grid {
          grid-template-columns: repeat(4, 1fr);
        }
      }
    `];
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrap(v: number, n: number): number {
  return ((v % n) + n) % n;
}

function octaveLabel(octave: number): string {
  return octave > 0 ? `+${octave}` : String(octave);
}
