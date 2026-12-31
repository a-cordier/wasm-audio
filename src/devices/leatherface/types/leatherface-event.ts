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

export enum LeatherfaceEvent {
  /** A clock or blade param changed (detail: { clock, blades }, whole). */
  PARAMS = "leatherface:params",
  /** The clock the device runs on started, stopped or changed tempo, the
   * master's or its own (detail: { running, bpm }). */
  CLOCK = "leatherface:clock",
  /** Pattern cells or its length changed (read the controller for them;
   * detail: { replaced }, true when another pattern took the old one's place). */
  PATTERN = "leatherface:pattern",
  /** The worklet took a mute, or lifted it (detail: { muted }). */
  MUTE = "leatherface:mute",
  /** The blend section changed (detail: the section), or the device moved
   * between its SEND loop and an insert (detail: the section, unchanged). */
  BLEND = "leatherface:blend",
}
