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
import { LitElement, PropertyValues, html, css, nothing, unsafeCSS } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { noteName } from "../../../dischord/chords";
import {
  DEFAULT_VELOCITY,
  NoteInput,
  RollNote,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
  Voicing,
} from "../../types";
import {
  DRAG_SLOP,
  capturePointer,
  dragVelocity,
  releasePointer,
} from "../../../../components/common/grid/step-gestures";
import {
  ReadoutSource,
  controlReadout,
  findAncestorSlotName,
} from "../../../../components/common/controls/control-readout";
import { readToken } from "../../../../theme/read-token";
import { brushChord } from "../chord-brush";
import { dragPitches, floorToGrid, resizeNotes, shiftNotes } from "../roll-edit";
import {
  ROLL_ROWS,
  RollView,
  hitNote,
  hitStem,
  notesInMarquee,
  pitchToY,
  rowsHeight,
  tickToX,
  xToTick,
  yToPitch,
  zoneAt,
} from "../roll-geometry";
import { ScaleContext, isRoot, isScaleTone, snapNearest } from "../scale";
import { Brush } from "./rollmops-harmony-panel";

/** One note of a finished edit gesture: what it was, what it becomes. */
export interface NoteEdit {
  from: RollNote;
  to: RollNote;
}

/** The CHANCE brush walks these (0 = always): each click steps one down. */
const CHANCE_CYCLE = [0, 75, 50, 25];
function nextChance(current: number): number {
  const i = CHANCE_CYCLE.indexOf(current >= 100 ? 0 : current);
  return CHANCE_CYCLE[(i + 1) % CHANCE_CYCLE.length];
}

function hasChance(note: RollNote): boolean {
  return note.chance > 0 && note.chance < 100;
}

/** The press in flight. Everything but velocity previews on the canvas and
 * reaches the pattern once, on release: notes a drag merely passes over are
 * never touched, and a cancelled gesture leaves no trace. */
type Gesture =
  | { kind: "draw"; start: number; end: number; pitches: number[] }
  | { kind: "edit"; part: "body" | "edge"; grabbed: RollNote; from: RollNote[]; to: RollNote[] }
  | { kind: "marquee"; tick: number; pitch: number; toTick: number; toPitch: number; hit: RollNote | null }
  | { kind: "velocity"; from: RollNote[]; velocity: number }
  | { kind: "chance"; note: RollNote };

type ActiveGesture = Gesture & { pointerId: number; x: number; y: number; moved: boolean };

interface Palette {
  accent: string;
  row: string;
  rowOut: string;
  rowRoot: string;
  line: string;
  dark: string;
  bright: string;
  sharpKey: string;
  wholeKey: string;
  keyLegend: string;
  selection: string;
  veil: string;
}

/**
 * The roll itself: key column, note grid and velocity lane on one canvas.
 *
 * Still parts are painted once into a backing canvas and repainted only when
 * a property, the size or the skin changes; while the transport plays AND the
 * canvas is on screen, a rAF loop lays that picture down with the playhead on
 * top. Stopped, folded or scrolled away, it spends no frames.
 *
 * The element owns the pattern: gestures leave here as events.
 */
@customElement("rollmops-roll")
export class RollmopsRoll extends LitElement implements ReadoutSource {
  @property({ attribute: false })
  notes: RollNote[] = [];

  /** Selected note ids (element-owned). */
  @property({ attribute: false })
  selection: ReadonlySet<number> = new Set();

  /** Read every frame while playing; ticks, -1 = none. */
  @property({ attribute: false })
  playhead: () => number = () => -1;

  @property({ type: Boolean })
  playing = false;

  @property({ type: Number })
  patternTicks = TICKS_PER_BAR;

  @property({ type: Number })
  originTick = 0;

  @property({ type: Number })
  viewTicks = TICKS_PER_BAR;

  /** Drawing grid, in ticks. */
  @property({ type: Number })
  gridTicks = 6;

  /** Pitch of the bottom row. */
  @property({ type: Number })
  lowPitch = 45;

