# Roadmap — from instrument collection to DAW

This is the **metaplan**: the ordered list of projects we execute one at a time.
Process: pick the top open item → produce a concrete implementation plan (plan
mode) → approve → implement → verify per CLAUDE.md → mark done here. Items may
be reordered between cycles; scope notes below are starting points, not specs —
the real spec is the per-item plan, written just-in-time. UI/UX work has
its own track with its own (iterative, eye-QA'd) process:
[UI-ROADMAP.md](UI-ROADMAP.md).

Status: `[ ]` planned · `[~]` in progress · `[x]` done

---

## Phase 0 — Know the ground

Audits first: the DAW shell will multiply whatever per-instrument costs exist
today (N mounted devices instead of 3 fixed ones), and DSP fixes get more
expensive once more engines are built on the same patterns.

### 1. [x] Scalability audit & improvements — done 2026-08-07
Everything below the future shell is now multi-instance-safe, leak-free, and
guarded: per-instance worklet state (+ change-gated params), per-slot plugin
instantiation keyed by slot id, full disposal chain with real teardown on
unmount, one app-level MIDI-learn adapter, slot-scoped sequels storage,
polyticks preset back-compat, routed-channels-only metering, metronome
through the mixer, wasm heap growth (flags unified with CI), and a
conventions guard for the workletFiles map. Verified live incl. a
two-monolog multi-instance smoke test. **Deferred findings for items 3/5/6
live in [docs/scalability-audit.md](docs/scalability-audit.md).**

### 2. [x] DSP audit & improvements — done 2026-08-07
Nine QA'd batches over both engine flavours + the mixer path + the sequencer
clock: envelope/retrigger clicks killed, the saw polyBLEP sign fixed, all
four monolog filter models repaired (KORG rebuilt as a true Korg35),
smoothing on every param path, voice headroom, modulation semantics
(semitone pitch LFOs, perceptual velocity, reachable accent), denormal
guards + hot-path cost cuts, a tempo-honest sequencer clock, and the
template upgraded to model house DSP standards. **Findings ledger and
deferred items (notably sample-accurate event scheduling → item 4) live in
[docs/dsp-audit.md](docs/dsp-audit.md).**

## Phase 1 — DAW foundations

### 3. [x] Dynamic device mounting (the shell) — done 2026-08-07
The shell owns the rack: mountDevice/unmountSlot with full lifecycle
(instantiate → route on a free mixer channel; ramp silent → dispose →
unroute), a device browser rail fed by descriptors (kind + accent added,
dead `tag` dropped), hold-to-eject, collapsible slots (folded devices keep
playing), full-session persistence (layout + per-device state,
`core/rack-storage.ts`), and **KB arming gates ALL computer-keyboard input**
(unarmed sequencers ignore transport keys; N armed respond — groundwork for
item 4's per-device transport commands). Keyed slot rendering makes element
identity follow slot identity. Remaining shell-adjacent items live in
[docs/scalability-audit.md](docs/scalability-audit.md). The device-vs-module
contract is reserved in the `kind` enum; modules land with items 6/7.

### 4. [x] Transport & clock sync (live mode) — done 2026-08-07
The jitter is gone and the mother clock exists. Frame-stamped events
(mod 2^24, ring slot +3) emitted from a 24 ms-lookahead scheduling clock,
applied by instruments in their exact block — measured 91/91 events on time
with 13.5–23.5 ms margin; sample-exact sub-block rendering evaluated and
deliberately skipped (constant ≤2.9 ms residual, jitter-free; see
docs/dsp-audit.md). TransportController (shell-owned, AudioContext-anchored,
pluggable sources — MIDI clock in later drives the same calls): SYNC per
slot, shared sample-anchored downbeats, beat-quantized local launches, ghosted
child BPM, persisted with the session, plus a minimal transport bar (final
chrome home: item 4b). Stop releases exactly the sounding notes (tracked in
the drain) instead of 128-note bursts; instrument rings 64 → 256. **MIDI
clock in/out remain future work by design** (no hardware to test).

### 4b. [x] DAW workspace layout — done 2026-08-09
The page became a workspace: daw-element is a 100vh grid — a collapsible
device-browser rail docked left (kind sections, accent nameplates), an
independently scrolling rack viewport, a thin top transport strip (global
menu grows there), and a bottom hardware-desk mixer board (contiguous
full-width strips, CLICK + MASTER at the right; folds, meters stop drawing
while folded) — settled after a UI-pattern review of DAW layouts.
Sequencer metronomes sum into a shared CLICK bus instead of eating
channels. **The rack is user-arranged rows** with drag-and-drop (label =
handle, drop markers, new-row zone, empty rows prune, row indices persist);
the default is one flowing row that wraps, so wide viewports stay fully
used, and prepared "+" slots pad the last line to screen capacity — drag a
device off the menu onto one to mount it there (shared `device-menu`). Conditional-relevance codified: SYNC ghosts local
transport, CYCLE ghosts off non-square waves. `--rack-slot-width`
tokenized; AudioContext unlock shipped with item 4 (power-on overlay).
Item 5 lands into the docked mixer instead of being styled twice.

### 5. [x] Mixer: dynamic routing, EQ, effect loops, audio input — done 2026-11-02
Six QA'd batches. Channels are dynamic (slot-keyed, created on mount, ramped
silent on eject) and the full-width board pads its unused capacity with
prepared strips — clickable (shared `device-picker`, also on rack "+" slots)
and drop targets, with devices droppable anywhere on the rack. Per-channel
insert chain landed with its first resident (3-band EQ: low shelf 120 Hz,
sweepable mid, high shelf 8 kHz, ±15 dB); desk fader law (+6 dB headroom,
unity at 3/4 throw) with the state kept in linear amplitude; master safety
limiter + GR LED. Effect loops proved with ECHO (`src/devices/echo`, native
tape delay — Butterworth tone after a lowpass-Q-is-in-dB self-oscillation
bug, tanh loop saturator): one post-fader send bus per mounted effect, the
return on the effect's own ⏎ channel, and **returns never send** (cross-
sending returns measured a ×10^8 runaway cycle). AUDIO IN shipped as a
device (gesture-driven permission, LCD input stepper, MONITOR gate default
OFF, tracks stopped on eject). Mixer state persists per slot (gain/pan/mute/
solo/eq/sends, pruned) + master/click on the session; legacy sessions load.
Monolog's four filter models level-matched in the kernel (<1 dB spread,
post-saturator trims). Duplicate mounts auto-number; `src/devices/*` joined
the conventions guard. **MIDI-learn persistence and effect chaining (cycle-
aware sends) deliberately deferred** — items 8+.

## Phase 2 — DAW modules

### 6. [x] Automation routing module — done 2026-11-03
Four QA'd batches. MOTION is the first `kind:"module"` device (descriptor
`type:"control"`: no audio, no MIDI, no mixer channel) — an automation
source routed to any learnable param of any mounted device through the new
**ParamDirectory** (`src/control/param-directory.ts`): the shell registers
every Learnable mount, and automation dispatches straight to
`handleControlChange(ControlID, raw)` — the MIDI-learn addresses — so the
target's engine AND panel knob follow, with zero session-save churn
(knob-element now fires `change` on user gestures only). Timing rides a
silent worklet tick clock (port messages — hidden-tab-proof); synced, the
cycle reads `transport.beatsAt()` live off the shared downbeat (DIV
4B…1/32, tempo changes free), free-running it's a RATE accumulator
(0.02–20 Hz) — SYNC ghosts RATE/RUN, free ghosts DIV. Shapes
SIN/TRI/RMP/SQR/S&H plus a 16-step drag-bar lane (paint across with gap
interpolation, COUNT 2–16), universal GLIDE slew (one-pole, 2 ms–2 s),
MIN/MAX range (inverts), playhead + output meter (rAF, value-quantized),
INIT preset. One target per module — mount more MOTIONs for more lanes
(they cost no channel). Rode along: sequels gates SEQ_BPM control writes
under SYNC (the ghosted stepper's rule now covers MIDI-learn/automation
too) and a 400 ms retarget settle so browsing the DEVICE stepper can't
slam params in passing. **Mixer-param targets and module-as-target
deferred** — dispositions in [docs/scalability-audit.md](docs/scalability-audit.md).

### 7. [x] Song mode module — done 2026-11-04
Three QA'd batches. SONG (`src/devices/song`) is scenes + chain — groovebox
song row, not timeline, decided at plan time: the transport stays beats-only
(no bars/locate API), so arrangement lives entirely in the module.
Groundwork: sequels grew frame-targeted addressing (**PatternAddressable**,
`core/types.ts`, resolved through ParamDirectory entries) —
`selectPatternAt(i, frame)` lands the pattern's step 0 sample-exactly on the
bar with the WORKLET as single authority (config syncs only on
`__pattern_applied`; the config-driven path stays suppressed until it
catches up), plus a scheduler-level mute (note-ons gated, frame-stamped offs
flow, the open slide releases ON the bar; volatile by design). A scene =
per-sequencer cells (pattern `A0–D9` / `M` / `—` no-change, slot-keyed, so
cells survive ejects invisibly); launches are instant when stopped or
unsynced (snapshot recall) and bar-quantized under a running master (~80 ms
dispatch lead, 64-frame boundary safety, measured ~20 ms scheduling lead at
120–180 BPM). The chain plays scenes in order, N bars each, mapped from the
**absolute** master bar: manual launch takes over (CHAIN off), re-engaging
rejoins the song position, LOOP wraps or holds at the end (a module never
stops the master), stop/start restarts at entry 0, tempo changes re-aim the
pending dispatch. Eject lifts every mute SONG set. **SEQ_PATTERN/SEQ_MUTE
ControlIDs (MIDI pattern-launch) and scene-mute re-apply after reload
deferred** — dispositions in
[docs/scalability-audit.md](docs/scalability-audit.md).

## Phase 3 — Devices & niceties

