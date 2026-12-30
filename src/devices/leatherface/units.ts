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

// The GRIND knobs, raw 0..127, in the units the processor maps them to
// (crushScale, holdHz, dutyShare and sawHz in leatherface-processor.js — keep in
// step by hand).
const MIN_BITS = 3;
const BITS_SPAN = 13;
const MAX_HOLD_HZ = 44100;
const MIN_HOLD_HZ = 500;
const MIN_DUTY = 5;
const DUTY_SPAN = 90;
const MIN_SAW_HZ = 20;
const MAX_SAW_HZ = 400;

const knobRange = (raw: number) => Math.max(0, Math.min(127, Math.round(raw)));
const leadingNumber = (text: string) => Number.parseFloat(text.replace(",", "."));

export const formatBits = (raw: number): string => `${(MIN_BITS + BITS_SPAN * (raw / 127) ** 2).toFixed(1)} bit`;

export const parseBits = (text: string): number | null => {
  const bits = leadingNumber(text);
  return Number.isNaN(bits) ? null : knobRange(Math.sqrt(Math.max(0, bits - MIN_BITS) / BITS_SPAN) * 127);
};

/** CRUSH's sample rate; at the top every sample passes. */
export const formatHold = (raw: number): string => {
  if (raw >= 127) return "OFF";
  const hz = MIN_HOLD_HZ * Math.pow(MAX_HOLD_HZ / MIN_HOLD_HZ, raw / 127);
  return hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`;
};

/** "4.7 kHz", "4.7k", "800 Hz" or "800". */
export const parseHold = (text: string): number | null => {
  if (/^\s*off\s*$/i.test(text)) return 127;
  const value = leadingNumber(text);
  if (Number.isNaN(value) || value <= 0) return null;
  const hz = /k/i.test(text) ? value * 1000 : value;
  return knobRange((127 * Math.log(hz / MIN_HOLD_HZ)) / Math.log(MAX_HOLD_HZ / MIN_HOLD_HZ));
};

export const formatDuty = (raw: number): string => `${Math.round(MIN_DUTY + (DUTY_SPAN * raw) / 127)} %`;

export const parseDuty = (text: string): number | null => {
  const percent = leadingNumber(text);
  return Number.isNaN(percent) ? null : knobRange(((percent - MIN_DUTY) / DUTY_SPAN) * 127);
};

export const formatSawFreq = (raw: number): string =>
  `${Math.round(MIN_SAW_HZ * Math.pow(MAX_SAW_HZ / MIN_SAW_HZ, raw / 127))} Hz`;

export const parseSawFreq = (text: string): number | null => {
  const hz = leadingNumber(text);
  if (Number.isNaN(hz) || hz <= 0) return null;
  return knobRange((127 * Math.log(hz / MIN_SAW_HZ)) / Math.log(MAX_SAW_HZ / MIN_SAW_HZ));
};

export const formatSawDepth = (raw: number): string => `${Math.round((100 * raw) / 127)} %`;

export const parseSawDepth = (text: string): number | null => {
  const percent = leadingNumber(text);
  return Number.isNaN(percent) ? null : knobRange((percent / 100) * 127);
};
