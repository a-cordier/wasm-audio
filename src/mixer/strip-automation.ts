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

import { Plugin, PluginDescriptor, Learnable, LearnableParam } from "../core/types";
import { ControlID } from "../control/types";
import { faderToGain } from "./fader-law";
import { EQ_GAIN_DB, normToEqMidFreq } from "./types";
import type { MixerEngine, MixerChannel } from "./mixer-engine";

/**
 * The desk under MOTION (roadmap item 25): every mixer strip is an
 * automation target. One adapter per live channel enters the ParamDirectory
 * under a strip-scoped address id — the engine registers it in addChannel
 * and withdraws it in removeChannel (aux strips ride the same calls), so
 * strip addresses are born and die with ROUTING, not with plugin mounts.
 *
 * The adapter is the whole bridge: handleControlChange maps raw 0..127
 * exactly as the board's own controls do (the fader law for LEVEL, the log
 * sweep for the mid FREQ) into the engine's existing ramped setters
 * (setTargetAtTime — an automated sweep is as click-free as a drag), and
 * getState exposes the live strip record so the directory's rest-value
 * holds work on strips as they do on devices: automation never dirties a
 * preset, and a save never bakes a mid-sweep value. Sends keep the DAG
 * rule for free — a refused edge dies inside engine.setSend, leaving the
 * directory write as inert as the ghosted knob.
 */

/** The ParamDirectory address id of a strip (channel ids are slot ids, or
 * `slot:voice` for separate outs — the prefix keeps them off the device's
 * own directory entry, which is keyed by the bare slot id). */
export const stripTargetId = (channelId: string) => `mix:${channelId}`;

/**
 * Send knobs are per mounted effect loop, so their control ids are dynamic:
 * MIX_SEND_BASE + the numeric suffix of the effect's slot id ("slot-7" → 7).
 * Slot ids persist with the session, so a stored binding or MOTION target
 * finds the same loop across reloads; the base clears the ControlID enum by
 * a wide margin.
 */
export const MIX_SEND_BASE = 4096;

export function sendControlId(effectSlotId: string): number | null {
  const n = Number(effectSlotId.replace(/^slot-/, ""));
  return Number.isInteger(n) && n >= 0 ? MIX_SEND_BASE + n : null;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const rawToNorm = (raw: number) => clamp01(raw / 127);

export class StripAutomationTarget implements Plugin, Learnable {
  readonly descriptor: PluginDescriptor = {
    id: "mixer-strip",
    name: "MIXER STRIP",
    kind: "module",
    type: "control",
  };

  constructor(
    private readonly engine: MixerEngine,
    private readonly channel: MixerChannel,
    /** Board refresh: a directory write moves engine state behind the
     * board's back — this nudges the strip UI to follow the sweep. */
    private readonly onWrite: () => void
  ) {}

  // Plugin lifecycle is owned by the engine's channel lifecycle — the
  // directory never calls these on a strip.
  init(): void {}
  dispose(): void {}
  loadState(): void {}

  /** The live strip record — the directory's holds learn their leaves and
   * read park/rest values from it (it clones before mutating). */
  getState(): unknown {
    return this.channel.strip;
  }

  getLearnableParams(): LearnableParam[] {
    const params: LearnableParam[] = [
      { id: ControlID.MIX_LEVEL, name: "LEVEL" },
      { id: ControlID.MIX_PAN, name: "PAN" },
      { id: ControlID.MIX_EQ_HI, name: "EQ HI" },
      { id: ControlID.MIX_EQ_MID, name: "EQ MID" },
      { id: ControlID.MIX_EQ_FREQ, name: "EQ FREQ" },
      { id: ControlID.MIX_EQ_LO, name: "EQ LO" },
    ];
    for (const bus of this.engine.sends) {
      // A return never sends to its own loop — that knob is permanently
      // dead, so it is not an address. DAG-refused edges stay listed: they
      // are conditional (ghosted on the board), and writes to them are inert.
      if (bus.effectSlotId === this.channel.slotId) continue;
      const id = sendControlId(bus.effectSlotId);
      if (id !== null) params.push({ id, name: `SEND ${bus.label}` });
    }
    return params;
  }

  handleControlChange(controlId: number, value: number): void {
    const id = this.channel.slotId;
    const norm = rawToNorm(value);
    switch (controlId) {
      case ControlID.MIX_LEVEL:
        // Raw is fader THROW: through the desk law, exactly as a drag.
        this.engine.setGain(id, faderToGain(norm));
        break;
      case ControlID.MIX_PAN:
        this.engine.setPan(id, norm * 2 - 1);
        break;
      case ControlID.MIX_EQ_HI:
        this.engine.setEq(id, "high", norm * 2 * EQ_GAIN_DB - EQ_GAIN_DB);
        break;
      case ControlID.MIX_EQ_MID:
        this.engine.setEq(id, "mid", norm * 2 * EQ_GAIN_DB - EQ_GAIN_DB);
        break;
      case ControlID.MIX_EQ_FREQ:
        this.engine.setEq(id, "midFreq", normToEqMidFreq(norm));
        break;
      case ControlID.MIX_EQ_LO:
        this.engine.setEq(id, "low", norm * 2 * EQ_GAIN_DB - EQ_GAIN_DB);
        break;
      default: {
        if (controlId < MIX_SEND_BASE) return;
        const bus = this.engine.sends.find((b) => sendControlId(b.effectSlotId) === controlId);
        if (!bus) return; // the loop unmounted under a stored address — inert
        // setSend owns the DAG rule: a refused return→effect edge returns
        // without touching state, so this write is as inert as the ghost.
        this.engine.setSend(id, bus.effectSlotId, norm);
      }
    }
    this.onWrite();
  }
}
