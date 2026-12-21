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

/*
 * The skin layer (UI-ROADMAP U1). Three token classes, three rules:
 *
 *   1. COLOR tokens live here and ONLY here, defined in every sheet —
 *      components reference them with no fallback (the sheet is adopted in
 *      main.ts before any element mounts, so fallbacks are dead code that
 *      lies the moment a theme changes). check:conventions enforces both
 *      directions: no color literals outside src/theme/, and every sheet
 *      defines the same token names (parity — a new token lands everywhere
 *      or nowhere).
 *   2. STRUCTURAL tokens (sizes, widths, timing) are shared across themes
 *      via `structuralTokens` below. Primitive-level defaults
 *      (`var(--knob-size, 40px)`) stay in the components — the per-device
 *      configurability pattern — because they carry no color.
 *   3. RUNTIME channels (--in-level, --meter-level, --cols…) are data, not
 *      theme business; they never appear here.
 */

/* Shared by every theme: layout geometry is not a skin decision. */
const structuralTokens = `
    /* The density axis (U2). One multiplier, two riders: the em cascade
       (daw-element's host font-size is calc(1rem * --density), so every
       em-based font and spacing follows), and the shared primitives (knob,
       fader, LCD, icons, selector buttons…), which multiply their px size
       tokens by --density at CONSUMPTION — so every declaration, present
       and future, rides the axis without calc() at the declaring site, and
       nothing can double-scale. The SIZE stepper overrides --density on
       document.documentElement; it is ui chrome (persists on the session,
       never travels with presets). */
    --density: 1;
    /* The spacing scale — em, so it rides the density cascade by itself.
       Panels adopt these instead of raw em as the space passes (U3–U5)
       touch each zone; new code starts on them. */
    --space-2xs: 0.2em;
    --space-xs: 0.3em;
    --space-sm: 0.45em;
    --space-md: 0.6em;
    --space-lg: 0.8em;
    --space-xl: 1.2em;
    --control-label-font-size: 0.8em;
    --lcd-font-size: 10px;
    --lcd-width-default: min(120px, 100%);
    --control-size-lg: 50px;
    --control-size-md: 40px;
    --control-size-sm: 30px;
    --rack-slot-width: calc(650px + 3em);
    --mixer-strip-max-width: 96px;
    --ui-transition-time: 0.4s;
    /* Legacy optional hook on selector buttons: nothing sets it today, so it
       must resolve to none (an unset var() would kill the declaration). */
    --box-shadow: none;
`;

/* DARK: the same TE hardware language as LIGHT, on the night chassis —
   warm near-black surfaces, off-white silkscreen, dark knob bodies with a
   light indicator, white legends on black displays, and the one lit
   color: the signature orange (steps, solo, play). De-blued from the
   original dark skin. The per-device camaïeu tints carry over — they were
   already neutral charcoal — and instrument accents keep their vivid
   cross-theme hues: on a dark ground they need the luminance. MIDI-learn
   is TE blue, lifted to read against the night chassis. */