  /** Step-write cursor in ticks (-1 = hidden: not armed, or playing). */
  @property({ type: Number })
  editCursor = -1;

  @property({ type: Number })
  keyRoot = 0;

  @property({ type: Number })
  scale = 0;

  @property({ type: Boolean })
  snap = true;

  @property({ type: Number })
  brush: number = Brush.NOTE;

  @property({ type: Number })
  quality = 0;

  @property({ type: Number })
  voices = 3;

  @property({ type: Number })
  voicing: number = Voicing.ROOT;

  /** What new notes are struck at. */
  @property({ type: Number })
  brushVelocity = DEFAULT_VELOCITY;

  @state()
  private gesture: ActiveGesture | null = null;

  /** Live readout while a velocity drag is in flight. */
  @state()
  private bubble: { x: number; y: number; text: string } | null = null;

  private canvas: HTMLCanvasElement | null = null;
  private still: HTMLCanvasElement | null = null;
  private palette: Palette | null = null;
  private view: RollView | null = null;
  private rafId = 0;
  private visible = false;
  private wheelRest = 0;
  /** What typed readout entry writes to: the last velocity gesture's notes. */
  private lastVelocityIds: number[] = [];

  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private lookObserver: MutationObserver | null = null;

  /** True while a press is in flight — the page must not turn under it. */
  get busy(): boolean {
    return this.gesture !== null;
  }

  /** Drops the press in flight without writing it (the pattern changed). */
  cancelGesture() {
    this.gesture = null;
    this.bubble = null;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointermove", this.onWindowMove);
    window.addEventListener("pointerup", this.onWindowUp);
    window.addEventListener("pointercancel", this.onWindowCancel);

    this.resizeObserver = new ResizeObserver(() => this.redraw());
    this.resizeObserver.observe(this);

    this.intersectionObserver = new IntersectionObserver((entries) => {
      this.visible = entries[entries.length - 1]?.isIntersecting === true;
      this.syncLoop();
    });
    this.intersectionObserver.observe(this);

    // A skin swap replaces the adopted sheet, which fires no event of its
    // own, but always restyles <body>; SIZE writes --density on the root.
    this.lookObserver = new MutationObserver(() => this.onLookChange());
    for (const el of [document.documentElement, document.body]) {
      this.lookObserver.observe(el, { attributes: true, attributeFilter: ["style"] });
    }
    // The skin may have changed while the panel was off the page.
    this.palette = null;

    // The legends' face may still be loading on first paint.
    void document.fonts?.ready.then(() => {
      if (this.isConnected) this.redraw();
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("pointermove", this.onWindowMove);
    window.removeEventListener("pointerup", this.onWindowUp);
    window.removeEventListener("pointercancel", this.onWindowCancel);
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.lookObserver?.disconnect();
    this.resizeObserver = null;
    this.intersectionObserver = null;
    this.lookObserver = null;
    this.visible = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.cancelGesture();
  }

  firstUpdated() {
    this.canvas = this.renderRoot.querySelector("canvas");
  }

  updated(changed: PropertyValues) {
    this.redraw();
    if (changed.has("playing")) this.syncLoop();
  }

  private onLookChange() {
    this.palette = null;
    this.redraw();
  }

  render() {
    return html`
      <canvas
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onHover}
        @wheel=${this.onWheel}
      ></canvas>
      ${this.bubble
        ? html`<div class="value-bubble" style="left: ${this.bubble.x}px; top: ${this.bubble.y}px">${this.bubble.text}</div>`
        : nothing}
    `;
  }

  // --- Gestures ---

  private get scaleContext(): ScaleContext {
    return { key: this.keyRoot, scale: this.scale };
  }

  /** Pointer position on the canvas, in the view's own px. */
  private locate(e: MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || !this.view) return null; // hidden pane
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.gesture) return;
    const at = this.locate(e);
    const v = this.view;
    if (!at || !v) return;
    const { x, y } = at;
    const zone = zoneAt(v, x, y);
    if (zone === "none") return;
    e.preventDefault();

    if (zone === "keys") {
      this.emit("roll-audition", { pitches: [yToPitch(v, y)], velocity: this.brushVelocity });
      return;
    }

    const gesture = zone === "vel" ? this.pressVelocity(v, x) : this.pressGrid(v, x, y, e.shiftKey);
    if (!gesture) return;
    if (this.canvas) capturePointer(this.canvas, e);
    this.gesture = { ...gesture, pointerId: e.pointerId, x, y, moved: false };
    this.setCursor(x, y, e.shiftKey);
  };

