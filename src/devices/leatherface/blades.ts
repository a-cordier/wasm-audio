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

import { ControlID } from "../../control/types";
import type { BladeName } from "./types/leatherface-state";
import {
  formatBits,
  formatDuty,
  formatHold,
  formatSawDepth,
  formatSawFreq,
  parseBits,
  parseDuty,
  parseHold,
  parseSawDepth,
  parseSawFreq,
} from "./units";

/** A continuous setting of one blade: a knob on its strip and an address. */
export interface BladeKnob {
  /** The field in the blade's state section. */
  key: string;
  label: string;
  controlId: ControlID;
  /** The readout's unit and typed entry, where there is one (units.ts). */
  format?: (raw: number) => string;
  parse?: (text: string) => number | null;
  /** What the transport's readout says before the label, in place of the
   * device's name. */
  readoutLabel?: string;
}

/** A discrete setting of one blade: an LCD stepper beside LEN, no address. */
export interface BladeStepper {
  key: string;
  label: string;
  min: number;
  max: number;
  text: (value: number) => string;
  title: string;
}

export interface BladeSpec {
  name: BladeName;
  label: string;
  chance: ControlID;
  trig: ControlID;
  /** What TRIG does with it. */
  trigTitle: string;
  steppers: readonly BladeStepper[];
  knobs: readonly BladeKnob[];
}

/**
 * The blades, in row order. One entry here is a grid row, its odds, its strip
 * and its learn addresses; the DSP is its entry in the processor's CUT_BLADES,
 * or its Grinder there.
 */
export const BUILT_BLADES: readonly BladeSpec[] = [
  {
    name: "repeat",
    label: "REPEAT",
    chance: ControlID.LF_CHANCE,
    trig: ControlID.LF_TRIG,
    trigTitle: "Seize the last step and repeat it now",
    steppers: [],
    knobs: [
      { key: "decay", label: "DECAY", controlId: ControlID.LF_DECAY },
      { key: "pitch", label: "PITCH", controlId: ControlID.LF_PITCH },
      { key: "rev", label: "REV", controlId: ControlID.LF_REV },
    ],
  },
  {
    name: "reverse",
    label: "REVERSE",
    chance: ControlID.LF_REVERSE_CHANCE,
    trig: ControlID.LF_REVERSE_TRIG,
    trigTitle: "Play what just went by backwards now",
    steppers: [],
    knobs: [],
  },
  {
    name: "stop",
    label: "STOP",
    chance: ControlID.LF_STOP_CHANCE,
    trig: ControlID.LF_STOP_TRIG,
    trigTitle: "Slow the sound to a halt now",
    steppers: [
      {
        key: "brake",
        label: "BRAKE",
        min: 1,
        max: 8,
        text: (eighths) => ["", "1/8", "1/4", "3/8", "1/2", "5/8", "3/4", "7/8", "FULL"][eighths],
        title: "How much of the block the sound takes to stop; the rest is silent",
      },
    ],
    knobs: [{ key: "curve", label: "CURVE", controlId: ControlID.LF_STOP_CURVE }],
  },
  {
    name: "stretch",
    label: "STRETCH",
    chance: ControlID.LF_STRETCH_CHANCE,
    trig: ControlID.LF_STRETCH_TRIG,
    trigTitle: "Slow the sound down, pitch kept, now",
    steppers: [
      {
        key: "ratio",
        label: "RATIO",
        min: 1,
        max: 4,
        text: (ratio) => ["", "×2", "×4", "×8", "HOLD"][ratio],
        title: "How many times slower; HOLD stays on the first grain",
      },
      {
        key: "grainDiv",
        label: "GRAIN",
        min: 0,
        max: 5,
        text: (grainDiv) => `÷${1 << grainDiv}`,
        title: "The length of a grain, as a share of the step",
      },
    ],
    knobs: [],
  },
  {
    name: "shuffle",
    label: "SHUFFLE",
    chance: ControlID.LF_SHUFFLE_CHANCE,
    trig: ControlID.LF_SHUFFLE_TRIG,
    trigTitle: "Replay the last steps in another order now",
    steppers: [
      {
        key: "order",
        label: "ORDER",
        min: 0,
        max: 1,
        text: (order) => ["SWAP", "BACK"][order],
        title: "SWAP trades neighbours (2 1 4 3), BACK plays last to first (4 3 2 1)",
      },
    ],
    knobs: [],
  },
  {
    name: "crush",
    label: "CRUSH",
    chance: ControlID.LF_CRUSH_CHANCE,
    trig: ControlID.LF_CRUSH_TRIG,
    trigTitle: "Crush whatever is playing now",
    steppers: [],
    knobs: [
      { key: "bits", label: "BITS", controlId: ControlID.LF_CRUSH_BITS, format: formatBits, parse: parseBits },
      { key: "rate", label: "RATE", controlId: ControlID.LF_CRUSH_RATE, format: formatHold, parse: parseHold },
    ],
  },
  {
    name: "gate",
    label: "GATE",
    chance: ControlID.LF_GATE_CHANCE,
    trig: ControlID.LF_GATE_TRIG,
    trigTitle: "Chop whatever is playing now",
    steppers: [
      {
        key: "rate",
        label: "RATE",
        min: 1,
        max: 8,
        text: (pulses) => `÷${pulses}`,
        title: "How many pulses a step is cut into",
      },
    ],
    knobs: [{ key: "duty", label: "DUTY", controlId: ControlID.LF_GATE_DUTY, format: formatDuty, parse: parseDuty }],
  },
  {
    name: "saw",
    label: "SAW",
    chance: ControlID.LF_SAW_CHANCE,
    trig: ControlID.LF_SAW_TRIG,
    trigTitle: "Saw through whatever is playing now",
    steppers: [],
    knobs: [
      { key: "freq", label: "FREQ", controlId: ControlID.LF_SAW_FREQ, format: formatSawFreq, parse: parseSawFreq },
      {
        key: "depth",
        label: "DEPTH",
        controlId: ControlID.LF_SAW_DEPTH,
        format: formatSawDepth,
        parse: parseSawDepth,
        // The grid's drag reads "LEATHERFACE DEPTH": this one is the blade's own.
        readoutLabel: "SAW",
      },
    ],
  },
];
