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

// Knob values are raw 0..127 (the processor owns the unit mapping);
// selectors store their index/count directly: `div` is an index into
// core/divisions.ts (append-only there), `reps` is the repeat count 1..16.
// TRIG is volatile and deliberately absent — a trigger isn't a setting.
interface Field {
  value: number;
}

export interface StutterState {
  repeat: {
    chance: Field;
    div: Field;
    reps: Field;
    decay: Field;
    pitch: Field;
    rev: Field;
  };
  /** Dry/wet blend, raw 0..127 — audible only while the effect is INSERTED
   * (item 30); on a SEND loop the device stays full wet. */
  blend: { mix: Field };
}

const DEFAULTS: StutterState = {
  repeat: {
    chance: { value: 45 },
    div: { value: 5 }, // 1/8
    reps: { value: 4 },
    decay: { value: 40 },
    pitch: { value: 63.5 }, // centre = no ramp
    rev: { value: 0 },
  },
  blend: { mix: { value: 127 } },
};

function mergeSection<T extends Record<string, Field>>(
  defaults: T,
  partial?: Partial<Record<keyof T, Field>>
): T {
  const out = {} as T;
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const saved = partial?.[key];
    out[key] = {
      value: typeof saved?.value === "number" ? saved.value : defaults[key].value,
    } as T[keyof T];
  }
  return out;
}

export function createStutterState(partial: Partial<StutterState> = {}): StutterState {
  return {
    repeat: mergeSection(DEFAULTS.repeat, partial.repeat),
    blend: mergeSection(DEFAULTS.blend, partial.blend),
  };
}
