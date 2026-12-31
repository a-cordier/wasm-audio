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

import type { DrumVoice } from "./types/beatnik-notes";
import type { SampleRef } from "./types/beatnik-state";

/** A drum sound shipped with the app: a sample-store id the store can fetch by itself. */
export interface KitSound {
  id: string;
  name: string;
  /** The voice it was made for: that voice's SOURCE stepper reaches it first. */
  family: DrumVoice;
}

export const KIT_SOUNDS: KitSound[] = [];

export const isKitSound = (id: string): boolean => KIT_SOUNDS.some((k) => k.id === id);

/** What a voice's SOURCE stepper walks after SYNTH: the kit sounds of its own
 * family, the rest of the kit, then the files loaded on this device. */
export function sourcesFor(voice: DrumVoice, pool: SampleRef[]): SampleRef[] {
  const own = KIT_SOUNDS.filter((k) => k.family === voice);
  const others = KIT_SOUNDS.filter((k) => k.family !== voice);
  return [
    ...[...own, ...others].map(({ id, name }) => ({ id, name })),
    ...pool.filter((ref) => !isKitSound(ref.id)),
  ];
}