  private pressVelocity(v: RollView, x: number): Gesture | null {
    const tick = hitStem(v, this.notes, x);
    if (tick < 0) return null;
    const onTick = this.notes.filter((n) => n.start === tick);
    const anchor = onTick.find((n) => this.selection.has(n.id));
    const from = anchor ? this.notes.filter((n) => this.selection.has(n.id)) : onTick;
    return { kind: "velocity", from, velocity: (anchor ?? onTick[0]).velocity };
  }

  private pressGrid(v: RollView, x: number, y: number, shift: boolean): Gesture | null {
    const tick = xToTick(v, x);
    const pitch = yToPitch(v, y);
    const hit = hitNote(v, this.notes, x, y);

    if (shift) {
      return { kind: "marquee", tick, pitch, toTick: tick, toPitch: pitch, hit: hit?.note ?? null };
    }

    if (hit && this.brush === Brush.CHANCE) return { kind: "chance", note: hit.note };

    if (hit) {
      const inSelection = this.selection.has(hit.note.id);
      if (!inSelection) this.clearSelection();
      const from = inSelection ? this.notes.filter((n) => this.selection.has(n.id)) : [hit.note];
      return { kind: "edit", part: hit.part, grabbed: hit.note, from, to: from };
    }

    this.clearSelection();
    if (this.brush === Brush.CHANCE || tick >= this.patternTicks) return null;

    const start = floorToGrid(Math.max(0, tick), this.gridTicks);
    const pitches =
      this.brush === Brush.CHORD
        ? brushChord(pitch, start, this.notes, {
            ...this.scaleContext,
            snap: this.snap,
            quality: this.quality,
            voices: this.voices,
            voicing: this.voicing as Voicing,
          })
        : [this.snap ? snapNearest(pitch, this.scaleContext) : pitch];
    this.emit("roll-audition", { pitches, velocity: this.brushVelocity });
    return { kind: "draw", start, end: start + this.gridTicks, pitches };
  }

  private onWindowMove = (e: PointerEvent) => {
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    const at = this.locate(e);
    const v = this.view;
    if (!at || !v) return;
    const { x, y } = at;
    if (!g.moved) {
      if (Math.abs(x - g.x) < DRAG_SLOP && Math.abs(y - g.y) < DRAG_SLOP) return;
      g.moved = true;
    }

    switch (g.kind) {
      case "draw": {
        const cell = floorToGrid(xToTick(v, x), this.gridTicks) + this.gridTicks;
        const end = Math.max(g.start + this.gridTicks, Math.min(this.patternTicks, cell));
        if (end !== g.end) this.gesture = { ...g, end };
        break;
      }
      case "edit":
        this.gesture = { ...g, to: this.editedNotes(v, g, x, y) };
        this.setCursor(x, y, false);
        break;
      case "marquee":
        this.gesture = { ...g, toTick: xToTick(v, x), toPitch: yToPitch(v, y) };
        break;
      case "velocity": {
        const velocity = dragVelocity(g.velocity, g.y, y, e.shiftKey);
        this.writeVelocity(g, y, e.shiftKey, false);
        this.bubble = { x, y: y - 18, text: `VEL ${velocity}` };
        break;
      }
    }
  };

