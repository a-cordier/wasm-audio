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
import { pressableStyles } from "../../../../components/common/controls/pressable-styles";
import {
  StepRange,
  capturePointer,
  classifyDrag,
  dragVelocity,
  inRange,
} from "../../../../components/common/grid/step-gestures";

export const enum StepGridEvent {
  TOGGLE_STEP = "toggle-step",
  SET_NOTE = "set-note",
}

export interface StepData {
  note: number;
  velocity: number;
  slide: boolean;
  /** Fire probability in percent, 1..100; 0 = always fires. */
  chance: number;
}

/** The CHANCE brush walks these (0 = always): each click steps one down. */
const CHANCE_CYCLE = [0, 75, 50, 25];
export function nextChance(current: number): number {
  const i = CHANCE_CYCLE.indexOf(current);
  return CHANCE_CYCLE[(i + 1) % CHANCE_CYCLE.length] ?? 0;
}

/** A press-in-flight: what it becomes depends on how the pointer moves. */
interface StepGesture {
  index: number;
  x: number;
  y: number;
  /** Shift held at the press: the gesture is a selection sweep. */
  select: boolean;
  /** "none" until the slop is crossed, then locked to one meaning. */
  mode: "none" | "velocity" | "inert";
  /** Velocity at the press (brush velocity on a pad painted by the drag). */
  startVelocity: number;
  /** Grid-container rect at the press, for the readout bubble's position. */
  rect: DOMRect;
}

@customElement("step-grid-panel")
export class StepGridPanel extends SynthPanel {
  @property({ type: Number })
  steps = 16;

  @property({ type: Number })
  currentStep = -1;

  @property({ type: Array })
  pattern: StepData[] = [];

  @property({ type: Number })
  selectedNote = 60;

  @property({ type: Number })
  selectedVelocity = 100;

  /** Step-record write position; -1 hides the cursor. */
  @property({ type: Number })
  editCursor = -1;

  /** When on, clicking a step paints its slide tie instead of toggling it. */
  @property({ type: Boolean })
  slideMode = false;

  /** When on, clicking an active step cycles its fire probability. */
  @property({ type: Boolean })
  chanceMode = false;

  /** The selected step range (element-owned; Shift+drag/click/arrows). */
  @property({ attribute: false })
  selection: StepRange | null = null;

  /** Live readout while a velocity drag is in flight (U7's bubble idiom). */
  @state()
  private bubble: { x: number; y: number; text: string } | null = null;

  /** A velocity drag is in flight: the grid wears the ns-resize cursor so
   * the hand sees the vertical-drag grammar it is in (U9). */
  @state()
  private velDragging = false;

