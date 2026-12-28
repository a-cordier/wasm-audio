# UI Roadmap — look, space, fluency

The core [ROADMAP.md](ROADMAP.md) grows the machine; this one grows the face.
It runs on a different process, because the goal is different: **there is no
spec to converge on — the owner iterates until it feels right.** Items here
are starting points, freely reordered, and an item can land in several small
passes. The loop per pass: propose → change the live app → screenshot →
the owner's eye. **The eye is the QA**: visual and interaction changes stay
uncommitted until the owner has looked (the ear-QA rule, ported). Throwaway
CSS during exploration is fine; what ships gets tokenized.

Three goals, stated by the owner:

1. **Stop losing space.** The rack, board and transport waste it today.
2. **Make the zones read right.** Rail / rack / board / transport as a
   workspace is unconvincing as presented; iterate on the arrangement itself.
3. **Fluency.** A user editing a control or a piece of pattern should get
   *fast* — and be amazed at how fast they got. Every gesture the hand
   reaches for should already work.

Plus one architectural thread — **skins**: the code should let us swap the
whole look at some point. And one bonus, not mandatory: play acceptably on
a mobile screen.

Status: `[ ]` planned · `[~]` in progress · `[x]` done

**Closed 2026-12-28, owner's call.** The mandatory track is done — U1–U4
(skin foundation, space), U7–U9 (fluency, feedback), with U5/U6 dissolved
into the mixer-becomes-gear rework (core item 29). The exit criteria hold:
a skin is one color-only sheet (guarded), the desk packs itself, the hands
have one grammar. Still open as starting points if the mood ever strikes:
U10 (phone) and the U6 leftovers (rail drawer, focus mode, resizable
splits) — plus the parked eye-toggles noted in U9 (velocity shade via
`__setVelShade`, hover-delta brightness tokens).

---

## State of the ground (audited 2026-12-21)

- **A theme layer already exists and nobody uses it**:
  `src/theme/tokens.css.ts` holds TWO full `:root` token sheets (dark +
  retro) and `theme-controller.ts` swaps them at runtime through one
  adopted stylesheet — but only `initTheme("dark")` is ever called, there
  is no picker, and the retro sheet has never been seen.
- **Tokenization is real but leaky**: ~160 distinct custom properties,
  ~200 `var()` reads — yet **497 hardcoded hex values** live in component
  shadow styles, only 168 of them in the theme file. A skin swap today
  would restyle roughly half the app. Top offenders: channel-strip,
  device-slot, monolog, mixer-element, midi-panel, song, transport-bar.
- **Desktop space (1211×908, one device mounted)**: the mixer board takes
  ~half the viewport, most of it twelve EMPTY prepared strips; the
  transport strip wraps to two half-empty rows; the device slot floats in
  a mostly void rack; the rail is a fixed ~225px.
- **Mobile (375×812)**: a desktop grid scaled down — transport controls
  clip off-screen, rail + one slot exceed the width, nothing reflows.
  Unusable, as expected: zero breakpoints in the codebase.

## Phase A — the skin foundation

Code first, looks second: once every styled surface reads tokens, every
later iteration (and every future skin) is a one-file edit. This is the
cheapest it will ever be to do.

### U1. [x] Tokens all the way down — a skin is one file — done 2026-12-21
The census read: 497 color literals, of which 287 were
`var(--token, #hex)` fallbacks — dead weight, since the sheet is adopted
before any element mounts — and ~55 real leaks. All gone: fallbacks
stripped by codemod across 41 files, leaks hand-mapped to tokens
(monolog/poly-ticks hardware-grey families became `--monolog-hw-*` /
`--poly-hw-*`; popover shadows → `--shadow-color`; learn states →
`--learn-pending(-dim)` + LED tokens; selection washes → `--led-veil(-strong)`;
`--rec-color`/miss colors/`--danger` hoisted; grainfield's canvas reads
through the new `src/theme/read-token.ts`). `tokens.css.ts` restructured:
one shared `structuralTokens` block + `darkColors`/`retroColors` sheets
(166 color tokens each, parity by construction); the dead `--light-color`
var in `--button-border` fixed to the value its consumers' fallbacks were
actually rendering. `check:conventions` now enforces three skin rules: no
color literals outside `src/theme/` (242 files clean), theme-sheet parity,
and no fallback-less `var(--x)` that nothing defines (it caught two
pre-existing cases on its first run). Dev console handle `__setTheme("retro")`
until U2 ships the picker. **Verified**: computed-style walk over all 6061
rendered elements (16 devices mounted), before vs after — byte-identical
except the saw icon's invisible vestigial fill (opacity 0, made explicit
`none`); retro swap live → zero dark-signature colors anywhere, full board
+ rack + canvas repaint; swap back → the same 6-element diff only. One
trap for later skins: `--ui-transition-time` means a theme swap settles
over ~0.4 s — measure after it.