### 8. [x] Effects suite — done 2026-11-05
Four QA'd batches. The loop suite grows to four: DRIVE
(`src/devices/drive`, parallel saturation — pre-gain into a static
tanh(30x) shaper, 4x oversampled, so the DRIVE knob rides ramped gains
instead of swapping curves; Butterworth tone; 1/√drive loudness makeup) and
CHORUS (`src/devices/chorus`, two delay voices 15/21 ms swept antiphase by
one shared sine LFO, panned apart by SPREAD, −3 dB sum, no feedback path)
clone ECHO's native-node pattern; VERB (`src/devices/verb`) is the **first
worklet-flavoured effect** — an 8-line FDN in pure JS (mutually-prime
lines, unitary Hadamard butterfly, DECAY as true T60 0.3–12 s, per-line
one-pole DAMP 14 kHz–800 Hz, SIZE ×10 gliding the read offsets through
fractional reads — the glide IS the tape pitch-bend), params as port
messages raw 0..127 smoothed in-processor (SharedParamBuffer stays the
instrument contract), denormals flushed at every feedback write. Item 5's
two deferrals resolved: **effect chaining** landed as the DAG rule — a
return's send tap exists ⇔ the effect→effect edge keeps the send graph
acyclic (`canSend` DFS; taps on returns are lazy, zeroing deletes the tap
and frees the reverse edge; persisted cycles zero on restore; knobs ghost
per edge, "would close a feedback loop") — because even a zero-gain tap
closes a real cycle through the effects' delays; and **engine flavour**:
JS worklet until profiling says wasm (SIMD/many-instance DSP is the
crossover, not an 8-line FDN). Solo went **solo-safe for returns** (item
7's open flag): tails stay audible under solo, mute stays explicit.
Verified live: tails track T60 to the decibel, maxed feedback/decay chains
stay bounded (limiter untouched as backstop), chains persist across
reload, eject prunes edges. **PHASER and send-knob drag resolution
deferred** — dispositions in
[docs/scalability-audit.md](docs/scalability-audit.md).

### 9. [x] Drum synthesizer — done 2026-11-05
Four QA'd batches. BEATNIK (`src/instruments/beatnik`) is the first
instrument born into the post-shell plugin contract — six analog-modeled
one-shot voices (KICK, SNARE, CLAP, closed/open HAT, 3-pitch TOM),
**pure-JS worklet by item 8's flavour rule** (a fixed 6-voice one-shot box
is the opposite of the SIMD/many-instance crossover; the processor can
become a wasm-kernel shim later at zero contract cost). **Triggers land
sample-accurately inside the block** — frame-stamped events keep their
in-block offset into a per-sample render loop — retiring dsp-audit's
deferred block quantum for exactly the case it was deferred for. GM-mapped
(35/36 kick … 41–50 toms at −5/0/+5 st; note-offs never enter the ring —
sequels' GATE is inert on drums by design), keyboard-playable
(`keyboardOctaveShift: -12`). House DSP throughout: exp decays by
recursive multiply with a −80 dB deactivation floor, kick/tom exponential
pitch envelopes, perceptual velocity under a global ACCENT depth law
(gain = 1−a + a·(v/127)^0.6), trigger-time params snap while LEVELs ride
10 ms one-poles, and the hats are ONE shared six-square polyBLEP bank
(TONE scales the inharmonic set) through fixed 10 kHz/7 kHz sizzle
filters into two VCAs — **a CH hit chokes OH through a ~3 ms fade**, the
dsp-audit two-stage-fade idiom's first implementation. The control plane
is one table: 20 ControlSpecs drive panel setters, MIDI-learn,
ParamDirectory/MOTION and syncParams through a single `setControl` gate.
EIGHT (boomy/loose) and NINE (punchy/bright) factory kits ride
`createBeatnikState` defaults (append-only safe). Verified live: choke
timing, tom pitch ratios, SNAP/TONE spectra, a 23-event polymetric bus
burst, MIDI-learn + automation dispatch, kit persistence across reload.

### 9b. [x] BEATNIK expansion — new voices, note selectors, split hat tone, separate outs — done 2026-11-05
Four QA'd batches, user-requested after the kit's first sessions. **RIM,
RIDE and CRASH** join (9 voices): the 808 rimshot (two Q8 resonant bands
rung by a 4 ms burst) and two cymbals, each owning a **MetalBank** — the
hats' six-square polyBLEP bank extracted into a per-voice class, so
retuning one metallic voice never bends another's ringing tail (which is
also what let **CH and OH split their TONEs**: param 11 stays the CH tone
old sessions saved, OH_TONE appends). **Per-voice receive notes**: nine
LCD steppers (C4 = 60 names — the sequels convention), processor-resolved
from params, tom answers base ±2 at ∓/±5 st, and two voices on one note
BOTH fire (layering by design) — the multi-alias GM map retired with the
selectors. **Separate outs** landed as the first `HasAuxOutputs` device
(`core/types.ts`, optional contract): a STRIP toggle per voice moves it
onto its own mixer channel keyed `slot:voice` (full EQ/pan/sends/solo) —
the shell reconciles strips against the device's routed set and confirms
each via `setAuxActive` (a full board bounces the toggle), the processor
crossfades route flips over 10 ms (never a click), aux strips persist per
voice (`RackSlotEntry.auxMixer`) and sweep on eject, multi-instance
clean. PARAM_COUNT 20 → 48 (append-only throughout); the panel reflowed
to two zone rows to stay inside `--rack-slot-width`. Verified live:
isolation (routed kick 0.000 on main, full on its strip), strip + pan +
toggle surviving reload, second-instance eject with zero leftover
channels, independent hat combs, tom pitch ratios, layered flashes.

### 10. [x] Chord sequencer — done 2026-11-05
Two QA'd build batches + an integration pass that needed zero fixes.
DISCHORD (`src/instruments/dischord`) is the second sequencer — sequels'
full contract surface (midi-source + CLICK-bus click, TransportChild,
PatternAddressable speaking A0–D9, HasPresets, slot-scoped
self-persistence) gone harmonic: device-level KEY × nine heptatonic
SCALEs, steps hold DEGREEs (1–7, octave −2..+2, velocity) stacked in
diatonic thirds (VOICES 3/4/5 = triad/7th/9th) with a per-step QUALITY
override (MAJ…SUS4) escaping the scale, painted on a degree-numeral grid
by a TIE/DEG/OCT/QUAL/VEL brush. Chord expansion runs **in the processor
at schedule time** on the dual-clock scheduler, and the chord-safe ring
discipline landed with it: reserve the whole burst before writing any of
it, all ons before any off, offs in on-order, stamps non-decreasing in
write order (strummed ons ascend; a tie transition's held offs stamp at
the last strummed on — at STRUM 0 byte-identical to the 303 slide). **TIE
generalizes the slide to N notes with common-tone sustain** (repeating a
chord under TIE is zero events; tying into a new chord is a legato change
— measured: SMOOTH voiced Fmaj7 one semitone off Am7, moving one voice).
SMOOTH picks the minimal-motion inversion greedily; LEAD/BASS flips
emission order so a mono target (last-note priority) tracks the top line
or the roots; STRUM (0–60 ms per-note rake) rides future frame stamps
through the lookahead. Learnable (DIS_BPM gated under SYNC, SWING, GATE,
STRUM) — resolving item 7's note: the ParamDirectory stays Learnable-only
and SONG addresses DISCHORD through it. Verified live: downbeat
sample-exact on the master anchor, bar-exact SONG scenes + volatile mute
(eject lifts), MOTION sweeping STRUM, hidden-tab timing (180/180 events
delivered early, none late), two-instance isolation, global stop
releasing exactly the sounding notes. **Chord capture/recognition
deferred** (receive() is a stub that keeps KB arming alive) —
dispositions in [docs/scalability-audit.md](docs/scalability-audit.md).

### 11. [x] LFO clock sync — done 2026-11-06
Three QA'd build batches. Every instrument LFO — the template's new
vibrato reference, monolog's, polyticks' two — gets a per-LFO **SYNC**
toggle and a **DIV** LCD stepper over a shared, append-only
`core/divisions.ts` (4B…1/32 plus dotted 3/4, 3/8, 3/16 and triplet 1/6,
1/12, 1/24, walked by `stepDivision()` in beats order so steppers stay
musical while stored indices stay stable; MOTION reads the same list,
mirrored in `dsp/lfo.h` `kDivBeats` and the template processor). The
clock reaches the engines through a new passive **ClockObserver**
contract: TransportController notifies observers on start, stop and
every tempo re-anchor (wired at mount, independent of the slot SYNC
opt-in), controllers post a `__clock` snapshot, and processors read the
phase **absolutely** each block — `frac(beats / divBeats)` off
`currentFrame` — never accumulating it. So a tempo change is
phase-continuous, master start snaps to the shared downbeat, and a
stopped transport keeps cycling at the tempo rate (live playing still
wobbles). The wasm engines take `*_set_clock(beats, bpm)` per block and
run `LFOKernel::nextSampleAt`; polyticks computes one phase per block
for all voices, so chords wobble in unison. RATE ghosts under SYNC and
is gated in its setter (MIDI-learn/automation inert too), monolog's old
key-sync toggle renamed **KEY** and ghosts under SYNC. Polyticks swapped
to the shared LFOKernel along the way (NOISE now S&H's once per cycle —
the dsp-audit deferral closes). The conventions guard learned `*-node.ts`
and explicit C++ `PARAM_COUNT` values, so both wasm synths get a real
three-layer check. Verified live: measured rates exact (1/4 → 2 Hz,
1B → 0.5 Hz, 3/8 → 1.33 Hz at 120), gates inert on every input path, old
sessions load with SYNC off, free mode unchanged.

## Phase 4 — Workspace

The instrument rack is complete; the workspace around it grows next —
starting with moving between whole setups instead of living in one.

### 12. [x] App-level presets — done 2026-11-07
Three QA'd batches. Whole-workspace snapshots (`core/preset-storage.ts`,
`rack.presets.v1`) — rack layout, every device's state including the
self-persisting sequencers, mixer strips/EQ/sends/aux strips, master and
click, BPM — saved under a name and stepped from **`preset-bar`**, an LCD
stepper docked right in the top transport strip (its new `menu` slot)
with SAVE / SAVE AS / hold-to-delete and double-click rename, names
edited inline on the LCD (keys never reach armed devices). A virtual
**INIT** opens an empty rack and is never written: saving on it is
save-as. The autosaved session remains the **working copy** and records
which preset it descends from plus a dirty flag (`NAME*`), computed
against a canonical baseline taken once the rack has rendered; the
first step away from unsaved work reads `UNSAVED` and only a second
press discards. A switch is deliberate: queued (tap-through lands once),
transport stopped, the board blacked out behind a new post-meter stage
(`setBlackout`), the rack torn down through `unmountSlot` (modules
first, so SONG lifts its mutes while targets live) and the snapshot
remounted. Slot ids are kept verbatim per preset so MOTION targets and
SONG cells stay valid, which makes ids collide across presets — handled
by `SlotAware.forgetPersisted()`: slot-scoped keys are cleared after
dispose on eject/switch and before init on every fresh mount (sequels'
legacy unscoped-key fallback retired). Empty racks persist; the default
rack is first-launch only. Verified live: an eight-device preset
(sequels + DISCHORD patterns, EQ + echo send, beatnik kick on its own
strip, MOTION on monolog CUTOFF, a SONG scene/chain at 133 BPM)
round-trips byte-exact through INIT, another preset reusing `slot-1` for
a different device, and a reload; leak counts (plugins, channels,
transport children/observers) match each preset; legacy sessions open
as `INIT*`; a refused write reads `FULL`.

