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

import { pluginRegistry } from "../../core/plugin-registry";
import { RudimentController } from "./rudiment-controller";
import "./ui/rudiment-element";

pluginRegistry.register({
  descriptor: {
    id: "rudiment",
    name: "RUDIMENT",
    kind: "sequencer",
    accent: "var(--rudiment-accent)",
    type: "midi-source",
  },
  controllerFactory: (ctx) => new RudimentController(ctx),
  elementTag: "rudiment-element",
  workletModules: ["rudiment-processor.js"],
  // Lane notes default to DRUMLIN's receive notes: wire to one if mounted.
  preferredTarget: "drumlin",
  // Same shift as drumlin, so KB-armed capture fingers the same kit map
  // (W lands on the kick at 36, not an unmapped C3).
  keyboardOctaveShift: -12,
});
