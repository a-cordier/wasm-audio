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

interface Field {
  value: number;
}

/**
 * The persisted state carries only a REFERENCE to the sample ({id, name} —
 * ~80 bytes), never audio: the bytes live in core/sample-store (IndexedDB),
 * the decoded PCM only in the worklet. That keeps the 500 ms session
 * autosave, the dirty check and saved presets small; preset EXPORT embeds
 * the referenced bytes separately so presets still travel.
 */
export interface GrainfieldState {
  sample: { id: string | null; name: string };
  grain: { size: Field; density: Field; jitter: Field; reverse: Field };
  field: { position: Field; scan: Field; spread: Field; pitch: Field };
  amp: { attack: Field; decay: Field; sustain: Field; release: Field; level: Field };
}

const DEFAULTS: GrainfieldState = {
  sample: { id: null, name: "" },
  // Musical middles: ~80 ms grains at ~20/s is a recognisable, playable bed.
  grain: { size: { value: 55 }, density: { value: 70 }, jitter: { value: 20 }, reverse: { value: 0 } },
  field: { position: { value: 0 }, scan: { value: 63.5 }, spread: { value: 40 }, pitch: { value: 63.5 } },
  amp: { attack: { value: 10 }, decay: { value: 50 }, sustain: { value: 100 }, release: { value: 40 }, level: { value: 100 } },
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

export function createGrainfieldState(partial: Partial<GrainfieldState> = {}): GrainfieldState {
  const sample = partial.sample;
  return {
    sample: {
      id: typeof sample?.id === "string" ? sample.id : null,
      name: typeof sample?.name === "string" ? sample.name : "",
    },
    grain: mergeSection(DEFAULTS.grain, partial.grain),
    field: mergeSection(DEFAULTS.field, partial.field),
    amp: mergeSection(DEFAULTS.amp, partial.amp),
  };
}
