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

import { BANK_COUNT } from "../types";

export interface TransportKeyHandlers {
  togglePlayPause(): void;
  stop(): void;
  /** Digit 0-9: selects a pattern within the displayed bank. */
  selectSlot(slot: number): void;
  selectBank(bank: number): void;
  toggleRecord(): void;
  clearPattern(): void;
  moveCursor(delta: number): void;
  /** Step-write: repeat the previous note with slide on, advance. */
  tieStep(): void;
  /** Step-write: clear the cursor step, advance. */
  restStep(): void;
  copyPattern(): void;
  pastePattern(): void;
  /** Shift+←/→: grow/shrink the selection from its anchor. */
  extendSelection(delta: number): void;
  clearSelection(): void;
  /** Alt+←/→: rotate the pattern one step (wraps within its length). */
  rotatePattern(delta: number): void;
  /** ↑/↓: velocity of the selected steps (Shift = fine). */
  adjustVelocity(delta: number): void;
}

/**
 * Document-level shortcuts for the sequencer.
 *
 * Deliberately claims no letter keys: the whole letter block belongs to
 * KeyboardController's note map, and record mode depends on it staying that
 * way. Matching is on `event.code`, so the digit row works on AZERTY (where
 * `event.key` for an unshifted "1" is "&").
 *
 *   Space          play / pause
 *   Shift+Space    stop
 *   0-9            select pattern within the bank
 *   Shift+0-3      select bank
 *   Enter          arm / disarm record
 *   Backspace      clear the current pattern
 *   Left / Right   move the edit cursor
 *   Shift+← / →    extend the selection (U8 — the pattern fluency pack)
 *   Alt+← / →      rotate the pattern one step
 *   ↑ / ↓          velocity of the selected steps ±5 (Shift = ±1)
 *   Escape         clear the selection
 *   , (Comma)      tie — repeat the previous note, slid (step-write)
 *   . (Period)     rest — clear the step and advance (step-write)
 *   Ctrl/Cmd+C,V   copy / paste — the selection when one exists, else the
 *                  pattern; Backspace clears on the same rule
 *
 * Comma/Period are physical codes like the digits — on AZERTY they are the
 * two keys right of N's row, whatever they print.
 */
export class TransportKeys {
  private handlers: TransportKeyHandlers | null = null;
  private isEnabled: (() => boolean) | null = null;

  /**
   * The optional predicate gates every shortcut: KB arming decides which
   * device(s) the computer keyboard addresses, so an unarmed sequencer must
   * ignore transport keys entirely (and not preventDefault them either).
   * Several armed sequencers all respond — that is the point.
   */
  attach(handlers: TransportKeyHandlers, isEnabled?: () => boolean): void {
    this.handlers = handlers;
    this.isEnabled = isEnabled ?? null;
    document.addEventListener("keydown", this.onKeyDown);
  }

  detach(): void {
    document.removeEventListener("keydown", this.onKeyDown);
    this.handlers = null;
    this.isEnabled = null;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const handlers = this.handlers;
    if (!handlers || e.repeat) return;
    if (this.isEnabled && !this.isEnabled()) return;
    if (isEditable(e.composedPath()[0] ?? e.target)) return;

    const accel = e.ctrlKey || e.metaKey;

    // Alt claims exactly the rotate pair; every other Alt combo stays with
    // the browser/OS (and Alt typing special characters never lands here).
    if (e.altKey) {
      if (!accel && e.code === "ArrowLeft") {
        e.preventDefault();
        handlers.rotatePattern(-1);
      } else if (!accel && e.code === "ArrowRight") {
        e.preventDefault();
        handlers.rotatePattern(1);
      }
      return;
    }

    if (accel) {
      // No preventDefault: an unhandled copy/paste of an empty selection is a
      // no-op anyway, and hijacking it would break copying text on the page.
      if (e.code === "KeyC") handlers.copyPattern();
      else if (e.code === "KeyV") handlers.pastePattern();
      return;
    }

    const digit = digitFromCode(e.code);
    if (digit !== -1) {
      e.preventDefault();
      if (e.shiftKey) {
        if (digit < BANK_COUNT) handlers.selectBank(digit);
      } else {
        handlers.selectSlot(digit);
      }
      return;
    }

    switch (e.code) {
      case "Space":
        // Without this the page scrolls, and a focused transport button would
        // fire its own click — toggling the transport twice.
        e.preventDefault();
        if (e.shiftKey) handlers.stop();
        else handlers.togglePlayPause();
        break;
      case "Enter":
      case "NumpadEnter":
        e.preventDefault();
        handlers.toggleRecord();
        break;
      case "Backspace":
        e.preventDefault();
        handlers.clearPattern();
        break;
      case "ArrowLeft":
        e.preventDefault();
        if (e.shiftKey) handlers.extendSelection(-1);
        else handlers.moveCursor(-1);
        break;
      case "ArrowRight":
        e.preventDefault();
        if (e.shiftKey) handlers.extendSelection(1);
        else handlers.moveCursor(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        handlers.adjustVelocity(e.shiftKey ? 1 : 5);
        break;
      case "ArrowDown":
        e.preventDefault();
        handlers.adjustVelocity(e.shiftKey ? -1 : -5);
        break;
      case "Escape":
        handlers.clearSelection();
        break;
      case "Comma":
        e.preventDefault();
        handlers.tieStep();
        break;
      case "Period":
        e.preventDefault();
        handlers.restStep();
        break;
    }
  };
}

/** "Digit4" / "Numpad4" -> 4, anything else -> -1. */
function digitFromCode(code: string): number {
  if (code.length === 6 && code.startsWith("Digit")) return code.charCodeAt(5) - 48;
  if (code.length === 7 && code.startsWith("Numpad")) return code.charCodeAt(6) - 48;
  return -1;
}

function isEditable(node: EventTarget | null | undefined): boolean {
  const el = node as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable === true
  );
}
