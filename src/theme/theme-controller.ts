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

import { themes, ThemeId } from "./tokens.css";

let activeSheet: CSSStyleSheet | null = null;

export function setTheme(id: ThemeId) {
  const css = themes[id];
  if (!css) return;

  if (!activeSheet) {
    activeSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, activeSheet];
  }
  activeSheet.replaceSync(css);
  document.body.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue("--body-background").trim();
}

/**
 * The pre-session default. daw-element's connectedCallback applies the
 * stored skin SYNCHRONOUSLY during its upgrade — which the import graph
 * runs before main.ts's body — so the default only lands when nothing has
 * applied a theme yet, never over a restored one.
 */
export function initTheme() {
  if (!activeSheet) setTheme("dark");
}

/** A stored theme id is only a theme id if a sheet carries it. */
export function sanitizeThemeId(raw: unknown): ThemeId {
  return typeof raw === "string" && raw in themes ? (raw as ThemeId) : "dark";
}

/** The SIZE stepper's stops (UI-ROADMAP U2): a stepper, not a zoom. */
export const DENSITY_STEPS = [1, 0.9, 0.8] as const;

/** A stored density is only a density if it is one of the stops. */
export function sanitizeDensity(raw: unknown): number {
  return typeof raw === "number" && DENSITY_STEPS.some((d) => Math.abs(d - raw) < 1e-3)
    ? raw
    : 1;
}

/**
 * The density axis: every em-based size rides daw-element's host font-size
 * (calc(1rem * --density)), every px size token is multiplied by --density
 * where the shared primitives consume it. The override lives on the document
 * root so both shadow and light trees see one value.
 */
export function setDensity(density: number) {
  const value = sanitizeDensity(density);
  if (value === 1) document.documentElement.style.removeProperty("--density");
  else document.documentElement.style.setProperty("--density", String(value));
}