const darkColors = `
    --darker: #141518;
    --dark-secondary: #1c1e21;
    --medium: #2e3136;
    --light-secondary: #d6d5d1;
    --lighter: #f2f1ec;
    /* Off-white for labels: luminous but never a hard white, warmed to
       match the chassis rather than the old blue cast. */
    --moonbeam: #e9e8e3;
    /* Muted hardware-silkscreen grey: secondary labels on neutral panels. */
    --text-dim: #85878a;
    /* One red family for destructive/hot states: eject, mute, meter clip. */
    --danger: #e0402e;
    --rec-color: #e03418;
    --preset-warn-color: #e05a4e;
    --shadow-color: rgba(0, 0, 0, 0.5);

    /* Legacy primitive defaults (keys, selector buttons, icons): the values
       the primitives carried as fallbacks before the theme owned them. */
    --light-color: #9b9da0;
    --button-border-color: #4a4c50;
    --led-label-color: #111;
    --primary-color: #9b9da0;
    --control-background-color: #3a3c40;
    --stroke-color: #000;

    /* Dark TE knobs, night chassis: the gear ring sits a step above the
       panel, the cap a step below — the light notch does the reading. */
    --control-hander-color-focused: #4d5157;
    --control-handle-color: #3f4247;
    --control-cursor-color: #f2f1ec;
    --control-top-color: #101113;
    --control-label-color: var(--moonbeam);
    /* Tucked into the box, as deployed: the off-white silkscreen stays
       legible over the dark gear teeth, so dark keeps the compact stack
       (light needs real clearance — dark ink on a visible gear). */
    --knob-label-gap: -5px;

    --button-disposed-background-color: #33363b;
    --button-disposed-label-color: #f2f1ec;
    --button-active-background-color: #0c0d0e;
    --button-active-label-color: #ff4d00;
    --button-border: 1px solid #44464b;

    --key-sharp-color: #111214;
    --key-whole-color: #e9e8e3;
    --keyboard-panel-color: #1c1e21;

    /* TE displays, night: the same white legends on near-black, the same
       signature-orange lit state — steps, solo, the play button. */
    --lcd-led-on-color: #ff4d00;
    --lcd-led-off-color: rgba(255, 77, 0, 0.12);
    --lcd-led-border-radius: 20%;
    --lcd-screen-border-color: #3a3c3e;
    --lcd-screen-border-radius: 0;
    --lcd-screen-background: #0e0f11;
    --lcd-text-color: #f2f1ec;

    /* Translucent orange washes: selection overlays, drop outlines. */
    --led-veil: rgba(255, 77, 0, 0.3);
    --led-veil-strong: rgba(255, 77, 0, 0.55);
    /* Learn stays TE blue, lifted to read on the dark ground. */
    --learn-pending: rgba(70, 135, 255, 0.7);
    --learn-pending-dim: rgba(70, 135, 255, 0.3);

    --main-panel-color: #161719;
    --main-panel-label-font-family: "Bungee Outline", cursive;
    --main-panel-label-color: var(--lighter);

    /* Poly-ticks: neutral charcoal panels with a faint per-section tint,
       unified by --poly-accent (cyan). Kept subtle so sections stay
       color-coded without the old vivid saturation. */
    --poly-accent: #2cc5c0;
    --oscillator-panel-color: #2b322f;
    --oscillator-mix-panel-color: var(--oscillator-panel-color);
    --envelope-panel-color: var(--oscillator-panel-color);
    --filter-panel-color: #33322a;
    --filter-mod-panel-color: var(--filter-panel-color);
    --lfo-panel-color: #342b2f;
    --voice-config-panel-color: #2f2c37;
    --space-panel-color: #2e3133;
    /* Poly-ticks' modern-hardware greys (buttons, LCD bezels, toggles). */
    --poly-hw-label: #9aa0a6;
    --poly-hw-lcd-border: #55575b;
    --poly-hw-active-bg: #24272b;
    --poly-hw-raised: #3a3b3f;
    --poly-hw-border: #4a4b50;
    --poly-hw-toggle-bg: #1e2023;
    /* Neutral charcoal base, matching monolog/poly-ticks panels rather than the
       blue-cast base neutrals; the green LCD stays as sequels' accent. The
       per-zone tokens below are a faint camaïeu over this base — same tonal
       weight, each nudged toward the hue that fits its function. */
    --sequencer-panel-color: #2f2f31;
    --seq-transport-panel-color: #33302a; /* warm  — transport / clock */
    --seq-pattern-panel-color: #2b2f34;   /* steel — pattern banks & slots */
    --seq-generate-panel-color: #2b322e;  /* teal  — Euclid generator */
    --seq-steps-panel-color: #2f332c;     /* green — step canvas / pads */

    /* Template (reference instrument): violet accent + three-zone camaïeu. */
    --template-accent: #b57edc;
    --template-osc-panel-color: #302e33;
    --template-amp-panel-color: #2d2f30;
    --template-lfo-panel-color: #2e2d32; /* dusk — modulation */

    /* GRAINFIELD (granular sampler): sage accent + four-zone camaïeu. */
    --grainfield-accent: #a8c686;
    --grainfield-sample-panel-color: #2d312e; /* moss — the source */
    --grainfield-grain-panel-color: #2f2f33;  /* dusk — the cloud */
    --grainfield-field-panel-color: #32302e;  /* earth — placement */
    --grainfield-amp-panel-color: #302e32;    /* violet — output */
    --grainfield-wave-bed-color: #232324;

    /* MONOLOG: grey Moog-style hardware — deliberately untinted by theme. */
    --monolog-panel-color: #1a1a1a;
    --monolog-osc-panel-color: #2e2e2e;
    --monolog-filter-panel-color: #383830;
    --monolog-env-panel-color: #30302c;
    --monolog-lfo-panel-color: #2c2c28;
    --monolog-perf-panel-color: #333333;
    --monolog-accent: #F5DF4D;
    --monolog-hw-bg: #2a2a2a;
    --monolog-hw-raised: #4a4a4a;
    --monolog-hw-border: #5a5a5a;
    --monolog-hw-label: var(--text-dim);

    /* DRUMLIN (drum synth): 808-orange accent + per-voice camaïeu. */
    --drumlin-accent: #e8833a;
    --drumlin-kick-panel-color: #332c2a;  /* warm red-brown — the boom */
    --drumlin-snare-panel-color: #2e3033; /* steel          — the crack */
    --drumlin-clap-panel-color: #33312a;  /* sand           — hand noise */
    --drumlin-hats-panel-color: #2c3133;  /* cold metal     — the bank */
    --drumlin-tom-panel-color: #312e2a;   /* earth          — skins */
    --drumlin-rim-panel-color: #33302e;   /* wood on metal  — the stick */
    --drumlin-ride-panel-color: #2e3231;  /* cool bronze    — the ping */
    --drumlin-crash-panel-color: #343129; /* bright brass   — the wash */
    --drumlin-out-panel-color: #2f2f31;   /* neutral        — output */

    /* DISCHORD (chord sequencer): indigo-violet accent + per-zone camaïeu. */
    --dischord-accent: #8e7cf0;
    --dischord-panel-color: #2f2f31;
    --dischord-transport-panel-color: #33302a; /* warm   — transport / clock */
    --dischord-harmony-panel-color: #312e37;   /* violet — key, scale, voicing */
    --dischord-pattern-panel-color: #2b2f34;   /* steel  — pattern banks & slots */
    --dischord-steps-panel-color: #2f2f35;     /* cool   — step canvas */
    --dischord-miss-color: #d64545;

    /* RUDIMENT (drum sequencer): magenta accent + per-zone camaïeu. */
    --rudiment-accent: #e0559a;
    --rudiment-panel-color: #2f2f31;
    --rudiment-transport-panel-color: #33302a; /* warm    — transport / clock */
    --rudiment-pattern-panel-color: #2b2f34;   /* steel   — pattern banks & slots */
    --rudiment-lane-panel-color: #332e32;      /* rose    — lane setup */
    --rudiment-grid-panel-color: #302e33;      /* plum    — the hit canvas */
    /* Grid cells, themed outright: the role fallbacks collide here (alt
       fell on --medium, which is the panel's own weight) — the 4-step
       alternation must read at a glance. */
    --rudiment-cell-color: #1a1b1e;
    --rudiment-cell-alt-color: #45484f;
    --rudiment-miss-color: #d64545;

    --panel-wrapper-label-color: var(--moonbeam);

    --row-toggle-bg: var(--medium);
    --row-toggle-icon-color: var(--light-secondary);

    --body-background: #0f1013;

    --mixer-bg: #121316;
    --mixer-strip-bg: #1d1f22;
    --mixer-strip-border: 1px solid #2e3136;
    --mixer-label-color: var(--light-secondary);
    --mixer-fader-track: #2e3136;
    --mixer-fader-thumb: #e9e8e3;
    --mixer-meter-bg: #0e0f11;
    --mixer-meter-green: #6abf4b;
    --mixer-meter-yellow: #e0a500;
    --mixer-meter-red: var(--danger);
    --mixer-mute-active: var(--danger);
    --mixer-solo-active: #ff4d00;
    --mixer-btn-bg: #2e3136;
    --mixer-btn-color: var(--light-secondary);
    --mixer-db-color: var(--light-secondary);
    --mixer-limiter-led: #e0a500;
    --mixer-eq-zone-bg: color-mix(in srgb, #1d1f22 92%, #d6d5d1 8%);
    --mixer-send-zone-bg: color-mix(in srgb, #1d1f22 92%, var(--echo-accent, #d97f43) 8%);

    /* Effect/input devices: accent + panel tint per zone. */
    --echo-accent: #d97f43;
    --echo-delay-panel-color: #33302d;
    --audio-in-accent: #c75e6a;
    --audio-in-input-panel-color: #322c2d;
    --drive-accent: #d4553a;
    --drive-sat-panel-color: #352e2c;
    --chorus-accent: #c86fb4;
    --chorus-ensemble-panel-color: #322d34;
    --chorus-mod-panel-color: #342d32;
    --verb-accent: #93c5cf;
    --verb-tank-panel-color: #2c3134;
    --tape-accent: #b08a5a;
    --tape-motor-panel-color: #32312d;
    --tape-sampler-panel-color: #2c3134;
    --tape-head-panel-color: #33302c;
    --stutter-accent: #5a8dee;
    --stutter-clock-panel-color: #2c3036;
    --stutter-burst-panel-color: #2e2f35;
    --stutter-perform-panel-color: #2c3234;

    /* MOTION (automation module): amber accent + three-zone camaïeu. */
    --automation-accent: #f2a33c;
    --automation-target-panel-color: #33302a;
    --automation-signal-panel-color: #322e28;
    --automation-steps-panel-color: #353028;

    /* SONG (song-mode module): steel-blue accent + two-zone camaïeu. */
    --song-accent: #6fb3e0;
    --song-scenes-panel-color: #2a2f35;
    --song-chain-panel-color: #292e33;

    /* Master transport bar */
    --transport-bar-bg: var(--main-panel-color);
    --transport-label-color: var(--moonbeam);
    --transport-active-color: #ff4d00;

    /* DAW shell chrome: device browser rail + hold-to-eject */
    --browser-rail-bg: var(--main-panel-color);
    --browser-rail-border: var(--medium);
    --browser-rail-label-color: var(--moonbeam);
    --browser-menu-bg: #121316;
    --browser-kind-color: var(--text-dim);
    --eject-fill-color: var(--danger);
`;


