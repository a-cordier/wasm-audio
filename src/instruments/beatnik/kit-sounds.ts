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

import { FACTORY_SAMPLE_ID } from "../../core/factory-samples";
import type { DrumVoice } from "./types/beatnik-notes";
import type { SampleRef } from "./types/beatnik-state";

/** A drum sound shipped with the app: a sample-store id the store can fetch by itself. */
export interface KitSound {
  id: string;
  name: string;
  /** The voice it was made for: that voice's SOURCE stepper reaches it first. */
  family: DrumVoice;
}

// Manifest name (core/factory-samples.ts) → display name, family. The narrowest
// SOURCE LCD fits 7 characters. Within a family, the stepper keeps this order.
const SOUNDS = {
  // VEXST's Amen Drum kit (public/samples/amen/CREDITS.md).
  "amen-kick-1": ["KICK 1", "kick"],
  "amen-kick-2": ["KICK 2", "kick"],
  "amen-kick-3": ["KICK 3", "kick"],
  "amen-kick-4": ["KICK 4", "kick"],
  "amen-semi-kick-21": ["SEMI K1", "kick"],
  "amen-semi-kick-22": ["SEMI K2", "kick"],
  "amen-reverse-kick-4": ["REV KCK", "kick"],
  "amen-snare-1": ["SNARE 1", "snare"],
  "amen-snare-2": ["SNARE 2", "snare"],
  "amen-snare-3": ["SNARE 3", "snare"],
  "amen-snare-4": ["SNARE 4", "snare"],
  "amen-crash-snare": ["CR SNR", "snare"],
  "amen-reverse-snare-3": ["REV SNR", "snare"],
  "amen-semi-snare-1": ["SEMI S1", "clap"],
  "amen-semi-snare-2": ["SEMI S2", "clap"],
  "amen-semi-snare-3": ["SEMI S3", "rim"],
  "amen-semi-snare-4": ["SEMI S4", "rim"],
  "amen-closed-hi-hat-1": ["HAT 1", "ch"],
  "amen-closed-hi-hat-2": ["HAT 2", "ch"],
  "amen-closed-hi-hat-3": ["HAT 3", "ride"],
  "amen-closed-hi-hat-4": ["HAT 4", "ride"],
  "amen-open-hi-hat": ["OPEN", "oh"],
  "amen-reverse-cl-hi-hat-2": ["REV HAT", "oh"],
  "amen-bass-stab": ["STAB", "tom"],
  "amen-reverse-roll-4": ["REV ROL", "tom"],
  "amen-crash": ["CRASH", "crash"],
} as const satisfies Record<string, readonly [name: string, family: DrumVoice]>;

export const KIT_SOUNDS: KitSound[] = Object.entries(SOUNDS).map(([sample, [name, family]]) => ({
  id: FACTORY_SAMPLE_ID[sample],
  name,
  family,
}));

/** A kit sound's reference by its manifest name, for the kits in presets.ts. */
export const kitRef = (sample: keyof typeof SOUNDS): SampleRef => ({
  id: FACTORY_SAMPLE_ID[sample],
  name: SOUNDS[sample][0],
});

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
