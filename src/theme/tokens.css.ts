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
 *   2. STRUCTURAL tokens (sizes, gaps, radii, borders' weight, fonts,
 *      timing) are shared across themes via `structuralTokens` below —
 *      geometry is theme-blind, so switching skins never moves or resizes
 *      anything (check:conventions fails a sheet that declares a
 *      non-color value; the --pressable-*-brightness factors are the one
 *      judged exception). Primitive-level defaults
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
    /* Inserts racked under their device (item 30): the gap that ties them. */
    --insert-gap: 8px;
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
    /* Geometry is theme-blind (owner's call, 2026-12-28, superseding the
       U2-era per-skin tuck): a label's distance from its gear, a border's
       weight, a bezel radius, a font stack — identical in every skin, or
       devices resize and the desk re-packs when the theme steps. The sheets
       below hold colors (plus the judged brightness factors) ONLY —
       check:conventions enforces it. Border strokes split color out into
       their own tokens (--button-border-stroke, --medium) so the shorthand
       geometry lives here. */
    --knob-label-gap: 2px;
    /* For panels that opt out via the loose gap (tape): same value today;
       the hook stays so a device can choose air if the default tightens. */
    --knob-label-gap-loose: 2px;
    --lcd-led-border-radius: 20%;
    --lcd-screen-border-radius: 0;
    --main-panel-label-font-family: "Bungee Outline", cursive;
    --button-border: 1px solid var(--button-border-stroke);
    --mixer-strip-border: 1px solid var(--medium);
    /* ROLLMOPS' roll: px, scaled by --density where they are consumed. */
    --rollmops-row-height: 9px;
    --rollmops-key-width: 34px;
    --rollmops-vel-height: 42px;
    --rollmops-lane-gap: 4px;
    /* LEATHERFACE's panel and grid: px, scaled by --density where consumed. */
    --leatherface-panel-width: 500px;
    --leatherface-row-height: 22px;
    --leatherface-name-width: 74px;
    --leatherface-odds-width: 40px;