### 13. [x] Drum sequencer — done 2026-11-07
Three QA'd batches. SEQUELS speaks one note per step and DISCHORD speaks
chords — neither could put a snare and a clap on the same step. RUDIMENT
(`src/instruments/rudiment`) is the multi-lane form of the chord-safe
ring rules: 11 lanes (KICK SNARE CLAP RIM CH OH LT MT HT RIDE CRASH)
holding one velocity byte per step, defaulting to BEATNIK's receive notes
(its tom at base ±2 gives three tom lanes) and editable per lane (NOTE,
C4 = 60 names) for other kits. Each boundary collects every lane with a
hit, reserves ons + offs before writing, fires all ons on the step's frame
(same-note lanes dedupe to the louder hit) and the offs on one shared
gate-end bounded by the next onset — a full 11-lane burst measured on one
frame, exactly on a synced master's anchor. **Polymeter is one grid
index**: lane k plays `grid mod LEN` (PAT = follow STEPS), so a switch
rebases the grid and every lane lands on step 0 together; per-lane
playheads read the same index. The panel is an 11 × 16 grid with four
pages (following the longest lane, playing-page LED), a SOFT｜MID｜ACC
brush (60/100/127 — accent is just the loudest hit), drag-paint that
hit-tests on pointermove (touch-safe), lane mute buttons and a lane strip.
Full sequencer contract on DISCHORD's dual-clock scheduler: CLICK bus,
SYNC, PatternAddressable A0–D9 (SONG landed A1's crash exactly on bar 1;
an M scene silenced it, eject lifted the mute), presets (INIT, BACKBEAT —
snare + clap on 2 and 4 — BREAK, POLY), MIDI-learn BPM/SWING/GATE (BPM
inert under SYNC) through the ParamDirectory, and slot-scoped persistence
with `forgetPersisted` (a DISCHORD reusing `slot-4` in another preset left
no bleed; the preset round-trip and a reload came back byte-exact). The
shell learned **`preferredTarget`** in the plugin registration: a fresh
RUDIMENT wires its OUT to a mounted BEATNIK instead of the first
instrument. **Step record, ratchets/probability and direction modes
deferred** — dispositions in
[docs/scalability-audit.md](docs/scalability-audit.md).

## Phase 5 — the Niun Niggung pass

The rack is clean, precise and analog-modeled; the target record (Mouse on
Mars, *Niun Niggung*, 1999) is woozy, granular, lo-fi and unstable. The
measured fingerprint, gap analysis and a design sketch per item live in
[docs/niun-niggung-study.md](docs/niun-niggung-study.md) — sketches are
starting points, the real spec is each item's just-in-time plan. Ordered by
timbral impact per effort; the study doc is the shared reference.

