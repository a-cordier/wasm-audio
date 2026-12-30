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
  /** Backspace: the selection if there is one, else the whole pattern. */
  clearPattern(): void;
  /** Delete: the selection only. */
  deleteSelection(): void;
  copyPattern(): void;
  pastePattern(): void;
  toggleRecord(): void;
  /** ←/→: the selection in time, or the step-write cursor (handler gates). */
  moveInTime(delta: 1 | -1): void;
  /** ↑/↓: the selection in pitch; `octave` with Shift. */
  moveInPitch(delta: 1 | -1, octave: boolean): void;
  /** Alt+←/→: rotate the pattern one grid cell (wraps within its length). */
  rotatePattern(delta: number): void;
  clearSelection(): void;
  /** Tie: hold the previous notes through the cursor cell (step-write). */
  tieStep(): void;
  /** Rest: advance one cell, writing nothing (step-write). */
  restStep(): void;
}

/**
 * Document-level shortcuts for the piano roll — dischord's map, with the
 * arrows speaking the roll's two dimensions.
 *
 * Deliberately claims no letter keys: the whole letter block belongs to
 * KeyboardController's note map. Matching is on `event.code`, so the digit
 * row works on AZERTY (where `event.key` for an unshifted "1" is "&").
 * Comma/Period are physical codes like the digits.
 *
 *   Space          play / pause
 *   Shift+Space    stop
 *   Enter          arm / disarm record
 *   ← / →          move the selection one grid cell, or the edit cursor
 *   ↑ / ↓          move the selection a semitone (a scale tone under SNAP)
 *   Shift+↑ / ↓    move the selection an octave
 *   Alt+← / →      rotate the pattern one grid cell
 *   Escape         clear the selection
 *   , (Comma)      tie — hold the previous notes one more cell (step-write)
 *   . (Period)     rest — advance one cell (step-write)
 *   0-9            select pattern within the bank
 *   Shift+0-3      select bank
 *   Backspace      remove the selection, else clear the pattern
 *   Delete         remove the selection
 *   Ctrl/Cmd+C,V   copy / paste the selection, else the pattern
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
    if (!handlers) return;
    // Held arrows walk the notes; every other key acts once per press.
    if (e.repeat && !e.code.startsWith("Arrow")) return;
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
      case "Backspace":
        e.preventDefault();
        handlers.clearPattern();
        break;
      case "Delete":
        e.preventDefault();
        handlers.deleteSelection();
        break;
      case "Enter":
      case "NumpadEnter":
        e.preventDefault();
        handlers.toggleRecord();
        break;
      case "ArrowLeft":
        e.preventDefault();
        handlers.moveInTime(-1);
        break;
      case "ArrowRight":
        e.preventDefault();
        handlers.moveInTime(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        handlers.moveInPitch(1, e.shiftKey);
        break;
      case "ArrowDown":
        e.preventDefault();
        handlers.moveInPitch(-1, e.shiftKey);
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
