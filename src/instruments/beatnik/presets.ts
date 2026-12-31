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

import { PresetEntry } from "../../core/types";
import { kitRef } from "./kit-sounds";
import { createBeatnikState } from "./types/beatnik-state";

// Factory kits. Values run through createBeatnikState, so each kit may stay
// partial — fields it leaves out ride the defaults (and future params keep
// these kits loading, per the append-only rule).
export const BeatnikFactoryPresets: PresetEntry[] = [
  { name: "INIT", state: createBeatnikState() },
  {
    // Boomy and loose — low subby kick with a long tail, tony snare, roomy
    // clap, sloshy open hat, softened dynamics.
    name: "EIGHT",
    state: createBeatnikState({
      kick: { tune: { value: 25 }, punch: { value: 45 }, decay: { value: 95 }, level: { value: 105 } },
      snare: { tune: { value: 40 }, snap: { value: 55 }, decay: { value: 70 }, level: { value: 95 } },
      clap: { tone: { value: 45 }, decay: { value: 80 }, level: { value: 100 } },
      hats: {
        tone: { value: 54 },
        chDecay: { value: 50 },
        chLevel: { value: 85 },
        ohDecay: { value: 75 },
        ohLevel: { value: 85 },
        ohTone: { value: 48 },
      },
      tom: { tune: { value: 40 }, decay: { value: 80 }, level: { value: 95 } },
      rim: { tune: { value: 40 }, decay: { value: 50 }, level: { value: 90 } },
      ride: { tone: { value: 50 }, decay: { value: 70 }, level: { value: 80 } },
      crash: { tone: { value: 45 }, decay: { value: 75 }, level: { value: 85 } },
      out: { accent: { value: 80 } },
    }),
  },
  {
    // Punchy and bright — clicky kick, noisy tight snare, crisp clap,
    // ticking closed hat, full velocity dynamics.
    name: "NINE",
    state: createBeatnikState({
      kick: { tune: { value: 60 }, punch: { value: 100 }, decay: { value: 50 }, level: { value: 110 } },
      snare: { tune: { value: 70 }, snap: { value: 95 }, decay: { value: 45 }, level: { value: 105 } },
      clap: { tone: { value: 90 }, decay: { value: 40 }, level: { value: 100 } },
      hats: {
        tone: { value: 85 },
        chDecay: { value: 30 },
        chLevel: { value: 95 },
        ohDecay: { value: 50 },
        ohLevel: { value: 90 },
        ohTone: { value: 88 },
      },
      tom: { tune: { value: 75 }, decay: { value: 50 }, level: { value: 100 } },
      rim: { tune: { value: 70 }, decay: { value: 30 }, level: { value: 95 } },
      ride: { tone: { value: 80 }, decay: { value: 45 }, level: { value: 85 } },
      crash: { tone: { value: 75 }, decay: { value: 50 }, level: { value: 90 } },
      out: { accent: { value: 115 } },
    }),
  },
  {
    // The Amen break in single hits, every voice on a sample. The files keep
    // the break's own balance, so the default LEVEL (100) fits them all: it
    // puts the kick at -4.0 dBFS, the synth kick's own target. Two would
    // crowd the sum and sit lower: the crash (-0.3 dBFS in the file) and the
    // stab, a long bass note (-1.5 dBFS).
    name: "AMEN",
    state: createBeatnikState({
      tom: { smpLevel: { value: 80 } },
      crash: { smpLevel: { value: 76 } },
      samples: {
        voices: {
          kick: kitRef("amen-kick-1"),
          snare: kitRef("amen-snare-1"),
          clap: kitRef("amen-semi-snare-1"),
          ch: kitRef("amen-closed-hi-hat-1"),
          oh: kitRef("amen-open-hi-hat"),
          tom: kitRef("amen-bass-stab"),
          rim: kitRef("amen-semi-snare-3"),
          ride: kitRef("amen-closed-hi-hat-3"),
          crash: kitRef("amen-crash"),
        },
      },
    }),
  },
];