### 14. [x] TAPE — lo-fi colour box — done 2026-11-28
One build batch + ear QA. Worklet send effect on the VERB pattern
(`src/devices/tape`), stereo-through (unlike VERB's mono sum): ZOH
sample-rate reducer (shared hold clock keeps the image) → bit quantizer
(16→4 bits, continuous) → wow/flutter — slewed-S&H and jittered-sine
modulated fractional delay reads, L/R sharing 70% of the wow so bass stays
coherent — → asymmetric tanh, 2× oversampled (half-band mirrored from
`dsp/oversampling.h`), normalized to unity small-signal gain so SAT grabs
peaks → hiss injected **before** AGE so the bed darkens with the signal →
AGE one-pole → DC blocker, denormals flushed. Measured on an offline-render
harness: wow to ±115 cents full-throw (over a semitone of wander — two
shyer calibrations, ±29 and ±58, were ear-rejected on the way) and ±5 at
the default of 40 on a pow-2.5 taper; flutter to ±40 cents at ~8 Hz; SRR
holds down to 500 Hz (images at −8 dB), crush to 3 bits (quantization
noise within 2 dB of theory), AGE floor 1 kHz (−18.5 dB at 8 kHz), hiss
bed −30.4 dBFS (the gain window sits ~9 dB above the dial to pay for the
noise's own RMS), unity clean gain, ~140× realtime. The read base RIDES
the smoothed wobble depths (2 ms + wow + flutter → ~3.4 ms wet latency at
the defaults): the first build's fixed 8 ms base let a full-throw wow read
past the write head — out-of-bounds NaN latched the one-poles silent,
caught in ear QA as "the sound stops" and regression-tested since (30 s
full-wobble render, zero non-finite samples). Panel zones **MOTOR · SAMPLER · HEAD** (born TRANSPORT; renamed —
it collided with the master transport strip), tape-oxide accent `#b08a5a`,
seven learnable knobs through the ParamDirectory, CASSETTE and DICTAPHONE
factory presets. Verified live: two instances isolated, eject sweeps the
return strip, session and reload round-trip; SAT at max rides ~+3 dB louder
(accepted by ear). Send-DAG rules are inherited shell code (not separately
exercised). Mixer insert hosting stayed out of scope.

### 15. [x] DRIFT — continuous pitch instability — done 2026-11-29
Two build batches + ear QA. `src/dsp/drift.h` promotes TAPE's WowGen to a
shared C++ kernel: slewed S&H random (target every 0.8–2.5 s jittered, two
cascaded ~150 ms one-poles), **stepped at block rate** (`nextBlock(frames)`,
block-scaled slew coefficient — drift moves well under a cent per 128
frames, so per-sample stepping buys nothing; one exp2 per voice per block).
Depth map everywhere: squared taper to ±50 cents, raw default 0 so old
presets stay byte-identical. Monolog's DRIFT knob sits next to DETUNE, and
each "VCO" rides its own trace — osc1 + sub (its divider) on trace 1, the
DETUNE unison osc2 on trace 2 (stored relative, `exp2(c·(v2−v1)/1200)`, so
the pair's beat breathes: measured locked 1.08 Hz at drift 0 vs 1.8–14 Hz
wander at max; a first coherent build was ear-rejected as inaudible solo).
Polyticks gained `PITCH_DRIFT` with one kernel per voice: a held A3+E4
chord's traces wander ±~45 cents each at full throw with −0.11 correlation
(independent) and dead flat at 0; the SPACE panel's start-phase knob
**relabeled DRIFT → PHASE** (label only — ControlID/ParamId/state key
unchanged) to free the name. Template carries the JS twin (`DriftGen`,
WowGen at block rate) as the reference idiom. PARAM_COUNT trios 32/44/10
guarded by check:conventions; max-everything stress (drift + detune + full
pitch LFO) renders finite.

### 16. [x] GRAINFIELD — granular sampler instrument — done 2026-11-29
Three build batches + ear QA. The app's first sample path:
`core/sample-store.ts` (the first IndexedDB code) keeps the ORIGINAL
ENCODED file keyed by its SHA-256 — dedupe by construction, ids never
collide, nothing deletes (eject leaves IDB alone; GC is a future
sample-manager item) — slot state carries only `{id, name}`, and decoded
PCM reaches the worklet as the app's first transferable postMessage.
Pure-JS grain engine: 8 note-keyed voices (steal-oldest) over one global
64-grain pool, shared 2048-float Hann table, linear-interp wrapped reads,
beatnik's frame-stamped trigger idiom with note-OFFs kept for the ADSR,
per-block SCAN playhead, overlap gain `1/√(density·size)`. 13 params, all
learnable; sage accent; the panel's waveform is the app's first `<canvas>`
(dpr-aware, redraws on update — nothing animates). Measured: C4→C5 doubles
the spectral peak; density character confirmed after a degenerate first
test (pure tone + zero jitter phase-combs between identical grains) was
rebuilt — low density CV 3.56 with 92% near-silent windows vs 0.06/0% high.
Preset EXPORT embeds referenced samples base64 under a top-level additive
`samples` field (8 MB/sample cap; over-cap travels as a reference and lands
MISSING); import re-hashes, so a forged id stores under its true hash and
the forged reference stays missing. **Factory samples un-deferred**: 6
synthesized mono WAVs (998 KB — rust/fog/murk/thud/grit/chime, rendered
deterministically by `scripts/factory-samples.mjs`, licensing-free by
construction), manifest `core/factory-samples.ts` with known content
hashes; a `getSample()` miss on a factory id fetches from the app's own
origin, hash-verifies and heals into IDB — verified from a wiped store:
FOG BED opened empty → ready → audible, all 6 files hash-match. Six
factory device presets pair bank samples with grain settings. Still
deferred: resampling AUDIO IN.

### 17. [x] STUTTER — clock-synced beat repeat — done 2026-11-29
One build batch + ear QA. The app's first clock-synced worklet effect
(`src/devices/stutter/`): the processor takes the instrument-LFO `__clock`
anchor and derives beats itself — division boundaries land at exact
in-block offsets, no tick messages. A 2 s stereo ring is always written;
at each boundary CHANCE (square taper) may seize the division that just
ended (copied, not frozen — history keeps flowing) and hammer it REPS
times: window n gains `DECAY^n`, reads at `2^(n·pitchStep/12)` clamped
[1/16, 4] (±5 st/repeat, squared taper), REV rolls per-window reversal;
~3 ms equal-power edge fades + read-end fade keep it click-free. Params
shape future windows only. Two more firsts ride along: TRIG is the first
**edge-detecting learnable** (handleControlChange fires on the rise across
64, swallows a momentary's 127→0 release; unquantized — capture and burst
NOW, mid-burst press retriggers; volatile, never in state) and the first
effect processor posting back to the main thread (`{type:"burst", on}` →
panel LED). One real bug found by measurement: on fractional grids
(1/16 @ 120 = 5512.5 frames) frame-counted bursts drifted up to REPS/2
samples past the true grid and silently swallowed a division per cycle —
fixed structurally by making grid bursts transition windows AT the
sample-exact boundaries themselves (TRIG bursts stay frame-counted,
deliberately off-grid; `_gridBurst` flag, 2×sf failsafe). Measured: repeat
joins exactly divFrames apart; decay ratios 0.245–0.254 vs mapped 0.25;
PITCH ladder 440→587→784→1047→1397→1760 Hz vs exact `2^(5n/12)`, clamp
holds; REV plays a rising chirp falling in every window; CHANCE 25/~80
boundaries at p 0.254; stopped master free-wheels on the grid, tempo jump
while stopped re-syncs without machine-gunning; stress (REPS 16, 1/32,
full PITCH+REV) finite; two instances isolated; eject clean. Factory
presets EIGHTH / RISER / SLACKEN. MOTION sweeps CHANCE through the
ParamDirectory for free; its SQR shape on TRIG = periodic forced bursts
(a feature).

### 18. [x] Sequencer feel pack — probability, ratchets, micro-timing — done 2026-12-02
One build batch + the full measurement battery (defaults are regression-
proven bit-identical, see below). Per-step CHANCE on all three sequencers
(byte 0 = always, 1..100 = fire percent; a failed roll IS a rest — it flows
through the existing rest branches, so sequels slides and dischord ties
always release deterministically at the nominal step edge). RUDIMENT adds
per-hit RATCHET (2–4 evenly spaced sub-hits, per-index rounding so
fractional grids never drift) as hits-shaped SAB regions
(`pattern*1024 + lane*64 + step`, append-only → old saves zero-fill to
"always/single"); SEQUELS appends a chance region at 5160; DISCHORD spends
its reserved step byte 3. HUMAN (config param + learnable knob beside
SWING/GATE on all three): symmetric integer stamp offset, mean 0, capped at
±8 ms AND 0.25·step — rudiment rolls per LANE (limbs drift independently),
the others per step. **The ring discipline generalized** (CLAUDE.md +
processor headers updated): stamps non-decreasing always; equal-stamp
ons-before-offs is cross-note only; a note's off lands STRICTLY before that
same note's next on (beatnik drops offs, but gated targets match by note).
Rudiment's `_emitStep` became a sorted-event writer (preallocated 128-event
list, insertion sort by stamp/on-before-off, one whole-step reservation)
with everything clamped under `hardLimit` = next onset − next step's
worst-case early shift − 1, so steps can never cross — proven and then
observed: 15.4k events at the 300 BPM/1-32/R4/HUMAN-max/chance-50 stress
with zero write-order violations and zero stuck notes. Measured: HUMAN 0 →
cycles exactly 22050 frames on the fractional 1/16@120 grid (bit-identical
regression); chance p̂ 0.487/0.287 at nominal 50/25 (n≈80), lanes
independent (both/one/neither 14/26/8); ratchet spacing spb/R ±2 frames for
R 2/3/4, same-note rule violation-free; HUMAN offsets all inside 2·maxOff,
mean 3 frames, RMS 293.5 vs 288 theoretical, step-fraction cap binds at
1/32; slide chains + chance 50 + HUMAN 100 for 20 s → zero stuck notes
(dischord ties likewise); `selectPatternAt` still lands sample-exactly with
feel riding the incoming pattern; full state round-trips a reload. UI:
CHANCE brush modes on all three grids (click cycles 100→75→50→25, pads dim
by tier), RTCH mode on rudiment (1→2→3→4, divider ticks), erasing a cell
sheds its feel. Noted pre-existing: sequels still writes without burst
reservation (≤2 events/step); a HUMAN knob crank between two steps can
release one off a drain late (≤8 ms, only while turning).
**Amended 2026-12-29 (owner's call): RUDIMENT ratchets divide up to 16 and
its CHANCE is gone.** `MAX_RATCHET` 4 → 16 (types + processor; the step's
event list 128 → 512), CHNC mode, the chance SAB region, its storage field
and controller API removed (the pattern buffer is runtime-only, so the
region simply went; a `chance` on an old save or factory preset is ignored
and the hit always fires — NIUN's drum pattern plays its former ghost hits
every pass). SEQUELS and DISCHORD keep CHANCE. Two things the bigger burst
forced: (1) every MIDI ring was 256 events and one ×16 step on all 11
lanes is 352 — the step would have been skipped whole at RUDIMENT's
output ring and dropped event by event at the instrument's — so the rings
are now one shared `MIDI_QUEUE_CAPACITY` = 1024, sized from that worst
case; (2) `hardLimit` was measured from the scheduler tick, which on an
immediate start sits a lookahead (24 ms) past the downbeat it stamps, so
the FIRST step after play lost its last three ×16 sub-hits — it is now
measured from the grid boundary. Measured after: 11 lanes × ×16 on every
step at 120 BPM and at 240 BPM/1-32 (sub-slot 86 frames), HUMAN 0 and
max, swing on → every sub-hit present, zero stamp-order violations, zero
same-note off-after-on, ring high-water 495/1024. UI: RTCH click adds a
sub-hit (… → 16 → single), a vertical pull sets the count with a ×N
bubble, a sideways sweep carries it, dividers draw from one `--rat`
property (a hatch past ~8) and RTCH mode prints the count on each hit.
Ear QA pending.

### 19. [x] ENSEMBLE — CHORUS grows up — done 2026-12-04
One build batch + ear QA. CHORUS (same id/name — persisted everywhere)
builds all six voice chains at birth and enables 2/4/6 by ramping per-voice
gains (no graph rebuilds, no clicks); output gain 1/√N keeps the N=2 sum at
the original −3 dB. New learnable WANDER: per-voice looped
AudioBufferSources (the app's first) holding 4 s of band-limited noise
(0.25–2 Hz harmonics, random phases per voice — decorrelation by
construction, seamless loop) → gain → delayTime, 0..6 ms. The band-limiting
lives in the buffer synthesis because a runtime biquad at 0.8 Hz passes
~0.6% of white-noise RMS — the knob would have been dead. The shared sine
stays, tapered and phase-alternated by pair (±d, ±0.8d, ±0.6d); bases
15/21/18/24/17/23 ms keep worst-case modulation (8+6 ms) inside
(1 ms, 38 ms) ⊂ maxDelay 60 ms. **The sketch's even pan fan was falsified
by measurement**: fanning voices across −s..+s parks inner voices near
center and correlation RISES with voice count (0.39 → 0.62, the opposite of
ensemble) — voices now ALTERNATE hard sides at ±spread (N=2 = the original
∓s pair), the Solina way: width is the sides' content differing. Measured
(mono saw → return, Pearson r over 5 s): defaults 0.38 ≈ the pre-change
baseline 0.39; 6 voices + WANDER 127 + SPREAD 127 → **r 0.059**, sweeping
through the Mompou target 0.15 on the way; wander now lowers r (0.30 at
default spread). Defaults are constant-for-constant the old graph (asserted
node by node), old-shaped states fall back to voices 2 / wander 0, factory
sessions untouched. Clicks: none stepping VOICES or sweeping WANDER (sine
delta test, max 0.163 ≈ the coherent-sum slope). Lifecycle: two instances
isolated, eject stops the LFO and all six noise loops, WANDER answers
MIDI-learn, state round-trips.

### 20. [x] RESAMPLE — the rack eats itself (and the room) — done 2026-12-05
One build batch + ear QA. Three orthogonal pieces, one owner each:
`core/capture-bus.ts` (the ParamDirectory idea applied to audio — owners
ADVERTISE tappable nodes, never wire them: the shell publishes MASTER
post-limiter/pre-blackout, every mixer strip publishes its post-pan node
from addChannel — monolog dry, a VERB return's tail, an aux voice — with
removeChannel unpublishing BEFORE its disconnects, and AUDIO IN publishes
a pre-monitor captureTap only while its mic is open, so REC ghosts
truthfully and capture works with MONITOR off);
`grainfield-recorder.js` (the deliberately dumb tape machine: two
UNWRAPPED frame numbers over the port — the 2^24 wrap is a ring
constraint, not a port one — in-block offsets at both edges, one
allocation per gesture in onmessage, process() allocation-free because
the finish transfers the FULL buffers plus a frames count and the main
thread slices; the app's first worklet→main transferable); and the
grainfield controller as conductor (ClockObserver bar math — bar indices
keep, frames move, so a tempo re-anchor retimes an in-flight capture;
transport stop is an abort gesture: armed cancels, recording
early-finishes trailing-trimmed). After `toWav` → `putSampleBytes` a
capture is INDISTINGUISHABLE from an upload — same decode, peaks,
export embedding (≤30 s stereo PCM16 ≈ 5.5 MB under the 8 MB cap), heal
and import re-hash. UI: REC/SRC/BARS in the sample zone, volatile (a
capture is a gesture; state would dirty presets); BARS reads FREE and
ghosts when the master is stopped — free-run until STOP, the AUDIO IN
path. Measured: 2 bars @120 lands at exactly 4.000 s with the downbeat
transient as sample zero (no backoff — the boundary IS the first
sample); free captures trim to the −60 dBFS crossings (1.2 s of lead
silence shed); per-channel capture off a strip verified; TOO LONG
refused past 30 s; stop-while-armed stores nothing; ejecting the source
cancels via unpublish-before-disconnect; ejecting grainfield mid-capture
leaves the master path alive; captures restore by id and ride EXPORT.
Field note from first use: shared MIDI channels layer armed devices by
design — the keyboard follows a channel step while armed (verified
through the real header), so collisions are a channel-map matter, not a
routing bug. Not exercised with real hardware: the mic itself (pane
permissions); its path is code-identical to the channel taps.

### 21. [x] NIUN revisited — the proof preset — done 2026-12-05
Built the record's way: the rack played a groove, RESAMPLE bounced three
2-bar loops off its own strips (beatnik, monolog, the VERB return — each
exactly 4.615 s at 104), and the shipped preset plays the captures — a
granular bed drifting the wash under DISCHORD chords, a re-chop grainfield
slicing the drum loop (chance holes, stutter sends), live beatnik + sub
underneath, dark desk + TAPE over all of it. The loops ship in
`public/samples/niun-*.wav` through a new BAKED list in
scripts/factory-samples.mjs (pre-rendered files hashed into the manifest
beside the six synthesized ones — byte-identical to the captures the
preset references, so heal Just Works; verified from a wiped profile).
**Measured to the fingerprint over eight versions**: final centroid
1784 Hz (album 1.2–2.2 k), rolloff 4.2 kHz (2–6 k), crest 15.2 dB (≥12),
correlation ~0.6 (album 0.15–0.67), 6–16 k band 12 dB under the low mids
(the album's granular-track figure — Gogonal is 12). What the loop taught,
each found by a failed measurement: the MASTER LIMITER is a distortion
stage (hard-knee 20:1 above threshold generates HF after every EQ — mix
under it); PANNING A WIDE RETURN collapses its decorrelation (ENSEMBLE and
VERB stay centered); monolog's drive harmonics hid the top octave behind
the loudest fader; the 5–8 kHz pocket sits between the 8 kHz shelf and a
3 kHz mid cut — covered by neither. Ear verdict: **keep — better; the
aesthetic chase continues from another angle later.** Phase 5 closes: all
seven items landed, the loop synthesize → bounce → granulate → degrade →
resequence is native.
Phase 5's exit criterion made concrete: rebuild the NIUN workspace preset
with the full toolkit (feel pack grooves, ENSEMBLE width, resampled
material as the melodic/textural sources, desk-EQ dark tilt, TAPE glue)
and hold it against the study fingerprint: centroid 1.2–2.2 kHz, rolloff
2–6 kHz, 6–16 kHz band 15–25 dB under the low mids, crest ≥ 12 dB, corr
≤ 0.6 — and, above all, the owner's ears. Ships as a factory preset only
when it survives both. The 2026-12-02 attempt (dropped) recorded the
method: build live, export, `scripts/factory-preset.mjs`, render the
master through a ScriptProcessor tap and measure with the study's ffmpeg
battery before asking for a listen.

---

## Phase 6 — the capture pass (play INTO it)

The rack sequences, resamples and arranges itself, but it can barely hear
you: SEQUELS alone records (its `PatternRecorder`, REC + step-write cursor,
wall-clock quantize), while RUDIMENT's and DISCHORD's `receive()` are
stubs whose only job is to render the KB-arm button. This phase finishes
the one recorder to house standard, turns the stubs real — played input
becomes pattern data — then hands the desk itself to the modules. It
redeems the deferrals written down in
[docs/scalability-audit.md](docs/scalability-audit.md) (items 10/13:
"recognition, not recording — its own project"; item 6's mixer-targets
note). Exit criterion: a groove built without mouse-programming a single
step — a bassline played into SEQUELS, drums fingered into RUDIMENT,
chords held into DISCHORD, a desk move ridden by MOTION — surviving the
feel pack, a reload, and the owner's ears.

### 22. [x] Step record finishes — SEQUELS' recorder gets frame-honest — done 2026-12-12
Play-tested and approved. SEQUELS already recorded (REC,
TR-style cursor while stopped, quantized capture while playing — predating
this phase); this item closed its gaps against house standard. Quantize is
frame-honest: `__position` now carries the step's **audible onset frame**
(unwrapped — a port message, not a ring slot) and the recorder rounds
against it mapped through `getOutputTimestamp`, never against port-message
arrival. Slide records: legato overlap sets the 0x80 flag while playing;
stopped, legato writes a 303-style slide run (the next overlapping note
takes the NEXT step, slid — the old "chord collapses to one step" went,
the grid is mono). Step-write gained TIE (Comma: repeat the previous note,
slid) and REST (Period: clear and advance) — physical codes, like the
digit row. Live record gained modes: DUB toggle next to LOOP (on =
overdub, the default; off = REPLACE — the playhead erases each step it
enters unless the recorder just wrote it, so quantized-ahead notes
survive), persisted as an optional state field like scale/contour (old
saves load unchanged). Capture follows ACTIVE_PATTERN through SONG
switches (the existing recorder reset on `selectPattern`). Feel stays
applied, never recorded: CHANCE/HUMAN untouched. The idiom is documented
in the `add-synth` skill + CLAUDE.md; items 23/24 clone it.

### 23. [x] RUDIMENT step record — drums from fingers — done 2026-12-19
Play-tested and approved. Item 22's multi-lane clone
(`recorder.ts`: DrumRecorder). Incoming
notes route through the lane note assignments (first owning lane; velocity
byte per hit; RUDIMENT's register gained beatnik's `keyboardOctaveShift:
-12`, so KB-armed fingers land on the kit). The grid is polyphonic, so the
slide/next-step legato went: hits struck while other pads are HELD land on
the SAME cursor column, the cursor advancing once the whole hand lifts.
Realtime quantize shares item 22's frame→grid mapping — rudiment's
`__position` now carries the audible onset frame — rounding to the nearest
GRID step, each lane modding by its OWN length (polymeter honored, stopped
cursor included: `cursor mod laneLen`). A note no lane owns doesn't vanish
silently: it holds the cursor and flashes the nearest lane's header
(`record-miss`). REC/DUB mirror sequels' toolbar (Enter arms, arrows move
the cursor; `recordMode` persisted as an optional state field, old saves
load unchanged); REPLACE sweeps per lane per grid tick with a per-lane
just-written guard. CHANCE/RATCHET/HUMAN stay untouched — feel is applied,
never recorded (recording over a hit keeps its feel; only erasure sheds
it). Stretch item deferred: fast double-hits inferring RATCHET. Live-verified
(stopped column writes, both quantize roundings, ahead-write surviving the
replace sweep, overdub keeping hits, KB end-to-end, legacy-state load).

### 24. [x] DISCHORD chord capture — recognition, not recording — done 2026-12-19
Play-tested and approved. Item 22's chord-recognizing
clone (`recorder.ts`: `ChordRecorder`). A capture group gathers ons
within 80 ms of the FIRST
on (`STRUM_TOLERANCE_MS`); each joiner re-recognizes the gathered notes
and rewrites the SAME step, so recognition converges as the chord
completes and a rake never smears across steps. Recognition
(`recognizeChord`, chords.ts — the inverse of buildChord): the bass note
picks the degree (exact on a scale tone, else chromatically nearest) and
its register the octave offset; the bass-relative, octave-folded
pitch-class set picks the quality — DIATONIC preferred when it equals the
current VOICES-deep stack (the step keeps following SCALE/KEY edits), a
lone note IS its degree (bass-line capture harmonizes in key), and a set
outside the vocabulary lands on the closest shape by pc symmetric
difference, flagged inexact — the step flashes
(`--dischord-miss-color`), never a refused take. Plan-time decisions:
played spread/order does NOT write STRUM (device-level feel, applied
never recorded — the group window absorbs the rake); hold = tie, YES —
playing, a chord still held when the playhead enters the next step ties
the written step and lands again on the entered one (the engine's
common-tone sustain, recorded as it plays back); stopped, a new group
struck over still-held keys ties the previous step and takes the next
(the slide run, chorded); no count-in (unchanged — capture quantizes
live). Quantize shares item 22's frame-honest mapping (dischord's
`__position` now carries the audible onset frame; a swung step reports
at its swung onset). Velocity is the mean of the grouped strikes; a
re-take keeps the step's CHANCE (feel is applied, never recorded — only
erasure sheds it). REC/DUB mirror sequels' toolbar (Enter arms, arrows
move the cursor, Comma ties the previous chord through the cursor step,
Period rests; `recordMode` persisted as an optional state field, old
saves load unchanged); REPLACE sweeps per step with the just-written
guard (the tie extension writes before the sweep and survives it). A
half-gathered strum may flash inexact; an exact settle on the same step
drops the flash. Live-verified (stopped write + window join converging
DIA→MAJ7, legato tie + next-step claim, lone-note harmonizing, cluster →
nearest degree + SUS4 + flash, both quantize roundings frame-honest,
hold across two boundaries recorded as tie/tie/untied, replace erase +
ahead-write surviving the sweep + overdub keeping, recordMode
round-tripping localStorage and a reload, legacy state loading as
overdub, KB end-to-end through the arm gate, Comma/Period/arrows).

### 25. [x] The desk under MOTION — mixer params as automation targets — done 2026-12-19
Item 6's deferral: fader/EQ/sends enter the ParamDirectory, so MOTION
rides a filter sweep or a send throw and MIDI-learn lands on strips for
free (Learnable). Strip addresses stay slot-scoped; the rest-value hold
already solves "automation never dirties"; writes land on the engine's
existing ramps (`setTargetAtTime`; the fader law maps throw→gain exactly
as a drag does); sends keep the DAG rule — a refused edge leaves the
directory write as inert as the ghosted knob. Registration follows
addChannel/removeChannel, not plugin mount (channels are born and die
with routing, aux strips included). Bus strips (CLICK/MASTER) come last
or stay out.
Built as one adapter per channel (`mixer/strip-automation.ts`, directory
id `mix:<channelId>`, entry "<LABEL> MIX"): LEVEL rides the fader law,
EQ FREQ the shared log sweep, PAN/EQ/SEND the linear maps — every write
lands on the engine's ramps; SEND addresses are dynamic
(MIX_SEND_BASE + the loop's slot number, stable across reloads) and
follow the bus list; the board grew a per-strip L (learn) button, learn
wrappers on fader/pan/EQ/sends, and follows directory sweeps via a
"strip-values-changed" engine event. CLICK/MASTER stayed out.
Live-verified (strip entries + SEND params tracking bus mounts,
self-send excluded; MOTION riding LEVEL/EQ FREQ/SEND with the panel
following; snapshot reading rest mid-sweep, park keeping it, a
parked-edit becoming the new rest; refused DAG edge inert — no level,
no tap; CC learn → PAN end-to-end through the bus, persisting as a user
edit; eject mid-sweep releasing the address without errors; beatnik's
KICK aux strip registering, taking LEVEL through the fader law, and
withdrawing on unroute). Passes the ear test.

## Phase 7 — the outside world (MIDI I/O)

The rack plays, records, mixes and arranges itself — alone. Hardware is
half-heard already: `src/midi/` ships a full Web MIDI layer (DeviceManager
with hot-plug, input/output ports, the codec, the bus), every input
auto-connects to the main bus at startup, so a hardware keyboard plays
armed devices and lands on MIDI-learn today. But `decode()` drops every
byte ≥ 0xF0 — clock, start, stop and song position die at the port —
`MidiOutputPort` has no callers, and the whole system asks for MIDI
permission unprompted at page load (the exact dialog AUDIO IN's
gesture-driven ENABLE was built to avoid). This phase keeps the
transport's oldest promise (transport-controller.ts: "an external
MIDI-clock-in adapter later maps 0xFA/FB/FC + 0xF8 tempo estimation onto
the same start()/stop()/setBpm() calls — children cannot tell the
difference, by design"), then points the arrow the other way. Exit
criterion: a jam with real gear — a groovebox clocks the rack through a
tempo drift without a synced sequencer hiccuping, a hardware synth played
into the capture pass records frame-honest, the rack clocks and sequences
an external drum machine, and stop never leaves a note hanging — all
surviving a reload and the owner's ears.

### 26. [x] MIDI clock in — the master learns to follow — done 2026-12-19
Approved by the owner. The
system-realtime lane: Web MIDI delivers each realtime message as its own
one-byte `onmidimessage`, so `MidiInputPort` peels bytes ≥ 0xF8 BEFORE
the channel codec (which drops ≥ 0xF0) and forwards them on a dedicated
path — `connectRealtime(listener)`, raw byte + hardware timestamp, never
`MidiEvent`s through the bus (a 24 ppqn tick stream must not fan out
through slot listeners, the ParamDirectory dispatch rule).
`ClockFollower` (`src/midi/transport/clock-follower.ts`) keeps the
transport's oldest promise: 0xFA/0xFB/0xFC map onto the existing
`start()`/`stop()`, 0xF8 tempo (WINDOW-ELAPSED over up to four beats of
tick stamps — newest minus oldest, so interior jitter telescopes away
exactly; ≥8 intervals before the first estimate; a median was built
first and failed the ±3 ms jitter test with 34 tempo events — medians
don't telescope) into `setBpm` — children cannot tell the difference.
Decisions as built: DEADBAND, not fractional tempo — the estimate
applies only when it leaves the current BPM by ≥0.75 (a true fractional
tempo parks on its nearest integer), so jitter never thrashes children
with re-anchors
(tempo follows, phase is ours: children stay anchored on the
AudioContext clock); 0xFB (continue) = start on our own downbeat, song
position deferred; clock loss is graceful — ticks stopping without 0xFC
leave the master running at the last estimate. Transport strip gained
the SOURCE LCD stepper (INT | each connected input, hot-plug-fed); while
following, BPM −/+/TAP ghost ("following external clock" — conditional
relevance, the sequels-SYNC idiom) with the LCD reading the followed
tempo live; PLAY/STOP stays live (local abort — it already mirrors
remote starts through `transport-state`). Source persists by port NAME
under the session's `ui` field — machine environment, not composition:
never in a preset, never dirties. A vanished port shows its name ghosted
("device not connected"), follower inert, re-attaching on hot-plug;
stepping away drops it. Live-verified (synthetic realtime streams
through the real port handler: steady 120 = zero tempo events, 120→140
drift = a clean 121…140 ramp, ±3 ms jitter at 140 = zero events,
start/continue/stop, beat position continuous to 0.012 beats across the
whole ramp, notes/CC from the same port unaffected while ticks never
reach the bus, UI ghosting both ways + vanished-port ghost + step-away
drop, reload restoring the name ghosted, preset snapshot carrying no
`ui`, INT restored).

### 27. [~] MIDI out — the rack drives gear
Built, awaiting the owner's jam with real gear. `MidiOutputPort` got its
callers — and the planned processor surfacing turned out already built:
the three sequencer drain loops re-dispatch every scheduled event onto
the main bus WITH its frame stamp intact, so MIDI out is a bus
subscriber (`MidiOutSender`, `midi/transport/midi-out.ts`), one
shell-owned instance, one subscription. A route per midi-source slot
(HW port stepper `OFF | <outputs>` + HW CH stepper in the slot header;
ghost idioms from item 26 — a vanished name shows ghosted and re-attaches
on hot-plug, HW CH ghosts while OFF, the first pick mirrors the OUT
channel): events on the slot's bus OUT channel forward with the channel
nibble rewritten — soft-thru falls out of the junction (a played
keyboard routed onto that channel echoes through), and a loop guard
skips events whose `source` is the route's own port. Timing is item
22's mapping inverted: the frame stamp (mod 2^24, signed-window
unwrapped) maps through `getOutputTimestamp` to a FUTURE
`MIDIOutput.send` stamp — hardware hears the instrument rings'
lookahead, frame 0 = live = now, `sendRaw` keeps the hot path
allocation-free. Hygiene: per-route sounding set; flush = `clear()`
(guarded — not every browser ships it), tracked offs, CC 123, the
releases stamped now+40 ms so in-flight future-stamped ons can never
outlive them where clear() is missing; fires on transport stop,
retarget, OFF, eject and pagehide; a vanished port just drops tracking.
Clock out (`ClockOutSender`) is item 26 mirrored: 0xFA on the anchor,
0xF8 at 24 ppqn with tick k's time ABSOLUTE from the anchor pair (never
an accumulator), 0xFC + clear on stop, phase-continuous across `setBpm`
(next index recomputed from the time already scheduled through);
broadcast to every output EXCEPT the active clock-IN source (the
feedback guard — notes still flow there); the ~300 ms horizon tops up
off MOTION's "automation" worklet tick clock, reused (hidden tabs clamp
timers, not ports — no new worklet file). The live battery caught one
design flaw: per-batch `getOutputTimestamp` reads wobble ±0.5 ms
(quantization), and that rode every tick as spacing jitter — the fix is
one held base pair (`ContextClockMap`, re-synced only past 2 ms of real
drift), after which spacing is exact to ±0.05 ms at 120 and 140 with
clean seams. Persistence: `hwPort`/`hwChannel` per slot entry,
`transport.clockOut` on the session — routing, not chrome: they travel
with presets and dirty like any setting (`ui.clockSource` stays the lone
machine-environment exception); CLK ghosts with zero outputs.
Live-verified (fake `MIDIOutput` under the real port class: frame→stamp
exact to 0.0 ms, nibble rewritten, live events stamped now, wrong
channel + own-source events not forwarded; stop/retarget/eject flush
order clear→offs→CC123 with sounding cleared; sequels end-to-end 4
ons/4 offs all future-stamped; tick spacing exact at both tempos,
FA…F8…FC framing, excluded port 0 ticks while its notes flow; reload
restores the route ghosted + CLK state, snapshot carries hwPort/clockOut
and no `ui`; vanished-name step-away drops to a real port or OFF).
Pattern-mute flush and SONG-driven mute hygiene ride the sequencers' own
emitted offs (verified balanced); mute-specific flushing was not needed.

