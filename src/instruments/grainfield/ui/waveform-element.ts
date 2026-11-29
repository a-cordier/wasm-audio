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

import { LitElement, html, css, PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { WaveformPeaks } from "../grainfield-controller";

/**
 * The app's first <canvas>: min/max peak drawing plus the POSITION marker
 * and grain-window band. Nothing animates continuously, so there is no rAF
 * loop — it redraws from `updated()` when a prop changes and on resize
 * (ResizeObserver, the device-slot idiom). Click/drag emits
 * `position-change` with a raw 0..127 detail; the parent routes it through
 * the controller setter, so the POSITION knob follows (external writes
 * never rely on a knob echoing `change`).
 */
@customElement("grainfield-waveform")
export class GrainfieldWaveform extends LitElement {
  @property({ attribute: false })
  peaks: WaveformPeaks | null = null;

  /** POSITION, raw 0..127. */
  @property({ type: Number })
  position = 0;

  /** Grain window width as a fraction of the sample length (0..1). */
  @property({ type: Number })
  windowFrac = 0;

  private canvas: HTMLCanvasElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private dragging = false;

  connectedCallback() {
    super.connectedCallback();
    this.resizeObserver = new ResizeObserver(() => this.draw());
    this.resizeObserver.observe(this);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  firstUpdated() {
    this.canvas = this.renderRoot.querySelector("canvas");
    this.draw();
  }

  updated(_changed: PropertyValues) {
    this.draw();
  }

  private emitPosition(e: PointerEvent) {
    const rect = this.getBoundingClientRect();
    if (rect.width <= 0) return; // hidden pane: geometry is unreliable
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    this.dispatchEvent(
      new CustomEvent("position-change", {
        detail: { value: Math.round(frac * 127) },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.peaks) return;
    this.dragging = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    this.emitPosition(e);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.dragging) this.emitPosition(e);
  };

  private onPointerUp = () => {
    this.dragging = false;
  };

  private draw() {
    const canvas = this.canvas;
    if (!canvas) return;
    const cssWidth = this.clientWidth;
    const cssHeight = this.clientHeight;
    if (cssWidth <= 0 || cssHeight <= 0) return; // hidden pane
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const styles = getComputedStyle(this);
    const accent = styles.getPropertyValue("--grainfield-accent").trim() || "#a8c686";
    const bed = styles.getPropertyValue("--grainfield-wave-bed-color").trim() || "#232324";

    ctx.fillStyle = bed;
    ctx.fillRect(0, 0, w, h);

    const peaks = this.peaks;
    const mid = h / 2;
    if (peaks && peaks.min.length > 0) {
      // Grain window band, behind the wave.
      const posFrac = this.position / 127;
      const bandW = Math.max(2 * dpr, this.windowFrac * w);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = accent;
      ctx.fillRect(posFrac * w, 0, Math.min(bandW, w - posFrac * w), h);
      ctx.globalAlpha = 1;

      ctx.fillStyle = accent;
      const bins = peaks.min.length;
      const colW = w / bins;
      for (let b = 0; b < bins; b++) {
        const x = b * colW;
        const yTop = mid - peaks.max[b] * (mid - 1 * dpr);
        const yBot = mid - peaks.min[b] * (mid - 1 * dpr);
        ctx.fillRect(x, yTop, Math.max(1, colW - 0.5 * dpr), Math.max(1 * dpr, yBot - yTop));
      }

      // Position marker on top.
      ctx.fillStyle = "#ffffff";
      ctx.globalAlpha = 0.85;
      ctx.fillRect(posFrac * w - 0.5 * dpr, 0, 1 * dpr, h);
      ctx.globalAlpha = 1;
    } else {
      // Empty state: a flat center line — the LCD carries the status word.
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(0, mid - 0.5 * dpr, w, 1 * dpr);
      ctx.globalAlpha = 1;
    }
  }

  render() {
    return html`
      <canvas
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onPointerMove}
        @pointerup=${this.onPointerUp}
        @pointercancel=${this.onPointerUp}
      ></canvas>
    `;
  }

  static styles = css`
    :host {
      display: block;
      width: 100%;
      height: 54px;
      cursor: crosshair;
      border-radius: 3px;
      overflow: hidden;
    }
    canvas {
      display: block;
      width: 100%;
      height: 100%;
      touch-action: none;
    }
  `;
}