`;

/* DARK: Catppuccin Mocha on the TE hardware grammar. The structure of
   the light skin — flat panels, one lit color, white-legend displays,
   dark gear knobs — dressed in Mocha's palette: crust/mantle/base
   surfaces, lavender-white text, and MAUVE as the lit state (steps,
   solo, play, active legends). MIDI-learn keeps Catppuccin blue. Every
   device accent is drawn from the Mocha accent row, so the rack reads
   as one palette; the camaïeu tints nudge the base toward each zone's
   hue at the same tonal weight. (Dracula was considered; Mocha won.) */
const darkColors = `
    --darker: #11111b;
    --dark-secondary: #1e1e2e;
    --medium: #313244;
    --light-secondary: #a6adc8;
    --lighter: #cdd6f4;
    /* Lavender-white for labels: Mocha's text, never a hard white. */
    --moonbeam: #cdd6f4;
    /* Muted silkscreen: Mocha overlay1. */
    --text-dim: #7f849c;
    /* One red family for destructive/hot states: eject, mute, meter clip. */
    --danger: #f38ba8;
    --rec-color: #f38ba8;
    --preset-warn-color: #eba0ac;
    --shadow-color: rgba(0, 0, 0, 0.5);

    /* Legacy primitive defaults (keys, selector buttons, icons): the values
       the primitives carried as fallbacks before the theme owned them. */
    --light-color: #9399b2;
    --button-border-color: #45475a;
    --led-label-color: #111;
    --primary-color: #9399b2;
    --control-background-color: #313244;
    --stroke-color: #000;

    /* Dark gear knobs, Mocha: surface-grey ring, crust cap, text notch —
       ring and cap a clear value step apart, or the cap vanishes. */
    --control-hander-color-focused: #585b70;
    /* Keyboard focus ring on continuous controls (U7) — the lit color. */
    --control-focus-ring: #cba6f7;
    --control-handle-color: #45475a;
    --control-cursor-color: #cdd6f4;
    --control-top-color: #11111b;
    --control-label-color: var(--moonbeam);

    --button-disposed-background-color: #313244;
    --button-disposed-label-color: #cdd6f4;
    --button-active-background-color: #11111b;
    --button-active-label-color: #cba6f7;
    --button-border-stroke: #45475a;

    --key-sharp-color: #11111b;
    --key-whole-color: #f5e0dc;
    --keyboard-panel-color: #181825;

    /* Displays: lavender-white legends on crust; the lit state is mauve —
       steps, solo, the play button. */
    --lcd-led-on-color: #cba6f7;
    --lcd-led-off-color: rgba(203, 166, 247, 0.1);
    --lcd-screen-border-color: #45475a;
    --lcd-screen-background: #11111b;
    --lcd-text-color: #cdd6f4;

    /* Translucent mauve washes: selection overlays, drop outlines. */
    --led-veil: rgba(203, 166, 247, 0.3);
    --led-veil-strong: rgba(203, 166, 247, 0.55);
    /* Learn is Catppuccin blue: mauve is the lit state. */
    --learn-pending: rgba(137, 180, 250, 0.7);
    --learn-pending-dim: rgba(137, 180, 250, 0.3);
    /* Pattern-grid selection is Mocha sky: apart from every device accent
     * and from learn's blue, on both sides of the panel value. */
    --grid-selection-color: #89dceb;
    --grid-selection-veil: rgba(137, 220, 235, 0.25);
    /* Feedback pass (U9): the hover/pressed deltas every pressable rides
       (filter: brightness — proportional, so lit and unlit states both
       answer), and the flash a knob/fader shows when an EXTERNAL writer
       (MIDI-learn, automation) moves it — the lit color, translucent. */
    --pressable-hover-brightness: 1.25;
    --pressable-active-brightness: 0.8;
    --control-flash-color: rgba(203, 166, 247, 0.85);

    --main-panel-color: #181825;
    --main-panel-label-color: var(--lighter);

    /* Polyticks: Mocha-base panels with a faint per-section tint,
       unified by --poly-accent (sky). */
    --poly-accent: #89dceb;
    --oscillator-panel-color: #2d3140;
    --oscillator-mix-panel-color: var(--oscillator-panel-color);
    --envelope-panel-color: var(--oscillator-panel-color);
    --filter-panel-color: #33313c;
    --filter-mod-panel-color: var(--filter-panel-color);
    --lfo-panel-color: #322d40;
    --voice-config-panel-color: #2f2d42;
    --space-panel-color: #2c313f;
    /* Polyticks' hardware greys (buttons, LCD bezels, toggles). */
    --poly-hw-label: #9399b2;
    --poly-hw-lcd-border: #585b70;
    --poly-hw-active-bg: #262637;
    --poly-hw-raised: #393a4f;
    --poly-hw-border: #4e5068;
    --poly-hw-toggle-bg: #1e1e2e;
    /* Sequels: Mocha-base camaïeu, each zone nudged toward its hue at
       the same tonal weight; the mauve LCD is its lit color. */
    --sequencer-panel-color: #2e2e40;
    --seq-transport-panel-color: #33303e; /* warm  — transport / clock */
    --seq-pattern-panel-color: #2b2f42;   /* steel — pattern banks & slots */
    --seq-generate-panel-color: #2b3340;  /* teal  — Euclid generator */
    --seq-steps-panel-color: #2d3340;     /* green — step canvas / pads */

    /* Template (reference instrument): lavender accent + three-zone camaïeu. */
    --template-accent: #b4befe;
    --template-osc-panel-color: #302e44;
    --template-amp-panel-color: #2d2f40;
    --template-lfo-panel-color: #2e2d42; /* dusk — modulation */

    /* GRAINFIELD (granular sampler): green accent + four-zone camaïeu. */
    --grainfield-accent: #a6e3a1;
    --grainfield-sample-panel-color: #2d333e; /* moss — the source */
    --grainfield-grain-panel-color: #2f2f42;  /* dusk — the cloud */
    --grainfield-field-panel-color: #32303c;  /* earth — placement */
    --grainfield-amp-panel-color: #302e42;    /* violet — output */
    --grainfield-wave-bed-color: #181825;

    /* MONOLOG: grey Moog-style hardware — the least tinted of the rack,
       but on Mocha neutrals; Catppuccin yellow for the Moog accent. */
    --monolog-panel-color: #181825;
    --monolog-osc-panel-color: #30303a;
    --monolog-filter-panel-color: #34343a;
    --monolog-env-panel-color: #32323a;
    --monolog-lfo-panel-color: #2e2e36;
    --monolog-perf-panel-color: #32323c;
    --monolog-accent: #f9e2af;
    --monolog-hw-bg: #2a2a34;
    --monolog-hw-raised: #45475a;
    --monolog-hw-border: #585b70;
    --monolog-hw-label: var(--text-dim);
    /* A lit button: the well and its legend. */
    --monolog-lit-bg: var(--monolog-hw-bg);
    --monolog-lit-label: var(--monolog-accent);

    /* BEATNIK (drum synth): peach accent + per-voice camaïeu. */
    --beatnik-accent: #fab387;
    --beatnik-kick-panel-color: #332d3a;  /* warm red-brown — the boom */
    --beatnik-snare-panel-color: #2b2f42; /* steel          — the crack */
    --beatnik-clap-panel-color: #333040;  /* sand           — hand noise */
    --beatnik-hats-panel-color: #2b3142;  /* cold metal     — the bank */
    --beatnik-tom-panel-color: #322f3c;   /* earth          — skins */
    --beatnik-rim-panel-color: #33303e;   /* wood on metal  — the stick */
    --beatnik-ride-panel-color: #2d323e;  /* cool bronze    — the ping */
    --beatnik-crash-panel-color: #343240; /* bright brass   — the wash */
    --beatnik-out-panel-color: #2e2e40;   /* neutral        — output */

    /* DISCHORD (chord sequencer): mauve accent + per-zone camaïeu. */
    --dischord-accent: #cba6f7;
    --dischord-panel-color: #2e2e40;
    --dischord-transport-panel-color: #33303e; /* warm   — transport / clock */
    --dischord-harmony-panel-color: #302d44;   /* violet — key, scale, voicing */
    --dischord-pattern-panel-color: #2b2f42;   /* steel  — pattern banks & slots */
    --dischord-steps-panel-color: #2e2e44;     /* cool   — step canvas */
    --dischord-miss-color: #f38ba8;

    /* ROLLMOPS (piano roll): rosewater accent + per-zone camaïeu. */
    --rollmops-accent: #f5e0dc;
    --rollmops-panel-color: #2e2e40;
    --rollmops-transport-panel-color: #33303e; /* warm  — transport / feel */
    --rollmops-harmony-panel-color: #322d42;   /* onion — key, scale, brush */
    --rollmops-roll-panel-color: #312e40;      /* rose  — the note canvas */
    --rollmops-pattern-panel-color: #2b2f42;   /* steel — banks, length, view */
    /* The canvas itself: scale rows, the rest sunk below, roots lifted. */
    --rollmops-row-color: #262637;
    --rollmops-row-out-color: #1b1b28;
    --rollmops-row-root-color: #353142;
    --rollmops-line-color: #7f849c;

    /* RUDIMENT (drum sequencer): pink accent + per-zone camaïeu. */
    --rudiment-accent: #f5c2e7;
    --rudiment-panel-color: #2e2e40;
    --rudiment-transport-panel-color: #33303e; /* warm    — transport / clock */
    --rudiment-pattern-panel-color: #2b2f42;   /* steel   — pattern banks & slots */
    --rudiment-lane-panel-color: #322d40;      /* rose    — lane setup */
    --rudiment-grid-panel-color: #302d42;      /* plum    — the hit canvas */
    /* Grid cells, themed outright: the 4-step alternation sits on both
       sides of the panel value — sunken wells vs raised wells. */
    --rudiment-cell-color: #14141c;
    --rudiment-cell-alt-color: #484a60;
    --rudiment-miss-color: #f38ba8;

    --panel-wrapper-label-color: var(--moonbeam);

    --row-toggle-bg: var(--medium);
    --row-toggle-icon-color: var(--light-secondary);

    --body-background: #11111b;

    --mixer-bg: #11111b;
    --mixer-strip-bg: #1e1e2e;
    --mixer-label-color: var(--light-secondary);
    --mixer-fader-track: #313244;
    --mixer-fader-thumb: #cdd6f4;
    --mixer-meter-bg: #11111b;
    --mixer-meter-green: #a6e3a1;
    --mixer-meter-yellow: #f9e2af;
    --mixer-meter-red: var(--danger);
    --mixer-mute-active: var(--danger);
    --mixer-solo-active: #cba6f7;
    --mixer-btn-bg: #313244;
    --mixer-btn-color: var(--light-secondary);
    --mixer-db-color: var(--light-secondary);
    --mixer-limiter-led: #fab387;
    --mixer-eq-zone-bg: color-mix(in srgb, #1e1e2e 92%, #cdd6f4 8%);
    --mixer-send-zone-bg: color-mix(in srgb, #1e1e2e 92%, var(--echo-accent, #fab387) 8%);
    /* The strip's insert chain (item 30): effects in series on its feeder. */
    --mixer-insert-zone-bg: color-mix(in srgb, #1e1e2e 90%, #89b4fa 10%);

    /* Effect/input devices: accent + panel tint per zone. */
    --echo-accent: #fab387;
    --echo-delay-panel-color: #33303d;
    --audio-in-accent: #eba0ac;
    --audio-in-input-panel-color: #322d38;
    --drive-accent: #f38ba8;
    --drive-sat-panel-color: #342d3a;
    --chorus-accent: #f5c2e7;
    --chorus-ensemble-panel-color: #322d42;
    --chorus-mod-panel-color: #342d40;
    --verb-accent: #74c7ec;
    --verb-tank-panel-color: #2b3144;
    --tape-accent: #f2cdcd;
    --tape-motor-panel-color: #33313c;
    --tape-sampler-panel-color: #2b3144;
    --tape-head-panel-color: #332f3a;
    --leatherface-accent: #89b4fa;
    --leatherface-clock-panel-color: #2b2f46;
    --leatherface-burst-panel-color: #2e2e46;
    --leatherface-perform-panel-color: #2b3242;
    --leatherface-cut-panel-color: #2c2d42;
    --leatherface-cell-color: #14141c;
    --leatherface-cell-alt-color: #484a60;
    /* Every effect's INSERT zone (the MIX blend) — one function, one tint. */
    --effect-insert-panel-color: #2c2e3c;

    /* MOTION (automation module): yellow accent + three-zone camaïeu. */
    --automation-accent: #f9e2af;
    --automation-target-panel-color: #33303e;
    --automation-signal-panel-color: #322f3a;
    --automation-steps-panel-color: #343140;

    /* SONG (song-mode module): teal accent + two-zone camaïeu. */
    --song-accent: #94e2d5;
    --song-scenes-panel-color: #2a3044;
    --song-chain-panel-color: #293042;

    /* CONSOLE (mixer device, item 29): the board's own neutral silver. */
    --console-accent: #bac2de;

    /* Master transport bar */
    --transport-bar-bg: var(--main-panel-color);
    --transport-label-color: var(--moonbeam);
    --transport-active-color: #cba6f7;

    /* DAW shell chrome: device browser rail + hold-to-eject */
    --browser-rail-bg: var(--main-panel-color);
    --browser-rail-border: var(--medium);
    --browser-rail-label-color: var(--moonbeam);
    --browser-menu-bg: #161622;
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
    /* Keyboard focus ring on continuous controls (U7) — the lit color. */
    --control-focus-ring: #ff4d00;
    --control-handle-color: #4a4e55;
    --control-cursor-color: #f2f1ec;
    --control-top-color: #17181a;
    --control-label-color: var(--moonbeam);

    --button-disposed-background-color: #2e3034;
    --button-disposed-label-color: #f2f1ec;
    --button-active-background-color: #141517;
    --button-active-label-color: #ff4d00;
    --button-border-stroke: var(--light-secondary);

    --key-sharp-color: #1a1c1e;
    --key-whole-color: #f7f6f2;
    --keyboard-panel-color: #d6d4cf;

    /* TE displays: white legends on near-black; the lit state is the
       signature orange — steps, solo, the play button. */
    --lcd-led-on-color: #ff4d00;
    --lcd-led-off-color: rgba(255, 77, 0, 0.12);
    --lcd-screen-border-color: #3a3c3e;
    --lcd-screen-background: #141517;
    --lcd-text-color: #f2f1ec;

    --led-veil: rgba(255, 77, 0, 0.3);
    --led-veil-strong: rgba(255, 77, 0, 0.55);
    /* Learn shifts to TE blue here: orange is the lit state. */
    --learn-pending: rgba(15, 107, 255, 0.65);
    --learn-pending-dim: rgba(15, 107, 255, 0.3);
    /* Pattern-grid selection: a teal apart from the lit orange, learn's
     * blue and every device accent, dark enough to read on aluminum. */
    --grid-selection-color: #00829b;
    --grid-selection-veil: rgba(0, 130, 155, 0.22);
    /* Feedback pass (U9): aluminum hardware shades DOWN under the hand —
       hover dims a touch, pressed dims more; the flash is the lit orange. */
    --pressable-hover-brightness: 0.92;
    --pressable-active-brightness: 0.84;
    --control-flash-color: rgba(255, 77, 0, 0.8);

    --main-panel-color: #e9e8e4;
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
    /* A lit button is a dark well with a bright legend, as on the shared
       buttons: the accent itself is too close to an unlit legend here. */
    --monolog-lit-bg: #141517;
    --monolog-lit-label: #f5c518;

    --beatnik-accent: #c25a16;
    --beatnik-kick-panel-color: #e7ddd8;
    --beatnik-snare-panel-color: #dde0e4;
    --beatnik-clap-panel-color: #e6e4d6;
    --beatnik-hats-panel-color: #d9e2e5;
    --beatnik-tom-panel-color: #e5e0d6;
    --beatnik-rim-panel-color: #e5ded8;
    --beatnik-ride-panel-color: #dbe4e1;
    --beatnik-crash-panel-color: #e8e4d4;
    --beatnik-out-panel-color: #e1e1df;

    --dischord-accent: #5f45d6;
    --dischord-panel-color: #e1e1df;
    --dischord-transport-panel-color: #e5e2da;
    --dischord-harmony-panel-color: #e2dde8;
    --dischord-pattern-panel-color: #dcdfe3;
    --dischord-steps-panel-color: #dfdfe8;
    --dischord-miss-color: #e03418;

    --rollmops-accent: #a8574e;
    --rollmops-panel-color: #e1e1df;
    --rollmops-transport-panel-color: #e5e2da;
    --rollmops-harmony-panel-color: #e4dde4;
    --rollmops-roll-panel-color: #e5dfdd;
    --rollmops-pattern-panel-color: #dcdfe3;
    --rollmops-row-color: #eeece8;
    --rollmops-row-out-color: #dad8d3;
    --rollmops-row-root-color: #ecdcd7;
    --rollmops-line-color: #7d7f82;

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
    --mixer-insert-zone-bg: color-mix(in srgb, #e5e4e0 91%, #0f6bff 9%);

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
    --leatherface-accent: #0f6bff;
    --leatherface-clock-panel-color: #dbdfe8;
    --leatherface-burst-panel-color: #e0e0e8;
    --leatherface-perform-panel-color: #dae4e4;
    --leatherface-cut-panel-color: #dde0e6;
    --leatherface-cell-color: #eceae6;
    --leatherface-cell-alt-color: #d3d1cb;
    --effect-insert-panel-color: #dfe0e2;

    --automation-accent: #cf7500;
    --automation-target-panel-color: #e5e2da;
    --automation-signal-panel-color: #e6e0d3;
    --automation-steps-panel-color: #e8e2d0;

    --song-accent: #2a6fae;
    --song-scenes-panel-color: #dae1e8;
    --song-chain-panel-color: #dde2e6;

    --console-accent: #5a6478;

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