const sheet = (colors: string) => `  :root {${structuralTokens}${colors}  }`;

/* LIGHT: Teenage-Engineering-inspired hardware — warm light-grey aluminum
   chassis, near-black inks at high contrast, flat panels with barely-there
   camaïeu tints, dark knob bodies with a light indicator, white legends on
   near-black displays, and ONE lit color: the signature orange (steps,
   solo, play). The role names keep their positions (--darker is still
   "the deepest surface", it just isn't dark here); MIDI-learn shifts to
   TE blue because orange is the lit state. Device accents stay on their
   cross-theme hues, deepened and flattened to read on the light chassis. */
const lightColors = `
    --darker: #e9e8e4;
    --dark-secondary: #dedcd7;
    --medium: #c3c1bb;
    --light-secondary: #33353a;
    --lighter: #0d0e10;
    --moonbeam: #27292c;
    --text-dim: #7d7f82;
    --danger: #d2301c;
    --rec-color: #e03418;
    --preset-warn-color: #d2301c;
    --shadow-color: rgba(0, 0, 0, 0.18);

    --light-color: #55575a;
    --button-border-color: #8a8c8e;
    --led-label-color: #111;
    --primary-color: #a9aaa8;
    --control-background-color: #d5d4d0;
    --stroke-color: #000;

    /* Dark TE knobs: ring and cap are both dark, but must sit a clear
       step apart in value — too close and the cap vanishes, leaving the
       rotating gear silhouette to read as misalignment. */
    --control-hander-color-focused: #5a5e65;
    --control-handle-color: #4a4e55;
    --control-cursor-color: #f2f1ec;
    --control-top-color: #17181a;
    --control-label-color: var(--moonbeam);
    /* The gear ring is visible on light panels (dark knob on light
       ground), so labels need real clearance. */
    --knob-label-gap: 2px;

    --button-disposed-background-color: #2e3034;
    --button-disposed-label-color: #f2f1ec;
    --button-active-background-color: #141517;
    --button-active-label-color: #ff4d00;
    --button-border: 1px solid var(--light-secondary);

    --key-sharp-color: #1a1c1e;
    --key-whole-color: #f7f6f2;
    --keyboard-panel-color: #d6d4cf;

    /* TE displays: white legends on near-black; the lit state is the
       signature orange — steps, solo, the play button. */
    --lcd-led-on-color: #ff4d00;
    --lcd-led-off-color: rgba(255, 77, 0, 0.12);
    --lcd-led-border-radius: 20%;
    --lcd-screen-border-color: #3a3c3e;
    --lcd-screen-border-radius: 0;
    --lcd-screen-background: #141517;
    --lcd-text-color: #f2f1ec;

    --led-veil: rgba(255, 77, 0, 0.3);
    --led-veil-strong: rgba(255, 77, 0, 0.55);
    /* Learn shifts to TE blue here: orange is the lit state. */
    --learn-pending: rgba(15, 107, 255, 0.65);
    --learn-pending-dim: rgba(15, 107, 255, 0.3);

    --main-panel-color: #e9e8e4;
    --main-panel-label-font-family: "Bungee Outline", cursive;
    --main-panel-label-color: var(--lighter);

    --poly-accent: #008f99;
    --oscillator-panel-color: #e0e2dd;
    --oscillator-mix-panel-color: var(--oscillator-panel-color);
    --envelope-panel-color: var(--oscillator-panel-color);
    --filter-panel-color: #e5e3da;
    --filter-mod-panel-color: var(--filter-panel-color);
    --lfo-panel-color: #e5dfe1;
    --voice-config-panel-color: #dfdee6;
    --space-panel-color: #dde2e3;
    --poly-hw-label: #595b5e;
    --poly-hw-lcd-border: #9a9c9e;
    --poly-hw-active-bg: #d2d1cd;
    --poly-hw-raised: #c7c6c2;
    --poly-hw-border: #a3a2a0;
    --poly-hw-toggle-bg: #d9d8d4;

    --sequencer-panel-color: #e1e1df;
    --seq-transport-panel-color: #e5e2da;
    --seq-pattern-panel-color: #dcdfe3;
    --seq-generate-panel-color: #dce2dd;
    --seq-steps-panel-color: #e0e3d9;

    --template-accent: #7a3fc4;
    --template-osc-panel-color: #e1dfe6;
    --template-amp-panel-color: #dee1e1;
    --template-lfo-panel-color: #dfdde5;

    --grainfield-accent: #5e8f2f;
    --grainfield-sample-panel-color: #dde4dd;
    --grainfield-grain-panel-color: #dfdfe6;
    --grainfield-field-panel-color: #e6e1d8;
    --grainfield-amp-panel-color: #e2dde6;
    --grainfield-wave-bed-color: #d2d1cd;

    --monolog-panel-color: #d9d8d4;
    --monolog-osc-panel-color: #e4e3df;
    --monolog-filter-panel-color: #e6e4d7;
    --monolog-env-panel-color: #e4e2d8;
    --monolog-lfo-panel-color: #dfded4;
    --monolog-perf-panel-color: #e1e0dc;
    --monolog-accent: #a88400;
    --monolog-hw-bg: #cfcec9;
    --monolog-hw-raised: #bebcb7;
    --monolog-hw-border: #98968f;
    --monolog-hw-label: #57595c;

    --drumlin-accent: #c25a16;
    --drumlin-kick-panel-color: #e7ddd8;
    --drumlin-snare-panel-color: #dde0e4;
    --drumlin-clap-panel-color: #e6e4d6;
    --drumlin-hats-panel-color: #d9e2e5;
    --drumlin-tom-panel-color: #e5e0d6;
    --drumlin-rim-panel-color: #e5ded8;
    --drumlin-ride-panel-color: #dbe4e1;
    --drumlin-crash-panel-color: #e8e4d4;
    --drumlin-out-panel-color: #e1e1df;

    --dischord-accent: #5f45d6;
    --dischord-panel-color: #e1e1df;
    --dischord-transport-panel-color: #e5e2da;
    --dischord-harmony-panel-color: #e2dde8;
    --dischord-pattern-panel-color: #dcdfe3;
    --dischord-steps-panel-color: #dfdfe8;
    --dischord-miss-color: #e03418;

    --rudiment-accent: #cc2574;
    --rudiment-panel-color: #e1e1df;
    --rudiment-transport-panel-color: #e5e2da;
    --rudiment-pattern-panel-color: #dcdfe3;
    --rudiment-lane-panel-color: #e6dce2;
    --rudiment-grid-panel-color: #e1dce6;
    --rudiment-cell-color: #eceae6;
    --rudiment-cell-alt-color: #d3d1cb;
    --rudiment-miss-color: #e03418;

    --panel-wrapper-label-color: var(--moonbeam);

    --row-toggle-bg: #c8c6c1;
    --row-toggle-icon-color: #33353a;

    --body-background: #cbcac6;

    --mixer-bg: #d6d5d1;
    --mixer-strip-bg: #e5e4e0;
    --mixer-strip-border: 1px solid #c3c1bb;
    --mixer-label-color: #33353a;
    --mixer-fader-track: #b5b4b0;
    --mixer-fader-thumb: #202225;
    --mixer-meter-bg: #141517;
    --mixer-meter-green: #35b24a;
    --mixer-meter-yellow: #e0a500;
    --mixer-meter-red: var(--danger);
    --mixer-mute-active: var(--danger);
    --mixer-solo-active: #ff4d00;
    --mixer-btn-bg: #cecdc9;
    --mixer-btn-color: #33353a;
    --mixer-db-color: #33353a;
    --mixer-limiter-led: #e0a500;
    --mixer-eq-zone-bg: color-mix(in srgb, #e5e4e0 92%, #33353a 8%);
    --mixer-send-zone-bg: color-mix(in srgb, #e5e4e0 92%, var(--echo-accent, #d97f43) 8%);

    --echo-accent: #bf5f1f;
    --echo-delay-panel-color: #e6e2d9;
    --audio-in-accent: #c02844;
    --audio-in-input-panel-color: #e7dcde;
    --drive-accent: #cf3414;
    --drive-sat-panel-color: #e8ded8;
    --chorus-accent: #b03f92;
    --chorus-ensemble-panel-color: #e4dce6;
    --chorus-mod-panel-color: #e6dde2;
    --verb-accent: #1f7f96;
    --verb-tank-panel-color: #d9e3e6;
    --tape-accent: #8a6a35;
    --tape-motor-panel-color: #e6e3d8;
    --tape-sampler-panel-color: #dbe2e5;
    --tape-head-panel-color: #e6e0d5;
    --stutter-accent: #0f6bff;
    --stutter-clock-panel-color: #dbdfe8;
    --stutter-burst-panel-color: #e0e0e8;
    --stutter-perform-panel-color: #dae4e4;

    --automation-accent: #cf7500;
    --automation-target-panel-color: #e5e2da;
    --automation-signal-panel-color: #e6e0d3;
    --automation-steps-panel-color: #e8e2d0;

    --song-accent: #2a6fae;
    --song-scenes-panel-color: #dae1e8;
    --song-chain-panel-color: #dde2e6;

    --transport-bar-bg: var(--main-panel-color);
    --transport-label-color: var(--moonbeam);
    --transport-active-color: #ff4d00;

    --browser-rail-bg: var(--main-panel-color);
    --browser-rail-border: #c3c1bb;
    --browser-rail-label-color: var(--moonbeam);
    --browser-menu-bg: #eeede9;
    --browser-kind-color: #595b5e;
    --eject-fill-color: var(--danger);
`;

export const darkTheme = sheet(darkColors);
export const lightTheme = sheet(lightColors);

export type ThemeId = "dark" | "light";

export const themes: Record<ThemeId, string> = {
  dark: darkTheme,
  light: lightTheme,
};

/* Exported for the conventions guard: every sheet must define the same
   token names (parity — a skin that misses a token silently falls through
   to the previous skin's value via the single adopted stylesheet swap). */
export const themeColorSheets: Record<string, string> = {
  dark: darkColors,
  light: lightColors,
};