  private editedNotes(
    v: RollView,
    g: Extract<Gesture, { kind: "edit" }> & { x: number; y: number },
    x: number,
    y: number
  ): RollNote[] {
    if (g.part === "edge") {
      // Carry the grab offset inside the handle, so the edge stays under the
      // pointer instead of jumping by a few px.
      const offset = g.grabbed.start + g.grabbed.length - xToTick(v, g.x);
      return resizeNotes(g.from, g.grabbed.id, xToTick(v, x) + offset, this.gridTicks, this.patternTicks);
    }
    const cells = Math.round((xToTick(v, x) - xToTick(v, g.x)) / this.gridTicks);
    const rows = yToPitch(v, y) - yToPitch(v, g.y);
    const moved = shiftNotes(g.from, cells * this.gridTicks, this.patternTicks);
    return dragPitches(moved, g.grabbed.id, rows, this.snap, this.scaleContext);
  }

  /** Every note of the gesture moves by the same amount from where it was. */
  private writeVelocity(
    g: Extract<Gesture, { kind: "velocity" }> & { y: number },
    y: number,
    fine: boolean,
    final: boolean
  ) {
    this.lastVelocityIds = g.from.map((n) => n.id);
    const velocity = dragVelocity(g.velocity, g.y, y, fine);
    this.emit("roll-velocity", {
      edits: g.from.map((n) => ({ id: n.id, velocity: dragVelocity(n.velocity, g.y, y, fine) })),
      velocity,
      final,
    });
    this.publishVelocity(velocity);
  }

  private onWindowUp = (e: PointerEvent) => {
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    if (this.canvas) releasePointer(this.canvas, e);
    this.cancelGesture();

    switch (g.kind) {
      case "draw":
        this.emit("roll-draw", {
          notes: g.pitches.map(
            (pitch): NoteInput => ({
              start: g.start,
              length: g.end - g.start,
              pitch,
              velocity: this.brushVelocity,
            })
          ),
        });
        break;
      case "edit": {
        if (!g.moved) {
          // A press that never became a drag removes the note — on its
          // handle too: a short note is mostly handle.
          this.emit("roll-remove", { note: g.grabbed });
          break;
        }
        const edits = g.from
          .map((from, i): NoteEdit => ({ from, to: g.to[i] }))
          .filter(({ from, to }) => from.start !== to.start || from.length !== to.length || from.pitch !== to.pitch);
        if (edits.length > 0) this.emit("roll-edit", { edits });
        break;
      }
      case "marquee":
        this.finishMarquee(g);
        break;
      case "velocity": {
        const at = this.locate(e);
        if (g.moved && at) this.writeVelocity(g, at.y, e.shiftKey, true);
        break;
      }
      case "chance":
        if (!g.moved) this.emit("roll-chance", { note: g.note, chance: nextChance(g.note.chance) });
        break;
    }
    const at = this.locate(e);
    if (at) this.setCursor(at.x, at.y, e.shiftKey);
  };

  private onWindowCancel = (e: PointerEvent) => {
    if (this.gesture?.pointerId === e.pointerId) this.cancelGesture();
  };

  /** Shift extends: a marquee adds to the selection, a click toggles one. */
  private finishMarquee(g: Extract<Gesture, { kind: "marquee" }> & { moved: boolean }) {
    const ids = new Set(this.selection);
    if (g.moved) {
      for (const n of notesInMarquee(this.notes, g.tick, g.pitch, g.toTick, g.toPitch)) ids.add(n.id);
    } else if (g.hit) {
      if (!ids.delete(g.hit.id)) ids.add(g.hit.id);
    } else {
      return;
    }
    this.emit("roll-select", { ids: [...ids] });
  }

  private clearSelection() {
    if (this.selection.size > 0) this.emit("roll-select", { ids: [] });
  }

  /** Only the key column takes the wheel; over the grid the rack scrolls. */
  private onWheel = (e: WheelEvent) => {
    const at = this.locate(e);
    const v = this.view;
    if (!at || !v || zoneAt(v, at.x, at.y) !== "keys") return;
    e.preventDefault();
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : v.rowHeight;
    this.wheelRest -= e.deltaY * unit;
    const rows = Math.trunc(this.wheelRest / v.rowHeight);
    if (rows === 0) return;
    this.wheelRest -= rows * v.rowHeight;
    this.emit("roll-scroll", { rows });
  };