### 28. [~] The patchbay — ports become visible
Built, awaiting the owner's jam with real gear (it rides the same
session as item 27). Access and routing stopped being invisible
defaults. **Permission is gesture-driven**, the AUDIO IN precedent:
`createMidi()` is now synchronous construction with no access request —
`DeviceManager.enable()` (off/ready/denied/unsupported) runs behind the
patchbay's ENABLE button, notifying per-port "connected" so first grant
and hot-plug converge on one path. The opt-in persists as
`ui.midiEnabled` (machine chrome, like `clockSource`); next launch
re-enables silently only while `permissions.query({name:"midi"})` still
says granted — a revoked grant never re-prompts without a gesture, a
browser without the query trusts the flag. No support degrades to the
empty-list warning and a ghosted button. **The patchbay is a popover**
from a MIDI button after CLK (the device-picker pattern, re-clamped for
its own width): off → one ENABLE name-button; denied → DENIED LCD +
RETRY; ready → IN/OUT rows with activity LEDs (dot-flash on traffic,
`lastActivity` stamped in the port classes, rAF loop only while open —
the meter discipline) and patch toggles, hot-plug rendered live.
**Toggles are asymmetric by design**: an input's toggle is its bus
connection only (the shell now owns the tap Disposables and reconciles
them in one place) — the realtime lane stays, so a disabled groovebox
can still clock the rack and the SOURCE stepper stays unfiltered; an
output's toggle makes the port absent for sending — both senders filter
it, routes keep their name but ghost like an unplugged port (releasing
in-flight notes through the still-working port on the way out), it
leaves the HW stepper cycle and CLK's reach. All-on stays the
hardware-faithful default. **The item-23 question is settled**: capture
records what is PLAYED, never what is sequenced — one shared
`isLiveEvent` predicate (scheduled events carry a frame stamp by
construction since item 22; live sources stamp 0) in all three
recorders' receive gates, decided once at the bus level, no per-device
option. Disabled-port sets persist on the session's `midi` block —
routing, travels with presets, re-applied on every preset open.
Live-verified with stubbed access + fake ports: no access call at
load; ENABLE → ready, taps, names; DENIED + RETRY recovery;
silent-re-enable branches (granted enables, prompt stays off); input
toggle mutes the bus while 0xF8 still flows; output toggle ghosts
routes, empties clock targets and flushes through the old port; LEDs
flash and the rAF loop provably stops on close; capture takes frame-0
and refuses frame-stamped on the armed channel; sets round-trip reload
and the snapshot carries `midi` with no `ui`.