### U2. [x] The theme becomes visible — picker + density scale — done 2026-12-21
THEME and SIZE steppers
(`src/components/theme-bar.ts`) dock in the transport strip's menu slot
left of the presets; both persist as `ui` chrome (`ui.theme`,
`ui.density` — sanitized in rack-storage against the theme sheets and
the stepper stops, never travel with presets, never dirty — proven live
on a clean preset through flips and a reopen). **Density is a multiplier
axis, not a 359-site rewrite**: `--density` (1 / 0.9 / 0.8, the SIZE
stepper writes it on the document root via `setDensity`) reaches
everything through two riders — daw-element's host
`font-size: calc(1rem * var(--density))` scales every em-based font and
spacing (rem stops compounding), and the shared primitives (knob, fader,
LCD, icons, selector buttons, row padding, strip/slot widths) multiply
their px size tokens by `--density` at CONSUMPTION, so declarations stay
plain px and nothing can double-scale. `--space-2xs…xl` are defined for
U3–U5 to adopt. Boot ordering trap found: daw-element's
connectedCallback runs SYNCHRONOUSLY during its upgrade, before
main.ts's body — `initTheme()` now only applies the default when no
theme has been applied, so a stored skin paints from the first frame
(no dark flash). The LCD primitive's fixed padding/letter-spacing ate
the scaled width at 80 — both now ride `--density` too. **Verified**:
at 100, geometry byte-identical across all 2113 elements (the only
additions are theme-bar's own 15 nodes); at 90, 1295 elements measure
×0.9 and the rest are pinned chrome/hairlines; theme and size survive
reload; `npm run check` green. The eye should check: slot-header title
wrap at 90/80 (U4's business), and the LCD micro-text floor at 80.
A third sheet, **LIGHT**, proved the one-file claim — and then got its
own design language on the owner's direction: **Teenage-Engineering
hardware**. Warm light-grey aluminum chassis, near-black inks at high
contrast, flat panels (camaïeu kept but barely-there), dark knob bodies
with a light indicator, white legends on near-black displays, and ONE
lit color — the signature orange (`#ff4d00`: steps, solo, play, active
button legends). MIDI-learn shifts to TE blue in this sheet because
orange is the lit state; device accents keep their cross-theme hues,
deepened and flattened (monolog's Moog yellow → mustard, it doubles as
silkscreen). The step colors ARE skinnable, per theme (sequels rides
`--lcd-led-on-color`, rudiment/dischord their accents, cells ride role
tokens) — at the time: LED green in dark, tomato in retro, TE orange
in light; today both surviving skins light orange. The automated contrast scan over every rendered text element
passes. An amber pass was tried and superseded by the TE direction in
the same session. **What the light exposed** (fixes after the owner's
eye pass, verified against a live build of the pre-theme commit —
subtree geometry hashes identical): layout is sacred — the knob
label's tuck became the per-skin token `--knob-label-gap`, and then —
once Mocha made dark's gear ring visible too and tape's 34px knobs
collided — the FLOOR of a size-dependent clamp computed in
knob-element (`clamp(gap, (size - 28px) x -0.26, 0)`; a var() inside
a :root token resolves against the root, so the math must live where
--knob-size is in scope). The line runs through two judged anchors,
not a ratio: 46px panel knobs stay tight (-4.7), tape's 34px barely
tuck (-1.6, the eye asked twice), 22px strips clear the gear at 0;
light's +2px wins outright because clamp's min beats its max when
they cross. **The density axis has a second law** (found when SIZE 80
broke poly into vertical knob piles): every @container breakpoint is
em, never px — the panel shrinks through the font cascade, so a px
breakpoint silently collapses its layout at 90/80; em resolves
against the container's own scaled font-size and rides along
(guarded: check:conventions rejects px in @container conditions).
Related rack law: slots never give up their width to a narrow
window — max-width caps came off device-slot; a squeezed rack scrolls
like the board does. Knobs keep the dark style —
ring and cap both dark, but a clear value step apart, or the cap
vanishes and the rotating gear silhouette reads as misalignment. And
the menu dock's group gap (26px) must beat the steppers' internal
gaps, or THEME/SIZE/preset ghost buttons read as one run-on strip.
**RETRO was ditched and DARK rebuilt** on the owner's direction — first
as the TE language's night chassis, then (same session, owner's call:
"Dracula or, even better, Catppuccin Mocha") as **Catppuccin Mocha on
the TE hardware grammar**: crust/mantle/base surfaces, lavender-white
text (`#cdd6f4`), MAUVE (`#cba6f7`) as the one lit state, Catppuccin
blue for MIDI-learn, and every device accent drawn from the Mocha
accent row (poly sky, monolog yellow, drumlin peach, dischord mauve,
rudiment pink, grainfield green, verb sapphire, stutter blue, MOTION
yellow, SONG teal…), so the whole rack reads as one palette. The
camaïeu survives as Mocha-base tints nudged toward each zone's hue at
equal weight. Dark keeps the compact `--knob-label-gap: -5px` — its
lavender silkscreen floats legibly over the dark gear teeth. Chrome
buttons rim in `--light-secondary` (subtext ink). Contrast scan: 326
text elements, zero failures in each skin. A stored
`ui.theme: "retro"` sanitizes to dark by the existing key-membership
check. Rudiment's grid cells got real theme tokens
(`--rudiment-cell-color` / `--rudiment-cell-alt-color`): the role
fallbacks collided after the rebuild (alt fell on `--medium` ≈ the
grid panel's own weight), so the 4-step alternation now sits on BOTH
sides of the panel value — sunken wells vs raised wells — in each
skin.

## Phase B — reclaim the space

Each item is small and screenshot-driven; land them as separate passes so
the eye can veto one without losing the others.

### U3. [x] Transport strip diet — done 2026-12-21
Two sparse rows today. Tighten the clusters, let the preset bar share the
row until width forces the wrap, and give the strip a height budget. The
chrome-never-leaves-the-viewport rule stays.

**As built:** every cluster one step tighter —
transport gap 18→10px, bar padding 6→4px vertical, play 30→26px,
stepper/tap buttons 24→22px (preset/theme bars follow via the shared
`--preset-bar-height` fallback), BPM LCD 52→46, position 64→56, preset
LCD 124→104, theme LCD 60→52, size LCD 40 (36 clipped "100"). Height
budget in the strip's comment and in fact: ≥ ~1360px windows fit ONE
row at **35px** (was 73) — transport, THEME/SIZE and the whole preset
bar share the line; narrower windows wrap the menu to a second line at
**61px**. Wrap mechanics untouched; zero LCD clipping measured either
way.

### U4. [~] Rack density — the desk (awaiting the eye)
The slot costs too much chrome for what it frames: header band, outline
font title, inner padding, panel margins. Shrink the frame, not the
controls. Revisit `--rack-slot-width` (can it breathe with the viewport?),
and give an emptier rack a reason to look intentional (the prepared "+"
slots read as holes today).

**As built (second pass — the owner's brief: "width AND height should
not have to be fixed, just like devices from different manufacturers on
my desk"):** the rack is ONE desk. Rows flattened (sessions and presets
restore row-major into a single packed row — COLD FRONT's three shelves
and their seams are gone; the new-row drop zone retired with them).
Children keep the user's ORDER and a skyline packer does gravity: each
device rests at the lowest spot that fits, ties to the left, so mixed
sizes interlock — tape, echo and verb sit in a line beside a synth at
their own widths. Compact devices (tape, echo, drive, chorus, verb,
stutter, motion, song, audio-in) declare `naturalWidth: true` on their
registration descriptor and shrink to fit-content (tape 428px, echo
402px vs the 698px slot); synths, sequencers and drumlin keep the full
footprint. Mount/eject/fold/density re-settle the desk (transform 0.25s,
first paint un-animated, one ResizeObserver per row + children, rAF
batched). Drop marker = a shelf line at the nearest device's gap, as
wide as that device; the prepared "+" bay packs last, exactly where the
next mount lands. Verified dark+light at 1800px (no settled overlaps),
density 100/90/80, eject/fold re-settle, marker geometry probed.
(The packer has since graduated from skyline to free rectangles —
holes fill, margins hold on every side, folded gear keeps its
footprint.)

**Chrome pass (third pass):** the header band slims to one control row
plus a whisker — padding `8px 1.5em` → `4px 0.75em` (token
`--slot-header-pad`), gap 12→8px, title 1.1em→1em, every header
control (LCD steppers, selects, KB/LEARN/SYNC/EJECT, fold) 24px →
`--slot-control-height` 22px, the transport diet's idiom. Measured
live: CONSOLE header 40→30px; instrument headers (whose controls wrap
to two rows since OUT joined IN/CTRL/KB) 72→60px. Verified dark+light,
SIZE 100/90/80 — heights stable, no clipping, desk re-settles through
the ResizeObserver. **`--rack-slot-width` stays fixed, by decision**:
panels are tuned at 698px against em container breakpoints, and a
viewport-breathing width would re-pack the desk and reflow every panel
on each window resize — jitter for dead air the naturalWidth gear
already fills. Owner can veto either call.

### U5. [~] Mixer board density — the console spans what it spans (awaiting the eye)
Prepared strips stop costing width: twelve empty columns become one "+"
affordance (mount affordances stay — picker, drop). The board's height
budget shrinks (EQ/SENDS density toggles already exist — make the compact
state the default state worth living in). CLICK/MASTER stay anchored.

**As built (footprint pass, the owner's phrase: "spans what it spans"):**
the mixer stays dock furniture (the console is the desk's fixed
centerpiece — faders must never scroll away with the rack), but it stops
padding the window: strips + ONE prepared "+" bay + CLICK/MASTER wrap in
a `.console` that takes content width (fit by max-width: 100%), strips
at a fixed desk-cell width instead of flex-growing, master section
closing the console instead of floating at the far edge. Mount/eject
grow and shrink the console honestly (418px empty rack → 514px with one
effect at density 100); a squeezed window scrolls the channels, never
shrinks a control (access-safe rule kept). Verified dark+light,
densities 100/80. **Superseded in direction**: the owner's challenge
landed — the dock itself is slated to dissolve when the mixer becomes a
desk device (core ROADMAP item 29, the routing split); the height
budget question dies with the dock. This footprint pass is the bridge
state until then.

## Phase C — the zones

### U6. [ ] The workspace question — how the zones present
Explicitly exploratory, mock-first: the rail/rack/board/transport
arrangement itself. Candidates to mock and judge by eye, not decide in
advance: board as overlay vs docked; rail as drawer vs column; a focus
mode per device (one device large, the rack as a filmstrip); resizable
splits with persisted geometry; where the patchbay/menu chrome belongs.
Keep the access-safe rule from the first board pass: chrome may hide a
device, never trap one. Several mock rounds are expected before any
commit; the kept mock becomes the spec for a real build pass.

## Phase D — fluency (the hands)

The goal stated by the owner: a user should be amazed how fluent they get
at editing a control or a piece of pattern. Fluency = the gesture you
guess is the gesture that works, plus the feedback that tells you it did.

### U7. [x] Control fluency pack — done 2026-12-28
One gesture grammar for every continuous control, everywhere: drag
(already), wheel (already), **fine-drag modifier** (Shift = 10× finer),
**double-click = default**, **click the value to type it**, a live value
readout while touching (real units, not raw 0–127 — the Range lives in
the engine, so this needs a per-param display map or a readout of the
mapped value posted back). Steppers get press-and-hold repeat. The learn
affordance (L / learn wrappers) reads the same on knobs, faders and
strips. Keyboard focus + arrows on the focused control.

**As built (committed bd42e24):** all of it, on the two primitives so
every device inherits — Shift = ×10 fine (Alt keeps ×4) on drag, wheel
AND arrows; double-click = default via `.defaultValue` wired at every
declaring site from the device's default state (never hardcoded in a
panel); the readout is TOUCH-ONLY (hover sprouts nothing — owner's
call), lingers ~1.2 s as the click-to-type window (Enter/Escape/blur);
real units where the panel knows the map (mixer dB/Hz/%, strum ms) via
`.format`/`.parse`, raw 0–127 elsewhere — per-param maps beside each
instrument's ControlID regs are the cheap path when wanted; steppers
auto-repeat on hold app-wide (`stepper-hold.ts`, one composed-path
document listener over the idiom classes); Tab focus + arrows,
focus-scoped, never colliding with armed-KB shortcuts; learn affordance
aligned (slot LEARN tooltip, strip L blink). Idiom codified in
CLAUDE.md + add-synth. **Parked for U9**: the `control-readout` service
— one transport-strip LCD showing the last-touched control (then the
touch bubble can retire if the eye prefers).

### U8. [x] Pattern fluency pack — built 2026-12-28, awaiting the eye
The three sequencer grids + MOTION's step lane converge on one editing
grammar: drag-paint (already), brush cycling (already) — add **selection**
(drag a range), **copy/paste** (steps, lanes, whole patterns, across
pattern slots), **nudge/rotate** (shift a pattern left/right — polymeter
lanes rotate per lane), **vertical drag on a pad = velocity**, and the
keyboard-first path generalized from sequels (cursor + digits/arrows work
on every grid, gated by KB arming as always). Feel data (CHANCE/RATCHET)
travels with copied steps.

**As built (uncommitted — the eye is the QA):** one shared gesture module
(`src/components/common/grid/step-gestures.ts`: slop-4 axis classifier,
velocity-per-pixel map, `PatternClipboard`, `rotatedFrom`, safe pointer
capture) feeds all four grids. **Shift+press/drag = selection**
everywhere (plain press re-anchors; shift+click extends from last touch;
tokenized ring + veil, `--grid-selection-color`/`--grid-selection-veil`
in both sheets). **Vertical drag on a pad = velocity** (1 MIDI/px, Shift
fine ×0.1, touch-only `VEL n` bubble in the U7 LCD grammar; an empty pad
paints with the brush first, then rides). **Copy/paste** is one
module-scope clipboard per device kind (volatile, spans instances and
pattern slots): selection → steps clip, none → whole-pattern snapshot
(length included), rudiment lane strip gets CPY/PST (lane clip carries
per-lane LEN); copy reads the CONTROLLER, never the render mirror, and
feel bytes travel (chance, ratchet, slide/tie bits). **Rotate** =
buffer-level `rotate(pattern, ±1)` on all three sequencers — rudiment
rotates each lane within its own effective length (polymeter-true) —
exposed as ROT ◀/▶ panel buttons (idiom classes, hold-repeat free) and
Alt+←/→. **Keyboard**: Shift+←/→ extend, ↑/↓ velocity ±5 (Shift ±1),
Escape clears, Backspace/CLEAR and Ctrl/Cmd+C/V are selection-aware —
armed-KB gated on the sequencers; MOTION's lane is focus-scoped
(tabindex in STEP shape) since modules have no KB arming. Selection
clears on pattern switch; worklet pattern-switch contract untouched
(edits are SAB writes, as before). **Parked for U9**: velocity→pad
brightness (collides with the chance dim tiers — needs the eye).

### U9. [x] Feedback pass — done 2026-12-28
Hover states, active/pressed states, drag cursors, value flashes on
external writes (MIDI-learn, automation park/release), and the
record/burst LEDs audit: nothing you can touch should look inert, nothing
inert should look touchable (ghosting already carries the second half —
finish the first). Cheap, wide, last — it polishes whatever B/C/D built.

**As built (uncommitted — the eye is the QA):** one shared sheet,
`src/components/common/controls/pressable-styles.ts`, prepended to every
button-bearing component (43): hover brightens, pressed shades and sinks
0.5px — `filter: brightness()` on the new `--pressable-hover/-active-
brightness` tokens (dark lifts 1.25/0.8, light aluminum shades 0.92/0.84),
`:where()`-wrapped so any component rule overrides; disabled stays inert.
Knob/fader svgs answer hover the same way; the OUTPUT pill (a div) carries
the pair by hand; rudiment's div cells get the hover explicitly.
**External-write flash**: a silent `.value` set on knob/fader (controller
setters — MIDI-learn, automation, strip automation; `change` never fires
there by contract) rings the control in `--control-flash-color` for 450 ms,
re-armed per write so a MOTION sweep stays marked; gated by hasUpdated
(mount/preset bindings never flash) and by the gesture/linger window.
**Central control readout** (the U7 hand-over sketch): knob/fader publish
{context, name, text, source} on every gesture through the
`control-readout` singleton (context = ancestor device-slot name, or
`readout-label`); a `<control-readout>` LCD docks in the transport menu
beside OUTPUT, speaking the menu row's voice — 11px Silkscreen at full
`--lcd-text-color`, uppercase; when the glass runs out the CONTEXT
ellipsizes first (dimmed 0.7 for hierarchy) and the control's NAME and
value never give way — and doubles as click-to-type (writes back through
the source's own parse/clamp; proven: typed "2.5" → strip EQ +2.5 dB).
Empty state = "TOUCH A CONTROL" at full glow (the owner's call: a
ghosted screen read as broken gear; a deliberate LCD-voice exception to
the no-explainer rule). The U7 touch bubble is RETIRED (the owner's
call, eye decision B settled): the LCD is the one value readout and the
one typing target; `linger` survives in the primitives only as the
own-echo flash gate. Cost noticed: at a 1024px window the 140px LCD
wraps OUTPUT onto a third menu line (two lines again at SIZE 90/80 or
wider windows).
**Drag cursors**: slot label and rail entries grab/grabbing (entries were
pointer), velocity drags flip all three sequencer grids to ns-resize for
the gesture (MOTION's lane and SONG cells already spoke it).
**LED audit**: one physical idiom everywhere (dark well, colored fill +
glow — MIDI ports, GR, burst, AUDIO IN); the one outlier fixed —
grainfield's RECORDING state was accent-green, now `--rec-color` red (the
sequencers' REC law; ARMED keeps the accent as a wait). Red-lit states
letter like every lit button — `color: var(--darker)`, the chassis color
(light-on-red in the light skin, where `--lighter` was reading as black
ink): the three sequencer RECs, grainfield live, strip MUTE.
`lcd-element`'s two pre-guard literal fallbacks (`gray`/`darkslategray`)
dropped.
**Velocity→brightness on pads** (the U8 collision): built behind the
`__setVelShade(true)` dev handle (`--vel-shade` on :root, never
persisted) — ON, sequels/dischord pads take depth = velocity (rudiment's
soft/mid/acc idiom, continuous: 30–100% accent mix) and CHANCE moves from
background to opacity, the rudiment separation; OFF is bit-identical to
the shipped look. Screenshots both ways, both themes — the eye picks.
`midi-control-wrapper.ts` (zero consumers) removed. Verified: npm run
check green (177-token parity), live on a scratch :5177 — flash, readout
round-trip, hold-repeat (9 steps/s), cursors, both themes, SIZE
100/90/80, zero console errors; scratch state restored, server + launch
entry removed.

## Phase E — small screens (bonus, not mandatory)

### U10. [ ] Playable on a phone
Not a redesign: breakpoints over the same zones. Rail becomes a drawer,
board an overlay, slots go fluid-width single-column, touch targets grow
past 44px under `pointer: coarse`, the transport strip prioritizes
PLAY/BPM. "Playable" is the bar — tweak a pattern, ride a fader, jam on
the KB — not "designed for".

---

Exit criterion for the whole roadmap, in the owner's terms: switching the
skin restyles everything from one file; nothing on screen reads as wasted
space at a glance; a first-time user edits a pattern and sweeps a filter
without being told how — and gets visibly fast at it within minutes; and
the owner stops calling the UI clumsy.
