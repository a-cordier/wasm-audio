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

import { Channel } from "../../midi/types";
import { SCALE_INTERVALS } from "../dischord/chords";
import {
  ConfigParam,
  CONFIG_PARAM_COUNT,
  DEFAULT_CONFIG,
  EmitOrder,
  GRID_TICKS,
  MAX_STRUM_MS,
  PATTERN_COUNT,
  RollmopsConfig,
  SwitchMode,
  VIEW_BARS,
  Voicing,
} from "./types";

/**
 * SharedArrayBuffer-backed config for the rollmops worklet.
 * Main thread writes; worklet reads once per quantum (no atomics needed — a
 * torn float is harmless for these parameters). The edit-time half (KEY,
 * SCALE, SNAP, GRID…) rides along unread by the worklet, so one path
 * sanitizes and serializes the whole config.
 *
 * Pattern length is deliberately absent: it is a per-pattern property and
 * lives in the pattern buffer.
 */
export class RollmopsConfigBuffer {
  readonly buffer: SharedArrayBuffer;
  private readonly view: Float32Array;

  constructor(buffer?: SharedArrayBuffer) {
    this.buffer = buffer ?? new SharedArrayBuffer(CONFIG_PARAM_COUNT * Float32Array.BYTES_PER_ELEMENT);
    this.view = new Float32Array(this.buffer);
    if (!buffer) {
      this.setConfig(DEFAULT_CONFIG);
      this.setActivePattern(0);
    }
  }

  setBpm(bpm: number): void {
    this.setClamped(ConfigParam.BPM, bpm, 20, 300);
  }

  setSwing(swing: number): void {
    this.setClamped(ConfigParam.SWING, swing, 0, 100);
  }

  setHuman(human: number): void {
    this.setClamped(ConfigParam.HUMAN, human, 0, 100);
  }

  setStrum(ms: number): void {
    this.setClamped(ConfigParam.STRUM, ms, 0, MAX_STRUM_MS);
  }

  setOrder(order: EmitOrder): void {
    this.view[ConfigParam.ORDER] = order === EmitOrder.BASS ? 1 : 0;
  }

  setOutputChannel(ch: Channel): void {
    this.view[ConfigParam.OUTPUT_CHANNEL] = ch;
  }

  setActivePattern(index: number): void {
    this.setIndex(ConfigParam.ACTIVE_PATTERN, index, 0, PATTERN_COUNT - 1);
  }

  setSwitchMode(mode: SwitchMode): void {
    this.view[ConfigParam.SWITCH_MODE] = mode === SwitchMode.CYCLE ? 1 : 0;
  }

  setMetronome(on: boolean): void {
    this.view[ConfigParam.METRONOME] = on ? 1 : 0;
  }

  setKey(key: number): void {
    this.setIndex(ConfigParam.KEY, key, 0, 11);
  }

  setScale(scale: number): void {
    this.setIndex(ConfigParam.SCALE, scale, 0, SCALE_INTERVALS.length - 1);
  }

  setSnap(on: boolean): void {
    this.view[ConfigParam.SNAP] = on ? 1 : 0;
  }

  setGrid(index: number): void {
    this.setIndex(ConfigParam.GRID, index, 0, GRID_TICKS.length - 1);
  }

  setVoices(voices: number): void {
    this.setIndex(ConfigParam.VOICES, voices, 3, 5);
  }

  setVoicing(voicing: Voicing): void {
    this.view[ConfigParam.VOICING] = voicing === Voicing.SMOOTH ? 1 : 0;
  }

  setView(index: number): void {
    this.setIndex(ConfigParam.VIEW, index, 0, VIEW_BARS.length - 1);
  }

  getActivePattern(): number {
    return Math.round(this.view[ConfigParam.ACTIVE_PATTERN]);
  }

  getGridTicks(): number {
    return GRID_TICKS[this.view[ConfigParam.GRID]];
  }

  setConfig(config: RollmopsConfig): void {
    this.setBpm(config.bpm);
    this.setSwing(config.swing);
    this.setHuman(config.human);
    this.setStrum(config.strum);
    this.setOrder(config.order);
    this.setOutputChannel(config.outputChannel);
    this.setSwitchMode(config.switchMode);
    this.setMetronome(config.metronome);
    this.setKey(config.key);
    this.setScale(config.scale);
    this.setSnap(config.snap);
    this.setGrid(config.grid);
    this.setVoices(config.voices);
    this.setVoicing(config.voicing);
    this.setView(config.view);
  }

  getConfig(): RollmopsConfig {
    return {
      bpm: this.view[ConfigParam.BPM],
      swing: this.view[ConfigParam.SWING],
      human: this.view[ConfigParam.HUMAN],
      strum: this.view[ConfigParam.STRUM],
      order: (this.view[ConfigParam.ORDER] === 1 ? 1 : 0) as EmitOrder,
      outputChannel: this.view[ConfigParam.OUTPUT_CHANNEL] as Channel,
      switchMode: (this.view[ConfigParam.SWITCH_MODE] === 1 ? 1 : 0) as SwitchMode,
      metronome: this.view[ConfigParam.METRONOME] === 1,
      key: this.view[ConfigParam.KEY],
      scale: this.view[ConfigParam.SCALE],
      snap: this.view[ConfigParam.SNAP] === 1,
      grid: this.view[ConfigParam.GRID],
      voices: this.view[ConfigParam.VOICES],
      voicing: (this.view[ConfigParam.VOICING] === 1 ? 1 : 0) as Voicing,
      view: this.view[ConfigParam.VIEW],
    };
  }

  // A NaN would survive Math.min/max and poison the worklet's clock: a write
  // that is not a number is ignored.
  private setClamped(param: ConfigParam, value: number, min: number, max: number): void {
    if (!Number.isFinite(value)) return;
    this.view[param] = Math.max(min, Math.min(max, value));
  }

  private setIndex(param: ConfigParam, value: number, min: number, max: number): void {
    this.setClamped(param, Math.round(value), min, max);
  }
}
