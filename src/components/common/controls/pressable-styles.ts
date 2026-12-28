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
import { css } from "lit";

/**
 * U9 — every pressable answers the hand. One shared sheet for the states
 * the button idioms were missing app-wide: hover brightens (or, on light
 * aluminum, shades — the DELTA is the theme's call, via the
 * `--pressable-*-brightness` tokens), pressed shades harder and sinks
 * half a pixel. `filter: brightness` is proportional, so a lit CLK, a
 * ghost-opacity toggle and a charcoal stepper all answer without any
 * per-state colors.
 *
 * Shadow DOM means no global sheet can reach a component, so every
 * component that renders a <button> prepends this to its `styles` array:
 *
 *   static styles = [pressableStyles, css`...`];
 *
 * The selectors are wrapped in `:where()` (zero specificity beyond the
 * element + pseudo-class), so ANY component rule — even a bare class —
 * overrides or extends them; disabled buttons stay inert (ghosting is
 * the not-touchable signal, U9's other half).
 */
export const pressableStyles = css`
  button:where(:not(:disabled)):hover {
    filter: brightness(var(--pressable-hover-brightness));
  }

  button:where(:not(:disabled)):active {
    filter: brightness(var(--pressable-active-brightness));
    transform: translateY(0.5px);
  }
`;
