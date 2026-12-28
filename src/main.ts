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
import { initTheme } from "./theme/theme-controller";
import "./components/registry";
import "./components/daw-element";

// The pre-session default; daw-element applies the stored skin (ui.theme)
// in its session-load path, behind the power overlay. The THEME stepper in
// the global menu is the picker.
initTheme();

// Dev handle (U9, eye decision — the __setTheme idiom): velocity→brightness
// on sequels/dischord pads, parked behind a :root var until the owner's eye
// picks a side. ON, a pad's depth is its velocity (the rudiment soft/mid/acc
// idiom, continuous) and CHANCE moves from background to opacity. Never
// persisted, never shipped as chrome.
(window as unknown as { __setVelShade: (on: boolean) => void }).__setVelShade = (on) =>
  document.documentElement.style.setProperty("--vel-shade", on ? "1" : "0");
