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
import { LeatherfaceController } from "./leatherface-controller";
import "./ui/leatherface-element";

pluginRegistry.register({
  descriptor: {
    id: "leatherface",
    name: "LEATHERFACE",
    kind: "effect",
    accent: "var(--leatherface-accent)",
    type: "instrument",
    naturalWidth: true,
  },
  controllerFactory: (audioContext: AudioContext) => new LeatherfaceController(audioContext),
  elementTag: "leatherface-element",
  workletModules: ["leatherface-processor.js"],
});