  private gesture: StepGesture | null = null;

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
            "slide-paint": this.slideMode || this.chanceMode,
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
            class=${classMap({ "note-btn": true, "slide-btn": true, active: this.slideMode })}
            title="Slide brush: empty steps get a note that slides; existing steps toggle the tie (glides on a legato monolog)"
            @click=${this.toggleSlideMode}
          >
            SLIDE
          </button>
          <button
            class=${classMap({ "note-btn": true, "slide-btn": true, active: this.chanceMode })}
            title="Chance brush: clicking an active step cycles its odds of firing (100 → 75 → 50 → 25)"
            @click=${this.toggleChanceMode}
          >
            CHANCE
          </button>
          <div class="brush-group">
            <label class="brush-label">NOTE</label>
            <div class="note-controls">
              <button class="note-btn" @click=${() => this.adjustNote(-12)}>-12</button>
              <button class="note-btn" @click=${() => this.adjustNote(-1)}>-</button>
              <lcd-element .text=${this.noteName(this.selectedNote)}></lcd-element>
              <button class="note-btn" @click=${() => this.adjustNote(1)}>+</button>
              <button class="note-btn" @click=${() => this.adjustNote(12)}>+12</button>
            </div>
          </div>
          <div class="brush-group">
            <label class="brush-label">VEL</label>
            <div class="note-controls">
              <button class="note-btn" @click=${() => this.adjustVelocity(-10)}>-10</button>
              <button class="note-btn" @click=${() => this.adjustVelocity(-1)}>-</button>
              <lcd-element .text=${String(this.selectedVelocity)}></lcd-element>
              <button class="note-btn" @click=${() => this.adjustVelocity(1)}>+</button>
              <button class="note-btn" @click=${() => this.adjustVelocity(10)}>+10</button>
            </div>
          </div>
          <div class="brush-group">
            <label class="brush-label">ROT</label>
            <div class="note-controls">
              <button class="note-btn" title="Rotate the pattern one step left (wraps)" @click=${() => this.emitRotate(-1)}>◀</button>
              <button class="note-btn" title="Rotate the pattern one step right (wraps)" @click=${() => this.emitRotate(1)}>▶</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderStep(index: number) {
    const step = this.pattern[index] ?? { note: 0, velocity: 0, slide: false, chance: 0 };
    const active = step.note > 0;
    const isPlayhead = index === this.currentStep;
    const isBeat = index % 4 === 0;
    const isCursor = index === this.editCursor;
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
          slide: active && step.slide,
          "chance-75": chance === 75,
          "chance-50": chance === 50,
          "chance-25": chance > 0 && chance <= 25,
          playhead: isPlayhead,
          cursor: isCursor,
          beat: isBeat,
          selected: inRange(this.selection, index),
        })}
        @pointerdown=${(e: PointerEvent) => this.onStepDown(e, index)}
        title=${active
          ? `${this.noteName(step.note)} · v${step.velocity}${step.slide ? " (slide)" : ""}${chance > 0 ? ` · ${chance}%` : ""}`
          : ""}
      >
        ${active ? html`<span class="step-note">${this.noteName(step.note)}</span>` : nothing}
        ${active && step.slide ? html`<span class="slide-mark"></span>` : nothing}
      </button>
    `;
  }

  // --- The U8 gesture pack: Shift+drag selects, vertical drag = velocity,
  // --- a plain press that never crosses the slop stays the brush click.

  private onStepDown(e: PointerEvent, index: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    // Capture on the pad: moves keep flowing (and bubbling through the grid)
    // even once the pointer leaves it — a velocity drag can run long.
    capturePointer(e.currentTarget as HTMLElement, e);
    const rect = (this.shadowRoot!.querySelector(".grid-container") as HTMLElement).getBoundingClientRect();
    const step = this.pattern[index];
    this.gesture = {
      index,
      x: e.clientX,
      y: e.clientY,
      select: e.shiftKey,
      mode: "none",
      startVelocity: step && step.note > 0 ? step.velocity : this.selectedVelocity,
      rect,
    };
    // Shift+press: anchor/extend at once — a bare Shift+click is already a
    // selection gesture. Plain press re-anchors (the element clears any
    // selection); the brush action waits for the release.
    this.emit("step-press", { index, select: e.shiftKey });
  }

  private onGridMove = (e: PointerEvent) => {
    const g = this.gesture;
    if (!g || (e.buttons & 1) === 0) return;

    if (g.select) {
      // Selection sweep: hit-test the pad under the pointer (touch pointers
      // are implicitly captured by the pad they went down on, so enter
      // events never reach the neighbours — the rudiment idiom).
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
        if (!step || step.note <= 0) {
          // An empty pad under a velocity drag gets the brush note first,
          // then rides the drag — paint and ride in one gesture.
          this.emit("step-toggle", {
            index: g.index,
            note: this.selectedNote,
            velocity: this.selectedVelocity,
            action: "on",
            slide: this.slideMode,
          });
        }
      } else if (axis === "horizontal") {
        // Locked and inert: a sideways drag is not a click, and selection
        // asks for Shift — one grammar on every grid.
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

  private emitRotate(delta: number) {
    this.emit("pattern-rotate", { delta });
  }

  private emit(type: string, detail: object) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private toggleSlideMode() {
    this.dispatchEvent(
      new CustomEvent("slide-mode", {
        detail: { slideMode: !this.slideMode },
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
    const step = this.pattern[index] ?? { note: 0, velocity: 0, slide: false, chance: 0 };
    const active = step.note > 0;

    // Chance is a per-step property, so the brush only cycles EXISTING steps;
    // painting a note stays in the default brush.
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

    // Slide is a brush modifier, not a separate mode: on an empty step it lays
    // a note that already slides (paint a sliding note on the fly); on an
    // existing step it toggles the tie, leaving the pitch alone.
    if (this.slideMode) {
      if (active) {
        this.dispatchEvent(
          new CustomEvent("step-slide", {
            detail: { index, slide: !step.slide },
            bubbles: true,
            composed: true,
          })
        );
      } else {
        this.dispatchEvent(
          new CustomEvent("step-toggle", {
            detail: { index, note: this.selectedNote, velocity: this.selectedVelocity, action: "on", slide: true },
            bubbles: true,
            composed: true,
          })
        );
      }
      return;
    }

    if (active && step.note === this.selectedNote) {
      this.dispatchEvent(
        new CustomEvent("step-toggle", {
          detail: { index, note: this.selectedNote, velocity: this.selectedVelocity, action: "off" },
          bubbles: true,
          composed: true,
        })
      );
    } else {
      this.dispatchEvent(
        new CustomEvent("step-toggle", {
          detail: { index, note: this.selectedNote, velocity: this.selectedVelocity, action: "on" },
          bubbles: true,
          composed: true,
        })
      );
    }
  }

  private adjustNote(delta: number) {
    const newNote = Math.max(0, Math.min(127, this.selectedNote + delta));
    this.dispatchEvent(
      new CustomEvent("note-select", {
        detail: { note: newNote },
        bubbles: true,
        composed: true,
      })
    );
  }

  private adjustVelocity(delta: number) {
    const newVel = Math.max(1, Math.min(127, this.selectedVelocity + delta));
    this.dispatchEvent(
      new CustomEvent("velocity-select", {
        detail: { velocity: newVel },
        bubbles: true,
        composed: true,
      })
    );
  }

  private noteName(midi: number): string {
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const octave = Math.floor(midi / 12) - 1;
    return `${names[midi % 12]}${octave}`;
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

      /* Slide paint mode: hint that clicks tie steps rather than toggle them. */
      .step-grid.slide-paint .step {
        cursor: crosshair;
      }

      /* A velocity drag is in flight: the whole grid speaks the vertical
         drag (U9's drag-cursor rule). */
      .step-grid.vel-drag .step {
        cursor: ns-resize;
      }

      /* The tie shows as a folded corner in the bottom-right, its diagonal
         rising toward the next step. Neutral dark shade so it reads on the
         bright active pad without competing with the accent. */
      .slide-mark {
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
         pad is flat lit and chance owns the fade (the shipped look); ON,
         the pad's depth is its velocity (the rudiment soft/mid/acc idiom,
         continuous) and chance moves to opacity so the two channels stop
         colliding. */
      .step.active {
        --pad-mix: calc(100% - var(--vel-shade, 0) * (100% - var(--step-vel-mix, 100%)));
        background: color-mix(in srgb, var(--lcd-led-on-color) var(--pad-mix, 100%), var(--dark-secondary));
        border-color: var(--lcd-led-on-color);
      }

      /* Probability tiers fade the pad: the dimmer the cell, the less likely
         the hit. The border keeps full strength so the step stays findable. */
      .step.active.chance-75 {
        background: color-mix(in srgb, var(--lcd-led-on-color)
          calc((1 - var(--vel-shade, 0)) * 70% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.25);
      }

      .step.active.chance-50 {
        background: color-mix(in srgb, var(--lcd-led-on-color)
          calc((1 - var(--vel-shade, 0)) * 45% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.5);
      }

      .step.active.chance-25 {
        background: color-mix(in srgb, var(--lcd-led-on-color)
          calc((1 - var(--vel-shade, 0)) * 25% + var(--vel-shade, 0) * var(--pad-mix, 100%)), var(--dark-secondary));
        opacity: calc(1 - var(--vel-shade, 0) * 0.7);
      }

      .step.playhead {
        box-shadow: 0 0 6px 2px var(--lcd-led-on-color);
        border-color: var(--lighter);
      }

      .step.playhead:not(.active) {
        background: var(--led-veil);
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
        box-shadow: 0 0 6px 2px var(--lcd-led-on-color), inset 0 0 0 2px var(--grid-selection-color);
      }

      /* Step-record write position — deliberately distinct from the playhead. */
      .step.cursor {
        border-color: var(--lighter);
        border-style: dashed;
        border-width: 2px;
      }

      .step-note {
        font-size: 0.55em;
        font-weight: bold;
        color: var(--darker);
        pointer-events: none;
        line-height: 1;
        text-align: center;
        user-select: none;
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

      .brush-bar {
        display: flex;
        align-items: center;
        gap: 1.5em;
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
        min-width: 2.5em;
      }

      .note-controls {
        display: flex;
        align-items: center;
        gap: 0.3em;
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

      /* Slide paint toggle — reads as armed when active, like the brush it is. */
      .slide-btn {
        font-weight: bold;
        letter-spacing: 0.05em;
      }

      .slide-btn.active {
        background: var(--lcd-led-on-color);
        border-color: var(--lcd-led-on-color);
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
