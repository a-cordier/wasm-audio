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

// PEAK's knob, raw 0..127: 0 = off, then −42…+6 dB. The processor maps it by
// the same line (peakLevel in leatherface-processor.js — keep in step by hand).
const FLOOR_DB = -42;
const SPAN_DB = 48;

export const formatPeak = (raw: number): string => {
  if (raw <= 0) return "OFF";
  const db = FLOOR_DB + ((raw - 1) / 126) * SPAN_DB;
  return `${db >= 0.05 ? "+" : ""}${db.toFixed(1)} dB`;
};

export const parsePeak = (text: string): number | null => {
  if (/^\s*off\s*$/i.test(text)) return 0;
  const db = Number.parseFloat(text.replace(",", ".").replace("−", "-"));
  if (Number.isNaN(db)) return null;
  return Math.max(1, Math.min(127, Math.round(1 + ((db - FLOOR_DB) / SPAN_DB) * 126)));
};