## Phase 8 — audio routing (the console becomes gear)

### 29. [x] The mixer becomes a device — routing grows a fabric — done 2026-12-22
The owner's read, arrived at from the desk work: the board sits weird in
its dock because the mixer is two different things welded together, and
only one of them is truly "close to the web audio output".
**Split them.** The OUTPUT stage stays permanent chrome — master fader,
limiter (ceiling + GR LED), blackout, the destination node, the CLICK
bus, the master capture tap: eject-proof, always reachable, the one
piece that may never scroll away. Everything else — per-device strips,
EQ, pan, mute/solo, the send section — becomes a MIXER device
(`kind: "mixer"`), gear on the desk that spans what it spans, placed
where the user mixes. The dock, the board, board-focus ⤢ and the
resize handle retire with it (U5/U6's board questions dissolve rather
than get answered).

The invariants the design must keep:
- **Mount-and-it-sounds.** Routing stays implicit by default: one mixer
  ships mounted, new devices auto-route to it, and ejecting the last
  mixer falls devices through to OUTPUT — never silence, never an
  unrouted device. The spike decides refuse-vs-fallthrough.
- **Mixers route into mixers** (the payoff: a drums submix feeding the
  main console). Mixer→mixer edges join the send graph under the same
  DAG rule — `canSend`'s DFS generalizes, refused edges ghost with the
  same "would close a feedback loop" title, persisted cyclic routes
  zero on restore.
