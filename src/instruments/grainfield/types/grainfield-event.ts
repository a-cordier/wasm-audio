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

export enum GrainfieldEvent {
  SAMPLE = "GF_SAMPLE", // {status, name, peaks?, duration?}
  GRAIN = "GF_GRAIN",
  FIELD = "GF_FIELD",
  AMP = "GF_AMP",
  NOTE_ON = "GF_NOTE_ON",
  NOTE_OFF = "GF_NOTE_OFF",
  // Capture gesture lifecycle: {phase, mode, playing, flash?}. Separate
  // from SAMPLE on purpose — a failed capture never touches the loaded
  // sample's status.
  CAPTURE = "GF_CAPTURE",
}

/** LCD vocabulary for the sample slot — statuses, never prose. */
export type SampleStatus = "empty" | "loading" | "ready" | "missing" | "too-big" | "error";