  private onHover = (e: PointerEvent) => {
    if (this.gesture) return;
    const at = this.locate(e);
    if (at) this.setCursor(at.x, at.y, e.shiftKey);
  };

  private setCursor(x: number, y: number, shift: boolean) {
    if (!this.canvas) return;
    this.canvas.style.cursor = this.cursorAt(x, y, shift);
  }

  private cursorAt(x: number, y: number, shift: boolean): string {
    const g = this.gesture;
    const v = this.view;
    if (g?.kind === "edit") return g.part === "edge" ? "ew-resize" : "grabbing";
    if (g?.kind === "velocity") return "ns-resize";
    if (g?.kind === "draw") return "ew-resize";
    if (g?.kind === "marquee") return "crosshair";
    if (!v) return "default";
    const zone = zoneAt(v, x, y);
    if (zone === "keys") return "pointer";
    if (zone === "vel") return hitStem(v, this.notes, x) >= 0 ? "ns-resize" : "default";
    if (zone !== "grid") return "default";
    if (shift) return "crosshair";
    const hit = hitNote(v, this.notes, x, y);
    if (this.brush === Brush.CHANCE) return hit ? "pointer" : "default";
    if (!hit) return "crosshair";
    return hit.part === "edge" ? "ew-resize" : "grab";
  }

  // --- The central readout (U9) ---

  private publishVelocity(velocity: number) {
    controlReadout.publish({
      context: findAncestorSlotName(this),
      name: "VEL",
      text: String(velocity),
      source: this,
    });
  }

  applyTypedText(text: string): boolean {
    const parsed = Number.parseInt(text, 10);
    if (Number.isNaN(parsed)) return false;
    const velocity = Math.max(1, Math.min(127, parsed));
    const known = new Set(this.notes.map((n) => n.id));
    const ids = this.lastVelocityIds.filter((id) => known.has(id));
    this.emit("roll-velocity", { edits: ids.map((id) => ({ id, velocity })), velocity, final: true });
    this.publishVelocity(velocity);
    return true;
  }

  private emit(type: string, detail: object) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  // --- Painting ---

  private measure(): RollView | null {
    const width = this.clientWidth;
    const height = this.clientHeight;
    if (width <= 0 || height <= 0) return null; // hidden pane or folded row
    const row = readPx(this, "--rollmops-row-height", 9);
    const key = readPx(this, "--rollmops-key-width", 34);
    const vel = readPx(this, "--rollmops-vel-height", 42);
    const gap = readPx(this, "--rollmops-lane-gap", 4);
    // The stylesheet sized the host from these same tokens times --density,
    // so the ratio IS the density.
    const scale = height / (row * ROLL_ROWS + gap + vel);
    return {
      width,
      keyWidth: Math.round(key * scale),
      rowHeight: row * scale,
      velTop: (row * ROLL_ROWS + gap) * scale,
      velHeight: vel * scale,
      scale,
      originTick: this.originTick,
      viewTicks: this.viewTicks,
      lowPitch: this.lowPitch,
    };
  }

  private readPalette(): Palette {
    const read = (name: string) => readToken(this, name);
    return {
      accent: read("--rollmops-accent"),
      row: read("--rollmops-row-color"),
      rowOut: read("--rollmops-row-out-color"),
      rowRoot: read("--rollmops-row-root-color"),
      line: read("--rollmops-line-color"),
      dark: read("--dark-secondary"),
      bright: read("--lighter"),
      sharpKey: read("--key-sharp-color"),
      wholeKey: read("--key-whole-color"),
      keyLegend: read("--led-label-color"),
      selection: read("--grid-selection-color"),
      veil: read("--grid-selection-veil"),
    };
  }