- **Strip addresses unify, strip settings stay with the feeder.** Each
  mixer core registers its strips' `mix:` ParamDirectory adapters as the
  engine does today (rest-value holds, MIDI-learn scoping, "never
  dirties on sweep" unchanged), but the persisted settings keep living
  on the feeder's slot entry next to the new `feeds` edge — a device
  carries its fader wherever it routes, and ejecting a mixer swallows
  nobody's mix. Legacy sessions migrate by synthesizing one CONSOLE
  mixer. (Spike's amendment — see docs/mixer-routing-spike.md.)
- **The capture bus keeps its discipline**: each mixer advertises its
  strips' post-pan taps (publish in channel add, unpublish BEFORE
  removal's disconnects); OUTPUT advertises the master tap.
- **Aux outs follow their feeder**: a beatnik voice strip lives on
  whatever mixer beatnik feeds.
- **Assignment needs an affordance, not a patchbay**: which mixer a
  device feeds is decided per strip (drag a nameplate between mixers,
  or an input picker on the mixer) — a design round of its own, judged
  by eye like the desk was. Sequencers still take no strip anywhere;
  their metronomes stay on OUTPUT's click bus.

Staged per the spike (`docs/mixer-routing-spike.md`, 2026-12-22): the
invisible engine split first (MixerCore + shell OUTPUT, one implicit
core, zero UI change), then the device (CONSOLE default, `feeds` +
fall-through, OUT stepper, unified DAG), then the desk pass, then
submix polish. UI-ROADMAP U6's workspace mocks should assume this
end-state.

Landed in four stages (60ef288 split, d2f1f46 device, 6ef8651 desk
pass, then submix polish): the drums-bus workflow runs end to end —
BEATNIK with separate outs into a second CONSOLE into the main one,
mixed on both layers, cross-console sends/solo/automation/learn/
capture, presets and EXPORT/IMPORT round-tripping multi-console racks,
legacy sessions and factory presets migrating. Stage 4 hardened three
laws the workflow surfaced (spike's stage-4 amendments): a mixer's
default only looks LEFT, defaults re-resolve canonically (live ==
reload, always), and strip order on a console = the feeders' desk
order.

### 30. [x] Inserts — effects in series, per strip — done 2026-12-28
The owner's question, from the effect loops: reverb before drive and
reverb after drive are different sounds, the order should be the
user's to set, and it should differ per track — VERB after DRIVE on A,
before it on B. **Sends cannot carry that.** A loop is parallel by
construction: every strip taps post-pan into ONE shared instance that
returns 100% wet on its own strip, so two sends on a strip have no
order at all. Order only exists between effects (a send on a return
strip), it is global, and A's drive→verb next to B's verb→drive
through the same two instances is exactly the cycle the DAG rule
refuses — a shared effect's output is one summed signal, and nothing
downstream can tell A's part from B's. Per-track order needs per-track
INSTANCES: the insert, deferred since item 14 ("mixer insert hosting
stayed out of scope").

**The shape.** An effect takes its signal from one of two places,
picked on its slot header by an IN stepper: `SEND` (today's loop, and
the default — effects are born exactly as they are now) or a feeder,
by name. Inserted, the effect gives up its bus and its return strip
and sits in series on that feeder's signal. Several effects inserted
on one feeder chain in desk order — the user's order is law, drag the
gear to reorder. Per-track independence is duplication: VERB on A,
VERB 2 on B, each where its track wants it.

The invariants the design must keep:
- **An insert lives on its target's FEED EDGE**, shell-owned:
  `feeder out → [inserts, desk order] → wherever the feeder lands`
  (its strip's input, or the OutputStage on a fall-through). Keyed by
  the feeder's channel id, so inserts travel with the feeder across
  retargets and fall-through spells exactly like its strip settings,
  and every kind of feeder is a target for free: an instrument, a
  beatnik `slot:voice` aux out, another effect's return (drive on the
  reverb's return without spending an effect→effect send edge), a
  submix console (bus processing), and the head console itself — its
  feed edge runs to OUT, which makes "TAPE on the whole mix" the same
  gesture. The insert point is therefore pre-EQ, pre-fader. MASTER
  and CLICK stay out, as everywhere.
- **Inserts add no edges to the DAG.** An insert sits ON an existing
  feed edge and has no sends of its own, so `canRoute` is untouched.
  Flipping an effect to INSERT removes its bus — every send edge that
  pointed at it frees, its SEND knob leaves every strip, its return
  strip closes — through the paths an eject already walks.
- **Born SEND, zero migration.** The new slot-entry field (`insert`,
  a feeder channel id; absent = SEND) is routing, not chrome: it
  travels with presets and dirties like `feeds`. Order is never
  stored — it is the desk order, re-ranked on the same passes that
  rank strips (mount, eject, desk drag, restore's settling pass). A
  target that vanishes (feeder ejected, aux voice unrouted) drops the
  effect back to SEND; restore resolves inserts only once every
  feeder exists.
- **Never silence, never a click.** Splicing, reordering and removing
  re-patch a live serial path: the edge ducks on a ramp, re-wires,
  returns (`setTargetAtTime`, the eject discipline). The IN stepper
  settles before it re-patches (MOTION's 400 ms retarget idiom), so
  stepping across feeders never drags the effect through each one
  and a pass-through never prunes the loop's send levels. The return
  strip's settings wait in `stripCache` for the flip back to SEND.
- **Each effect owns what "inserted" means.** All six are 100% wet by
  design — blend lives on the SEND knobs — so in series each needs
  its own dry path: the `AudioEffect` contract grows an inserted flag
  and each device a learnable MIX (appended param; ghosted in SEND
  mode, where the device stays full wet whatever MIX holds — the gate
  sits where MIDI-learn and automation converge too). Colour boxes
  (DRIVE, TAPE) default full wet, space effects (ECHO, VERB, CHORUS)
  to a blend chosen by ear. STUTTER is the case a shell-side wet/dry
  wrapper could not solve: wet-only, it is silent between bursts, so
  inserted it must pass the dry signal and REPLACE it during a burst.
  Dry stays stereo where the wet sums mono (VERB).
- **Addresses live and die with routing** (item 25's law, unchanged):
  the effect's own params stay in the ParamDirectory; its `mix:`
  strip address and its SEND control id withdraw with the loop, and
  any MOTION hold on them releases as on eject. The target's capture
  tap is post-pan, so RESAMPLE hears the chain.
- **The strip shows its chain.** A strip carrying inserts names them,
  in order, in their accents; a name locates its device (the
  nameplate idiom). The inserted effect's OUT stepper ghosts ("inserted
  on BASS"). No caption explains any of it.

What the user must know going in, because it is desk behaviour and not
a bug: instances cost CPU (a VERB per track is a worklet FDN per
track); the fader no longer sets how hard an inserted DRIVE is hit;
mute and fader cut an inserted reverb's tail (solo-safe is a return's
privilege); and sends stay post-insert — "DRIVE inserted, then a send
to the shared VERB" is per-track drive→verb with ONE reverb, the cheap
answer to most order questions.

Forks for the plan:
- **Host on the feed edge (recommended) or in MixerCore's `inserts`
  array** next to the EQ. In-core allows a post-EQ insert point but
  dies on fall-through, rebuilds on every retarget and cannot reach
  the head console.
- **MIX in the device (recommended) or one shell-owned wet/dry
  wrapper.** The wrapper touches no device but cannot do STUTTER and
  puts a knob outside the panel, outside Learnable.
- **Reordering by desk drag only, or also by dragging the names on
  the strip** — an eye round, with the IN stepper's place in the
  header.

Staged: the invisible engine first (feed-edge hosting, the `insert`
field, re-rank and restore, click-free re-patch — DRIVE and TAPE full
wet, driven from the console, measured); then the devices (the
inserted flag and MIX across the six, STUTTER's pass-through — a DSP
batch, ear QA before commit); then the affordance (IN stepper, ghosted
OUT, the strip's chain — eye QA); then polish (bus and head-console
inserts, aux targets, EXPORT/IMPORT round-trips, a factory preset that
plays the A/B order case). CLAUDE.md's routing paragraph gains the
insert law when it lands.

Landed in the four stages above, the forks settled as recommended:
the chain is hosted on the feed edge (`mixer/feed-edges.ts`,
shell-owned, one `reconcileInserts()` pass), MIX lives in each device
(`core/insert-mix.ts` — equal-power for ECHO/VERB/CHORUS, linear for
DRIVE/TAPE; STUTTER blends in-processor), and reordering was the desk
drag alone (rebuilt since — see below). Measured live: an empty edge is unity and MIX 0 nulls
exactly against the dry on all six; splice, removal and re-rank are
click-free (the re-patch holds 30 ms after re-wiring — effects with
their own latency stepped without it); every feeder kind is a target —
instrument, aux voice, another effect's return, a submix console, the
head console — and the chain follows its feeder across retargets,
fall-through and console ejects; reload,
preset save/open and EXPORT/IMPORT round-trip `insert` (existing
presets load unchanged, a hand-damaged file falls back to SEND, never
silence). BOTH WAYS is the factory preset that plays the A/B case: one
phrase, two identical monologs, DRIVE → VERB left, VERB → DRIVE right.
The law is in CLAUDE.md's mixer section.

**The affordance was rebuilt on the owner's first try** (same day):
the IN stepper — an effect flipping between SEND and a feeder, `THRU`
on its OUT, chain order read off the desk — was a backwards gesture
and too much to hold in the head, and the 7px strip list rendered
poorly. The model now is the hardware one: **a strip owns its
inserts**. Each strip's INSERTS section has a slot per effect and a
"+" (the picker, effects only) that mounts a new instance born
inserted there; slots drag to reorder, × removes, and each slot
carries its effect's MIX knob; the panels rack under their device as
one unit on the desk and leave with it. A second eye round put the
section in the SEND zone's own grammar (knob over name, no chips) and
dropped the rail the panels hung from. Effects
mounted any other way are SEND loops, and nothing flips. An insert on
an unrouted drum voice waits (ghosted) instead of becoming a send.
The engine underneath — feed edges, `reconcileInserts`, MIX — is
unchanged.

**The console grew a local master** (the owner's call: a console
should have its own master, distinct from its strip on a parent). Every
console closes with a MASTER strip. A first cut — inserts and a bare
meter — read as a stranger next to the channels, so it was rebuilt as
the same strip, row for row: INSERTS, EQ, fader with its meter and mute
live; pan, solo, sends and the L button ghosted in place. Behind it:
`core.output → [master inserts, the `slot:master` feed edge] →
MasterStage (EQ → fader/mute → meter) → the console's own feed edge`. A
submix therefore has two separate insert chains and two levels in
series (group fader, then its channel on the parent); the head
console's master is the home for anything on the whole mix. Master
settings are saved with the console. The SENDS zone also took the same
"+" (mounts a shared send loop), and `device-picker` moved to the top
layer.

Left open, for a later round:
- **The MASTER strip is not a MIDI-learn / automation target** — its
  L ghosts; channel strips register `mix:<id>` addresses, the master
  has none yet.
- **The MASTER meter is one peak bar**, like every strip meter.
- **Dropping an effect from the rail onto a strip's slot** — only the
  "+" picker mounts an insert today.
- **× ejects at once** (the slot header's EJECT is hold-to-eject).
- **TAPE at mid MIX combs** (its wet runs ≥2 ms late against the dry)
  — fine at both ends of the throw; a latency-matched dry is the fix
  if the ear wants the middle.

---

## Phase 9 — long notes (the sequencers learn to hold)

### 31. [x] ROLLMOPS — the piano-roll sequencer — done 2026-12-30
The owner's read, from playing pads off DISCHORD: long notes are
possible there only by painting the same chord step after step with
TIE on, an empty step is always a rest, and nothing can hold under a
moving line. **A step table cannot carry that.** In every sequencer so
far a note's length is the grid's (GATE ≤ one step, TIE joins
neighbours), so two notes of different lengths in one pattern have
nowhere to live.

**The shape.** A fourth sequencer whose pattern is a LIST OF NOTES —
start, length, pitch, velocity, chance, each its own — on a pitch ×
time grid. Time is ticks (24 per beat), fixed; GRID is only what
drawing and capture quantize against, so changing it never moves a
note. Patterns are 1–8 bars, 256 notes, 40 per device in the house
bank grammar, SONG-addressable like the others.

**What DISCHORD's bundle becomes.** Transport, SYNC, REC/DUB, CLICK,
SWING, HUMAN, STRUM, KEY, SCALE, ORDER and the pattern bank carry over
as they are. Degree / quality / VOICES / ROOT｜SMOOTH turn into the
**CHORD brush**: it stamps a chord in key at the pressed pitch and
dragged length, voiced against the chord before it, and from then on
the notes are ordinary notes. CHANCE moves from the step to the note,
velocity to a lane under the grid. GATE and TIE are gone — length is
the note. DISCHORD stays: its patterns follow KEY, stamped notes do
not.

**The engine rule it adds.** A note-off bars in the future cannot be
written into the ring at note-on time (a future-stamped head blocks
the FIFO), so the worklet keeps a sorted queue of pending events and
releases each into the ring as it falls due. Abutting notes retrigger
(the off lands a frame before the next on), overlapping notes are
legato; stop, pause, mute and dispose leave nothing sounding.

**Capture** is the short road to pads: play the chord, hold it — the
hold IS the length (grid-quantized); stopped, REC step-writes at a
cursor with Comma to lengthen.

**Shipped** — engine, panel, capture, SONG addressing and three factory
patterns (HARBOR, BRINE, EEL), verified against the live app and passed
by the owner's eye and ear on 2026-12-30. Left open:
- **A pad as long as its pattern is re-struck at every loop** (abutting
  = retrigger). A tie across the loop point would need a rule that
  tells it from a repeated note.
- **Notes stop at the pattern's end** — no overhang past the loop.
- **Moves are heard on release**, not while dragging.
- **Auditions read as live playing** to any other REC-armed device on
  the same channel.
- **Forward only** — no REV / ping-pong / RND.

## Phase 10 — the effects learn to cut

### 32. [x] LEATHERFACE — STUTTER learns more cuts, and a pattern — done 2026-12-31
The owner's read: chance mode is right, and it wants company — a stepper
in the spirit of Glitch, more effects, and odds per effect. Renamed at
the end, because it chainsaws the input.

**The shape.** One engine, two deciders. Eight BLADES in two classes:
CUT blades move the one read head (REPEAT — the old stutter — REVERSE,
STOP with BRAKE, STRETCH, SHUFFLE in a set order), so a step holds one; GRIND blades are
per-sample (SAW, CRUSH, GATE) and layer over whatever feeds them. At
every step boundary a resolver says which blades hold: STEP mode reads a
drawn pattern (rows × steps, blocks with ties, DEPTH per block, 1–64
steps at DIV, eight patterns, SONG-addressable); CHANCE mode rolls each
blade's own odds — with PEAK up, only on the step after a loud one, heard
on the device's input or on any strip (SOURCE; item 33 moves that pair
into a module of its own).

**What must not move.** A saved STUTTER state sounds the same: its
`repeat` section translates on read, every new blade defaults to odds 0,
and "CHANCE mode with the new blades at 0" stays bit-identical to the
old processor for a given seed — checked in every batch.

**Batches** (each ear-QA'd, uncommitted until passed): 1 the engine
opens, no new sound · 2 STEP mode + REVERSE · 3 grid fluency (U8) ·
4 STOP (SLICE was built, then cut on the owner's call: it read as random;
PEAK and SOURCE were added in its place) · 5 CRUSH + GATE · 6 SHUFFLE (a set order, SWAP or BACK: the planned random
pick was cut on the owner's call before it was built) + STRETCH + SAW ·
7 patterns + SONG (PAT ×8; a mute rests the pattern and the rolls, TRIG
stays live; five STEP fills among the device presets) · 8 the rename
(`RENAMED_PLUGINS`) · 9 sync and play (a panel SYNC, on by default: the
device rests when the master stops; unsynced it has its own play and BPM).
All nine are built and passed by the owner's ear and eye (2026-12-31).

**Not taken from Glitch**: its delay and distortion (ECHO and DRIVE
exist), per-effect filter/pan/volume, scenes on MIDI notes, a colour per
effect.

The approved plan (design, panel mocks, state and old-save story, the
eight open decisions at their recommendations) was written 2026-12-30;
its text for `CLAUDE.md` is applied batch by batch as the device lands.

### 33. [ ] PEAK — a controller that listens
The owner's call (2026-12-30): the PEAK control STUTTER grew during item 32
moves to a device of its own, a module beside MOTION. MOTION moves things
by the clock; PEAK moves them when something gets loud. What you hear: the
kick decides when the pad gets cut, on the grid.

**What leaves STUTTER**: SOURCE (its own input or any capture-bus tap), the
threshold and the light, with `PeakListener`, already written to know
nothing of STUTTER. **What stays**: the question "was the last step loud?" —
only a target knows its own steps.

**How a hit travels.** As shared memory the target's worklet reads, deciding
on its own next step: never an audio edge (nothing to loop, any source is
legal, MASTER included), never a main-thread TRIG (late, and off the grid).
Moving a knob by loudness, through `ParamDirectory.automate`, is an optional
second road.

**What must not move.** A STUTTER saved with PEAK up sounds the same: on
load it gets its PEAK module, already pointed at it. `ST_PEAK` keeps its
number, and its bindings follow the knob.

**Steps**: 1 the module, driving nothing · 2 STUTTER reads it, both ways side
by side · 3 load translation, then the controls leave STUTTER's panel ·
4 optional: the knob road.

**Open, for the owner**: one target or several; a low-end-only switch, so a
loud snare never passes for a kick; whether a muted kick should count (the
tap sits after the strip's fader and mute); when — proposed after item 32.
Panel mocks, state by state, come with the plan proper.

## Phase 11 — the set (presets become a performance)

The owner's call (2026-12-31): changing presets on the fly is a big part
of the workflow, at both levels — a device's own presets while a pattern
runs, and whole workspaces one after the other as a live set. Today both
levels fight it: a device forgets what was changed on a preset the moment
it is left, and an app preset switch stops the transport, blacks the
board out and asks twice. Four items: 34 and 35 stand alone, 37 needs 36
and is better with 35.

### 34. [ ] Device presets keep their edits
The report: BEATNIK on AMEN, the kick put back on its synth (breakcore
style), step to another kit, step back — the sample kick has returned.
The cause is in the slot header, not in BEATNIK (`device-slot.ts`,
`stepPreset` / `applyPreset`): only the USER entry is snapshotted on the
way out; every other entry reloads its factory state. Every device with
presets behaves the same.

**The shape.** Each entry of the stepper keeps a working copy, per slot:
leaving an entry snapshots it, coming back restores the snapshot and not
the factory state. What you get: the kit you left is the kit you find.
BEATNIK's pool rule is untouched (a state that omits `samples.pool`
leaves the loaded files alone).

**Open, for the owner**: a mark on an edited entry (`AMEN*`, the app
bar's idiom); the gesture back to the factory state (double-click the
LCD, the knob grammar's "default"); how long the copies live — the page,
the session (a reload keeps them), or inside an app preset (they travel);
whether USER stays once every entry keeps its edits; the stepper's
position is not stored today, so a reload reads USER whatever is loaded.

### 35. [ ] Steppers and selects under the hand — discrete controls join MIDI-learn
Left behind when learn was wired: only continuous knobs are learnable
(`reg(...)`), and the MIDI adapter binds Control Change only. LCD
steppers (number ranges: STEPS, DIV, BPM, PAT…) and selects (a device's
preset stepper, mode buttons, the app preset bar) have no address — and
item 37 needs NEXT on a pad or a footswitch.

**The shape.** A discrete control is learnable two ways: absolute (the
controller's value spread over the range) and stepped (a button, pad or
note: +1 / −1, wrapping or clamped as the stepper does). Writes go where
all input paths converge, so ghosting holds (BPM under SYNC stays inert).

**Preset changes are learn targets** (the owner's question, 2026-12-31:
yes). The ground is already there: bindings are keyed by a scope string
(a slot id, or `mix:<channel>` for strips, dispatched by the shell), they
are stored in the session's `ui.midiBindings` — chrome, so they never
travel with a preset — and a preset switch unmounts silently, which
prunes nothing. So the app preset bar takes a third scope of its own
(NEXT, PREV, and the absolute pick) and its bindings outlive every
switch they trigger; a device's preset stepper is one more address in
its slot's scope. A button that sends a CC steps on its rising edge.

**Open, for the owner**: which messages beyond CC — note-on pads, and
Program Change for presets (PC n = preset n, the hardware convention);
whether discrete addresses also join the ParamDirectory (MOTION stepping
a PAT) or stay hand-only; which steppers per device (the plan lists
them); relative encoders.

### 36. [ ] The switch that keeps time — app presets change under a running transport
Today `switchToPreset` is a deliberate break: transport stopped, board
blacked out, the whole rack torn down and remounted. What you hear
instead: preset 2 comes in on the bar, and the clock never stopped.

**What it takes.**
- The transport keeps running and the switch lands on a boundary (the
  next bar by default) — the incoming sequencers start on that frame at
  step 1, the `selectPatternAt` contract at rack scale.
- The incoming rack is ready BEFORE the boundary. Two roads for the plan:
  prepare it silently beside the live one and swap, or morph the live
  rack (a device that matches by slot and plugin takes the new state,
  the rest mount and eject). Slot ids repeat across presets by design,
  so two racks alive at once collide on slot-scoped keys, directory
  addresses and channel keys — the first road needs a namespace, the
  second needs every `loadState` to be click-free under a running clock.
- Tails: the outgoing effects ring out over the new preset, or are cut.
- MIDI out keeps its flush rule for the outgoing routes (clear → offs →
  CC 123); clock out never hiccups.
- Tempo: the incoming BPM lands on the boundary through the existing
  phase-continuous re-anchor — or does not move at all (item 37's HOLD).
- The deliberate break stays one gesture away: a cut is a musical choice.

**Open, for the owner**: the quantum (1 bar, 4 bars, the outgoing
pattern's end); tails ring or cut, per set or per switch; how much CPU
the overlap may cost (two racks for a bar).

### 37. [ ] SET mode — presets played in order, a live set from one import
The surface over item 36. What you get: import a file, press play, and
walk the set with one press per preset.

- **The list is the set**, in order; an import is a set — the file's
  order is the running order.
- **One press moves on.** In SET mode the UNSAVED second press is gone:
  NEXT goes, landing as item 36 lands it.
- **TEMPO HOLD** (sticky tempo): while on, the master keeps its tempo
  and a preset's own BPM is ignored.
- **The transition is a choice**: on the bar (default) or CUT (the
  break, when it is wanted).
- **NEXT / PREV are learnable** (item 35).
- **The hand advances, never the clock** (the owner's call, 2026-12-31):
  no advancing by itself after N bars.

**Open, for the owner**: what becomes of edits made on stage when the
set moves on — kept for the night as per-preset working copies (item
34's idea one level up) or dropped; whether the LCD shows what comes
next; import as a set replaces the list or merges as today; reordering
in the app; one set (the list itself) or several named ones.
