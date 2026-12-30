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

/** What a key asks of the grid (U8); the panel carries it out. */
export type GridCommand =
  | { verb: "extend" | "nudge" | "rotate"; delta: number }
  | { verb: "clear" | "deselect" | "copy" | "paste" };

/**
 * The keys the focused grid answers:
 *
 *   Shift+← / →      extend the selection
 *   ↑ / ↓            DEPTH of the selected blocks (Shift = fine)
 *   Alt+← / →        rotate the pattern
 *   Backspace, Del   clear the selection, else the pattern
 *   Ctrl/Cmd+C, V    copy / paste the selection, else the pattern
 *   Escape           drop the selection
 */
export function gridCommand(e: KeyboardEvent): GridCommand | null {
  const accel = e.ctrlKey || e.metaKey;
  if (e.altKey) {
    if (accel) return null;
    if (e.code === "ArrowLeft") return { verb: "rotate", delta: -1 };
    if (e.code === "ArrowRight") return { verb: "rotate", delta: 1 };
    return null;
  }
  if (accel) {
    if (e.code === "KeyC") return { verb: "copy" };
    if (e.code === "KeyV") return { verb: "paste" };
    return null;
  }
  switch (e.code) {
    case "ArrowLeft":
      return e.shiftKey ? { verb: "extend", delta: -1 } : null;
    case "ArrowRight":
      return e.shiftKey ? { verb: "extend", delta: 1 } : null;
    case "ArrowUp":
      return { verb: "nudge", delta: e.shiftKey ? 1 : 5 };
    case "ArrowDown":
      return { verb: "nudge", delta: e.shiftKey ? -1 : -5 };
    case "Backspace":
    case "Delete":
      return { verb: "clear" };
    case "Escape":
      return { verb: "deselect" };
    default:
      return null;
  }
}