  /** Repaints the still picture, then shows it. */
  private redraw() {
    const canvas = this.canvas;
    if (!canvas) return;
    this.view = this.measure();
    const v = this.view;
    if (!v) return;
    this.palette ??= this.readPalette();

    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(this.clientWidth * dpr);
    const h = Math.round(this.clientHeight * dpr);
    this.still ??= document.createElement("canvas");
    for (const c of [canvas, this.still]) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    }
    const ctx = this.still.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.paintRows(ctx, v, this.palette, dpr);
    this.paintColumns(ctx, v, this.palette, dpr);
    this.paintNotes(ctx, v, this.palette);
    this.paintStems(ctx, v, this.palette);
    this.paintMarquee(ctx, v, this.palette);
    this.paintKeys(ctx, v, this.palette, dpr);
    this.present();
  }

  /** The still picture plus the playhead: all a playing frame costs. */
  private present() {
    const canvas = this.canvas;
    const ctx = canvas?.getContext("2d");
    const v = this.view;
    if (!canvas || !ctx || !v || !this.still || !this.palette) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.still, 0, 0);
    const tick = this.playhead();
    if (tick < v.originTick || tick >= v.originTick + v.viewTicks) return;
    const dpr = canvas.width / v.width;
    ctx.fillStyle = this.palette.bright;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(Math.round(tickToX(v, tick) * dpr), 0, Math.max(1, Math.round(1.5 * dpr)), canvas.height);
    ctx.globalAlpha = 1;
  }

  private syncLoop() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (!this.playing || !this.visible || !this.isConnected) {
      this.present();
      return;
    }
    const frame = () => {
      this.present();
      this.rafId = requestAnimationFrame(frame);
    };
    this.rafId = requestAnimationFrame(frame);
  }

  private paintRows(ctx: CanvasRenderingContext2D, v: RollView, p: Palette, dpr: number) {
    const scale = this.scaleContext;
    for (let r = 0; r < ROLL_ROWS; r++) {
      const pitch = v.lowPitch + r;
      const top = snapPx(pitchToY(v, pitch), dpr);
      const bottom = snapPx(pitchToY(v, pitch) + v.rowHeight, dpr);
      ctx.fillStyle = isRoot(pitch, scale) ? p.rowRoot : isScaleTone(pitch, scale) ? p.row : p.rowOut;
      ctx.fillRect(v.keyWidth, top, v.width - v.keyWidth, bottom - top);
      ctx.fillStyle = p.line;
      ctx.globalAlpha = 0.14;
      ctx.fillRect(v.keyWidth, bottom - 1 / dpr, v.width - v.keyWidth, 1 / dpr);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = p.rowOut;
    ctx.fillRect(v.keyWidth, v.velTop, v.width - v.keyWidth, v.velHeight);
  }

  private paintColumns(ctx: CanvasRenderingContext2D, v: RollView, p: Palette, dpr: number) {
    const end = v.originTick + v.viewTicks;
    const pxPerTick = (v.width - v.keyWidth) / v.viewTicks;
    // Cells too narrow to tell apart would only grey the grid out.
    const step = this.gridTicks * pxPerTick >= 4 ? this.gridTicks : TICKS_PER_BEAT;
    const lines = new Set<number>();
    for (let t = v.originTick; t < end; t += step) lines.add(t);
    // Beats are always drawn, whatever GRID says.
    for (let t = v.originTick; t < end; t += TICKS_PER_BEAT) lines.add(t);
    ctx.fillStyle = p.line;
    for (const t of lines) {
      ctx.globalAlpha = t % TICKS_PER_BAR === 0 ? 0.9 : t % TICKS_PER_BEAT === 0 ? 0.45 : 0.18;
      const x = snapPx(tickToX(v, t), dpr);
      ctx.fillRect(x, 0, 1 / dpr, rowsHeight(v));
      ctx.fillRect(x, v.velTop, 1 / dpr, v.velHeight);
    }
    ctx.globalAlpha = 1;

    if (this.editCursor >= v.originTick && this.editCursor < end) {
      const x = tickToX(v, this.editCursor);
      const w = Math.max(3, this.gridTicks * pxPerTick);
      ctx.fillStyle = p.accent;
      ctx.globalAlpha = 0.25;
      ctx.fillRect(x, 0, w, rowsHeight(v));
      ctx.fillRect(x, v.velTop, w, v.velHeight);
      ctx.globalAlpha = 1;
    }
  }

  /** The pattern as the gesture in flight would leave it. */
  private shownNotes(): RollNote[] {
    const g = this.gesture;
    if (g?.kind === "draw") {
      return [
        ...this.notes,
        ...g.pitches.map((pitch) => ({
          id: -1,
          start: g.start,
          length: g.end - g.start,
          pitch,
          velocity: this.brushVelocity,
          chance: 0,
        })),
      ];
    }
    if (g?.kind === "edit") {
      const held = new Set(g.to.map((n) => n.id));
      return [...this.notes.filter((n) => !held.has(n.id)), ...g.to];
    }
    return this.notes;
  }

  /** Selected ids, with what an open marquee would add. */
  private shownSelection(): ReadonlySet<number> {
    const g = this.gesture;
    if (g?.kind !== "marquee" || !g.moved) return this.selection;
    const ids = new Set(this.selection);
    for (const n of notesInMarquee(this.notes, g.tick, g.pitch, g.toTick, g.toPitch)) ids.add(n.id);
    return ids;
  }

  private paintNotes(ctx: CanvasRenderingContext2D, v: RollView, p: Palette) {
    const selected = this.shownSelection();
    const markHeight = 2 * v.scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(v.keyWidth, 0, v.width - v.keyWidth, rowsHeight(v));
    ctx.clip();
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = `${Math.round(7 * v.scale)}px "Silkscreen", monospace`;

    for (const n of this.shownNotes()) {
      const x0 = tickToX(v, n.start);
      const x1 = tickToX(v, n.start + n.length);
      if (x1 <= v.keyWidth || x0 >= v.width) continue;
      // A hairline of air on the right keeps repeated notes apart.
      const w = Math.max(2, x1 - x0 - 1);

      if (n.pitch < v.lowPitch || n.pitch >= v.lowPitch + ROLL_ROWS) {
        // Out of the window: a mark on the edge it lies beyond.
        ctx.fillStyle = selected.has(n.id) ? p.selection : p.accent;
        ctx.fillRect(x0, n.pitch < v.lowPitch ? rowsHeight(v) - markHeight : 0, w, markHeight);
        continue;
      }

      const y = pitchToY(v, n.pitch) + 0.5;
      const h = v.rowHeight - 1;
      ctx.fillStyle = p.dark;
      ctx.fillRect(x0, y, w, h);
      ctx.fillStyle = p.accent;
      if (hasChance(n)) {
        ctx.globalAlpha = 0.18;
        ctx.fillRect(x0, y, w, h);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 1;
        ctx.setLineDash([3 * v.scale, 2 * v.scale]);
        ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
        ctx.setLineDash([]);
        const text = `${n.chance}%`;
        const left = Math.max(x0, v.keyWidth) + 3 * v.scale;
        if (x0 + w - left >= ctx.measureText(text).width + 2 * v.scale) {
          ctx.fillText(text, left, y + h / 2);
        }
      } else {
        // Depth = velocity, the step grids' 30-100 % mix.
        ctx.globalAlpha = 0.3 + 0.7 * (n.velocity / 127);
        ctx.fillRect(x0, y, w, h);
        ctx.globalAlpha = 1;
        // The start edge keeps full strength, so soft notes stay findable.
        ctx.fillRect(x0, y, Math.min(w, 1.5 * v.scale), h);
      }

      if (selected.has(n.id)) {
        ctx.fillStyle = p.veil;
        ctx.fillRect(x0, y, w, h);
        ctx.strokeStyle = p.selection;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x0 + 0.75, y + 0.75, Math.max(1, w - 1.5), Math.max(1, h - 1.5));
      }
    }
    ctx.restore();
  }

  private paintStems(ctx: CanvasRenderingContext2D, v: RollView, p: Palette) {
    const selected = this.shownSelection();
    const bottom = v.velTop + v.velHeight;
    const head = 2.5 * v.scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(v.keyWidth, v.velTop, v.width - v.keyWidth, v.velHeight);
    ctx.clip();
    // Selected stems last: on a shared tick they are the ones a drag takes.
    const notes = [...this.shownNotes()].sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
    for (const n of notes) {
      if (n.start < v.originTick || n.start >= v.originTick + v.viewTicks) continue;
      const x = tickToX(v, n.start);
      const top = bottom - (n.velocity / 127) * (v.velHeight - 2 * head);
      ctx.fillStyle = selected.has(n.id) ? p.selection : p.accent;
      ctx.globalAlpha = 0.6;
      ctx.fillRect(x, top, 1.5 * v.scale, bottom - top);
      ctx.globalAlpha = 1;
      ctx.fillRect(x, top - head, 2 * head, head);
    }
    ctx.restore();
  }

  private paintMarquee(ctx: CanvasRenderingContext2D, v: RollView, p: Palette) {
    const g = this.gesture;
    if (g?.kind !== "marquee" || !g.moved) return;
    const x0 = Math.max(v.keyWidth, tickToX(v, Math.min(g.tick, g.toTick)));
    const x1 = Math.min(v.width, tickToX(v, Math.max(g.tick, g.toTick)));
    const y0 = Math.max(0, pitchToY(v, Math.max(g.pitch, g.toPitch)));
    const y1 = Math.min(rowsHeight(v), pitchToY(v, Math.min(g.pitch, g.toPitch)) + v.rowHeight);
    ctx.fillStyle = p.veil;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = p.selection;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, y1 - y0 - 1));
  }

  private paintKeys(ctx: CanvasRenderingContext2D, v: RollView, p: Palette, dpr: number) {
    const width = v.keyWidth - 1;
    ctx.fillStyle = p.wholeKey;
    ctx.fillRect(0, 0, width, rowsHeight(v));
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.font = `${Math.round(7 * v.scale)}px "Silkscreen", monospace`;
    for (let r = 0; r < ROLL_ROWS; r++) {
      const pitch = v.lowPitch + r;
      const y = snapPx(pitchToY(v, pitch), dpr);
      const pc = pitch % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) {
        ctx.fillStyle = p.sharpKey;
        ctx.fillRect(0, y, width * 0.6, v.rowHeight);
        ctx.fillStyle = p.line;
        ctx.fillRect(width * 0.6, y + v.rowHeight / 2, width * 0.4, 1 / dpr);
      }
      if (pc === 0 || pc === 5) {
        // Two white keys meet under C and under F.
        ctx.fillStyle = p.line;
        ctx.fillRect(0, y + v.rowHeight - 1 / dpr, width, 1 / dpr);
      }
      if (pc === 0) {
        ctx.fillStyle = p.keyLegend;
        ctx.fillText(noteName(pitch), width - 2 * v.scale, y + v.rowHeight / 2);
      }
    }
    ctx.fillStyle = p.line;
    ctx.textAlign = "right";
    ctx.fillText("VEL", width - 2 * v.scale, v.velTop + v.velHeight / 2);
  }

  static styles = css`
    :host {
      position: relative;
      display: block;
      width: 100%;
      height: calc(
        (var(--rollmops-row-height) * ${unsafeCSS(ROLL_ROWS)} + var(--rollmops-lane-gap) + var(--rollmops-vel-height)) *
          var(--density)
      );
    }

    canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      border-radius: 3px;
      touch-action: none;
      user-select: none;
    }

    /* The velocity drag's live readout, as on the step grids. */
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
  `;
}

/** Rounds a CSS px position onto the device pixel grid. */
function snapPx(value: number, dpr: number): number {
  return Math.round(value * dpr) / dpr;
}

function readPx(el: Element, name: string, fallback: number): number {
  const value = Number.parseFloat(readToken(el, name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
