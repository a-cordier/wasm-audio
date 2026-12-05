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
import { GrainfieldController } from "./grainfield-controller";
import "./ui/grainfield-element";

// NOTE: the worklet file ("grainfield-processor.js") is registered in
// vite.config.ts's `workletFiles` map — without it addModule() 404s.
pluginRegistry.register({
  descriptor: {
    id: "grainfield",
    name: "GRAINFIELD",
    kind: "instrument",
    accent: "var(--grainfield-accent)",
    type: "instrument",
  },
  controllerFactory: (ctx) => new GrainfieldController(ctx),
  elementTag: "grainfield-element",
  workletModules: ["grainfield-processor.js", "grainfield-recorder.js"],
  keyboardOctaveShift: 0,
  collectSampleIds: (state) => {
    const id = (state as { sample?: { id?: unknown } } | null)?.sample?.id;
    return typeof id === "string" && id.length > 0 ? [id] : [];
  },
});
