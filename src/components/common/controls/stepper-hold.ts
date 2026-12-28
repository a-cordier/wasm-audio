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

/**
 * Press-and-hold auto-repeat for every stepper button (U7).
 *
 * The stepper idiom is markup, not a component — `[-] lcd [+]` buttons
 * carrying one of the house stepper classes — so the repeat lands HERE,
 * once, as a document-level listener: pointerdown events are composed, so
 * `composedPath()` sees through every shadow root, and repeating by
 * calling `button.click()` drives the button's own @click handler with all
 * its clamping/ghosting logic intact. No per-device wiring; a new stepper
 * gets the behavior by using the idiom's classes.
 *
 * Holding past the delay fires the handler at the repeat rate; releasing
 * cancels; a button that ghosts (disabled) or leaves the DOM mid-hold
 * stops the run. The trailing native click after a repeated hold is
 * swallowed (the handler already ran), so a hold never over-steps by one.
 */

/** What makes a button a stepper: the idiom's shared classes. */
const STEPPER_SELECTOR = "button.inc-btn, button.ch-btn, button.note-btn";

const HOLD_DELAY_MS = 350;
const REPEAT_MS = 70;

export function installStepperHold(): () => void {
  let held: HTMLButtonElement | null = null;
  let delayTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;
  let repeated = false;

  const clearTimers = () => {
    if (delayTimer) clearTimeout(delayTimer);
    if (repeatTimer) clearInterval(repeatTimer);
    delayTimer = null;
    repeatTimer = null;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const button = event
      .composedPath()
      .find(
        (node): node is HTMLButtonElement =>
          node instanceof HTMLButtonElement && node.matches(STEPPER_SELECTOR)
      );
    if (!button || button.disabled) return;
    clearTimers();
    held = button;
    repeated = false;
    delayTimer = setTimeout(() => {
      repeatTimer = setInterval(() => {
        if (!held || !held.isConnected || held.disabled) {
          clearTimers();
          held = null;
          return;
        }
        repeated = true;
        held.click();
      }, REPEAT_MS);
    }, HOLD_DELAY_MS);
  };

  const onPointerUp = () => {
    const button = held;
    const didRepeat = repeated;
    clearTimers();
    held = null;
    repeated = false;
    if (!button || !didRepeat) return;
    // The release still fires a native click on the button — one step too
    // many after a repeat run. Swallow exactly that one, then stand down
    // (the timeout drops the guard when the release landed off-button).
    const swallow = (click: MouseEvent) => {
      document.removeEventListener("click", swallow, true);
      if (click.composedPath().includes(button)) {
        click.preventDefault();
        click.stopImmediatePropagation();
      }
    };
    document.addEventListener("click", swallow, true);
    setTimeout(() => document.removeEventListener("click", swallow, true), 0);
  };

  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerUp, true);

  return () => {
    clearTimers();
    held = null;
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("pointercancel", onPointerUp, true);
  };
}
