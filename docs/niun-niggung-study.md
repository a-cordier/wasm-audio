# Niun Niggung study — the sound we're chasing (2026-11)

Reference study for ROADMAP **Phase 5 — the Niun Niggung pass**. Mouse on
Mars' *Niun Niggung* (1999) is the target aesthetic: woozy, granular, lo-fi,
organic, unstable — the opposite pole of the rack's clean analog-modeled
precision. This ledger records what was measured on the record, what the rack
already covers, what's missing, and a design sketch per roadmap item. Sketches
are **starting points, not specs** — the real spec is each item's just-in-time
plan, per the ROADMAP process.

## Method

Measured from the CD-rip WAVs (13 tracks, 44.1 kHz/16-bit stereo) with ffmpeg
only, so it's reproducible anywhere:

- Loudness/dynamics: `astats` (peak/RMS) + `ebur128` (integrated LUFS, LRA),
  full tracks.
- Spectrum: `aspectralstats` (centroid/flatness/rolloff averaged over a
  mid-track 60 s segment) and band RMS via `highpass`+`lowpass`+`astats` in
  six bands (20–60, 60–150, 150–500, 500–2k, 2k–6k, 6k–16k Hz).
- Stereo: `aphasemeter` phase correlation averaged over the same segment.

## The fingerprint

### Loudness & dynamics (full tracks)

| # | Track | Integrated | LRA | Peak | RMS |
|---|---|---|---|---|---|
| 01 | Download Sofist | −13.5 LUFS | 14.0 LU | −0.09 dB | −16.9 dB |
| 02 | Yippie | −12.1 | 8.4 | −1.27 | −14.0 |
| 03 | Mykologics | −12.4 | 6.4 | −0.08 | −13.9 |
| 04 | Gogonal | −11.7 | 6.6 | −0.08 | −13.2 |
| 05 | Diskdusk | −10.1 | 8.7 | −0.08 | −12.7 |
| 06 | Pinwheel Herman | −11.7 | 6.9 | −0.33 | −13.5 |
| 07 | Dispothek | −12.6 | 5.5 | −0.51 | −14.0 |
| 08 | Albion Rose | −9.9 | 8.1 | −0.02 | −12.4 |
| 09 | Tensual | −10.7 | 16.0 | −0.20 | −12.1 |
| 10 | Distroia | −11.4 | 8.5 | −0.00 | −13.8 |
| 11 | Booosc | −12.6 | 9.8 | −0.08 | −14.5 |
| 12 | Mompou | −13.2 | 14.2 | −0.08 | −13.8 |
| 13 | Wald F.X. | −11.3 | 6.1 | −0.06 | −12.6 |

Crest factors 12–17 dB, LRA up to 16 LU: unsquashed, breathing arrangements.
**Our open dynamics are already right** — no glue/pump compressor needed.

### Spectrum & stereo (60 s mid-track segments)

| Track | Centroid | Flatness | Rolloff | Corr | Band RMS (sub/bass/lowmid/mid/himid/high, dB) |
|---|---|---|---|---|---|
| 01 Download Sofist | 1254 Hz | 0.057 | 2111 Hz | 0.26 | −33 / −26 / −18 / −21 / −30 / −40 |
| 02 Yippie | 1433 Hz | 0.078 | 2781 Hz | 0.56 | −21 / −19 / −19 / −21 / −32 / −40 |
| 04 Gogonal | 3184 Hz | 0.228 | 6433 Hz | 0.67 | −20 / −19 / −21 / −25 / −28 / −33 |
| 08 Albion Rose | 1289 Hz | 0.059 | 2216 Hz | 0.57 | −23 / −24 / −15 / −15 / −28 / −39 |
| 10 Distroia | 4554 Hz | 0.298 | 10004 Hz | 0.58 | −19 / −16 / −21 / −22 / −26 / −27 |
| 12 Mompou | 2164 Hz | 0.153 | 4308 Hz | 0.15 | −16 / −19 / −22 / −23 / −34 / −42 |

What the numbers say:

- **Dark, warm, lo-fi tilt.** Energy lives in 60 Hz–2 kHz; the 6–16 kHz band
  sits 15–25 dB under the low mids on most tracks, rolloff mostly 2–6 kHz.
  Tape/sampler-grade HF loss as an aesthetic, not an accident.
- **Two spectral modes.** Melodic tracks are tonal (flatness 0.06–0.15);
  Gogonal and Distroia run broadband granular noise as first-class musical
  material (flatness 0.23–0.30, centroid 3–4.5 kHz).
- **Deep melodic sub.** Mompou's 20–60 Hz band is its *loudest* band.
- **Wide, decorrelated stereo.** Correlation 0.15–0.67; Mompou (0.15) is
  near-independent channels — heavy doubling/detune, not pan-potted mono.

### Heard character (what measurements can't carry)

- **Pitch instability everywhere** — wow/flutter, tape warble, slow analog
  drift on melodic lines.
- **Granular/microsound** — grain clouds, stutters, clicks, reversed micro
  edits, resampled acoustic sources. Sampler music at heart.
- **Lo-fi artifacts as timbre** — bitcrush fizz, sample-rate aliasing, hiss,
  saturation glue on nearly every element.
- **Stumbling rhythm** — irregular swing, humanized micro-timing, ratchets,
  polyrhythm, events that feel probabilistic.
- **Rubbery squelch bass/blips** — FM-ish, formant-y, transient-rich.

## Gap analysis (2026-11 rack)

Covered already: sub bass (monolog sub/glide/accent), FM blips (poly-ticks
true PM, index 0–8, oversampled), filtered-noise percussion (drumlin), many
saturation stages (tanh/fold/ladder models, DRIVE), open dynamics,
tempo-locked modulation (ClockObserver), polymeter (RUDIMENT).

| Fingerprint | Gap |
|---|---|
| Lo-fi tilt, tape warmth | No degrade device at all: no bitcrusher, sample-rate reducer, hiss, HF-loss stage, tape emulation. DRIVE is one clean tanh curve on a send. |
| Pitch instability | Nothing drifts continuously. poly-ticks PHASE_DRIFT randomizes start phase once; ECHO bends pitch only while TIME moves. No smooth-random source in `src/dsp/`. |
| Granular / sampled material | Zero sample playback paths in the app (no `decodeAudioData`, no buffer sources, AUDIO IN is live-only). No granular engine. |
| Micro-edit stutters | No buffer-repeat/stutter/freeze device. |
| Stumbling rhythm | No per-step probability, ratchets, micro-timing or humanize in any sequencer (deferred in docs/scalability-audit.md). Swing is global. |
| Decorrelated width | CHORUS is two voices on one shared sine; no random modulation, no ensemble. |

Missing `src/dsp/` primitives: delay-line/ring-buffer class, smooth-random
(drift) kernel, crush/sample-rate reducer, sample reader. The only delay
lines live hand-written in `verb-processor.js`.

## Design sketches per roadmap item

### 14. TAPE — lo-fi colour box — LANDED 2026-11-28

Shipped as sketched, with these deviations: the wow/flutter zone is named
**MOTOR** (TRANSPORT collided with the master transport strip); hiss is
injected **before** AGE so the bed darkens with the signal, and its gain
window sits ~9 dB above the dialed −72…−30 dBFS to pay for the noise's own
RMS; the motor ranges opened far past the sketch after ear QA twice called the
calibrated ceilings shy: wow tops at 25 ms excursion (±115 cents) and
flutter at 400 µs (±40 cents) on a pow-2.5 taper, defaults wow 40 /
flutter 30 (±5 cents); the read base rides the smoothed depths
(2 ms + wow + flutter) because the sketch's fixed 8 ms base let a deep wow
read past the write head (out-of-bounds NaN latched the chain silent);
RATE / CRUSH / AGE floors likewise opened to 500 Hz / 3 bits / 1 kHz; the
saturator is normalized to unity
small-signal gain instead of 1/√g makeup, leaving ~+3 dB at max drive
(accepted by ear). Measurements live in the ROADMAP entry.

Worklet effect `src/devices/tape` on the VERB pattern (port-message params
raw 0..127 smoothed in-processor, stable in/out GainNodes, `__dispose`,
`workletFiles` entry; send/return wet-only — channel fader vs return fader is
the dry/wet). Chain per channel: sample-rate reducer (RATE: zero-order hold,
no interpolation, down to ~2 kHz — the aliasing fizz is the point) → bit
quantizer (CRUSH, 16→4 bits) → wow/flutter: ~50 ms fractional delay whose
read offset is slow smooth-random (WOW ≈0.3–2 Hz, up to ±30 cents) plus
faster jittered flutter (~6–12 Hz, small depth), L/R slightly decorrelated →
asymmetric tanh with bias for even harmonics, 2× oversampled (SAT) → one-pole
HF loss 14 k→2 kHz (AGE) → filtered noise bed (HISS) → DC block, denormal
flushes at every state write. Seven continuous knobs (WOW FLUTTER RATE CRUSH
SAT AGE HISS), all MIDI-learnable. Mixer insert hosting is explicitly out of
scope (possible later item — the insert chain already takes residents).

### 15. DRIFT — continuous pitch instability in the synths — LANDED 2026-11-29

Shipped as sketched, with these deviations: the kernel steps at **block
rate** (`nextBlock(frames)`, block-scaled slew coefficient — drift moves
well under a cent per 128 frames, so per-sample stepping and a per-sample
exp2 buy nothing); monolog is **not** coherent after all — a first coherent
build (one ratio moving osc1 + detuned osc2 + sub together) was ear-rejected
as inaudible solo, so each "VCO" rides its own trace: osc1 + sub on trace 1,
the DETUNE unison osc2 on trace 2 (stored relative to trace 1, since the
frequency osc2 reads already carries ratio 1), making the detune beat
breathe (locked 1.08 Hz at drift 0 → 1.8–14 Hz wander at max); poly-ticks'
new param is named **PITCH_DRIFT** and the SPACE panel's start-phase knob
relabeled DRIFT → PHASE (label only) because `drift` already meant
start-phase randomization there; depth is a squared taper to ±50 cents
(the TAPE don't-be-shy precedent, noon ≈ ±12). Measurements live in the
ROADMAP entry.

New `src/dsp/drift.h`: smooth-random kernel (filtered sample-and-hold /
bounded walk) + the JS twin in the template processor (the living reference).
DRIFT param appended to monolog and poly-ticks (**per-voice independent**
drift — chords decorrelate, width for free). PARAM_COUNT bumped in all
three layers per synth; `mergeSection`
defaults 0 so old presets load. TAPE's wow is the same algorithm in JS.

### 16. GRAINFIELD — granular sampler instrument — LANDED 2026-11-29

Shipped as sketched, with these deviations: **factory samples un-deferred**
mid-item (the user's call) — but synthesized, not sourced: a deterministic
Node script (`scripts/factory-samples.mjs`, seeded xorshift + the house
polyBLEP idiom) renders the 6-sample bank into `public/samples/`, so the
repo redistributes nothing it doesn't own; the shipped format is plain
16-bit mono **WAV** (998 KB total — small enough that FLAC/MP3 encoding
complexity bought nothing); a store miss on a factory id heals by fetching
from the app's own origin and verifying the manifest hash, which is also
what makes factory GRAINFIELD presets sound on first launch. The waveform
canvas redraws from Lit `updated()` on prop change, no rAF — nothing
animates continuously. Grain spawning keeps note-OFFs (unlike drumlin) —
they gate the amp ADSR. No per-grain markers in v1: position marker + SIZE
window over 1024-bin min/max peaks. Measurements live in the ROADMAP entry.

The app's first sample path: file upload → `decodeAudioData` → IndexedDB
store keyed by content hash; slot state references the sample id; preset
EXPORT embeds the sample (size-capped) so presets still travel; import
restores (re-hashed — a forged id can't poison the store). Engine: JS
worklet per the flavour rule (grain count may be the wasm/SIMD crossover —
profile before porting). Hann-windowed grains: POSITION / SIZE (10–500 ms)
/ DENSITY / JITTER / PITCH (note + semis) / SPREAD (per-grain pan) /
REVERSE chance / scan rate; amp ADSR; drumlin-style sample-accurate
frame-stamped triggers so the sequencers drive it. Panel: waveform canvas
with position/size markers + standard knob/LCD idioms. Still deferred:
resampling AUDIO IN.

### 17. STUTTER — clock-synced beat repeat — LANDED 2026-11-29

Shipped as sketched, with these deviations: **grid bursts transition
windows at the division boundaries themselves**, not by frame count —
measurement caught frame-counted bursts drifting past fractional grids
(1/16 @ 120 BPM = 5512.5 frames) and silently dropping a division per
cycle; only TRIG bursts stay frame-counted (they're deliberately
off-grid). **TRIG is unquantized** — capture and burst immediately, a
mid-burst press retriggers (a 1-bar DIV would otherwise mean a 2 s wait);
it's also the first edge-detecting learnable (fires on the CC rise across
64, swallows the release) and volatile — never in state, never dirties.
REPS landed as an LCD stepper (1–16), not a knob. **No SYNC toggle**: the
device is clock-born — it free-wheels on the stopped master at tempo like
every house LFO, so there's no free-run mode to toggle against. CHANCE
got a square taper (resolution where stutters live, 5–25%); PITCH is ±5
semitones per repeat, squared taper, rate clamped [1/16, 4]. The burst
LED rides the app's first effect→main-thread port messages. Measurements
live in the ROADMAP entry.

Worklet effect: ~2 s input ring; ClockObserver + `core/divisions.ts` size the
slice; CHANCE arms a repeat at division boundaries, REPS/DECAY shape the
burst, PITCH ramps the replays, REV plays them backwards; a momentary TRIG
(learnable) forces one. Wet-only send = parallel glitch layer; MOTION sweeps
CHANCE.

### 18. Sequencer feel pack — probability, ratchets, micro-timing — LANDED 2026-12-02

Shipped as sketched, with these deviations: **the chord-safe ring rule had
to be generalized** before ratchets could exist — "all ons before any off"
holds only across different notes; a retrig of the SAME note needs its off
strictly before the next on, so RUDIMENT's emission became a sorted event
list clamped under a hard limit that reserves the NEXT step's worst-case
early HUMAN shift (CLAUDE.md and the processor headers now state the full
rule). A failed CHANCE roll is **a rest, not a mute** — it reuses the
existing rest branches, which is what keeps slide chains and chord ties
release-safe for free. HUMAN landed symmetric (mean 0) with a double cap
(±8 ms, and 0.25·step at fast subdivisions), per-LANE on rudiment, per-step
elsewhere; with it at 0 every formula is bit-identical to the pre-feel code
(measured, not assumed). Swing's deferral trick turned out to be why the
old gate clamp was sound — the new offsets subtract from the same clamps
instead of copying the deferral. Chance byte 0 means "always", so pre-feel
saves and zero-filled regions need no migration; STATE_VERSION stayed 1
everywhere. Measurements live in the ROADMAP entry.

Builds on the deferred items in docs/scalability-audit.md. RUDIMENT: per-step
CHANCE and RATCHET as parallel per-step byte arrays (stride-16, append-safe),
resolved at schedule time in the processor — ratchet sub-hits frame-stamped
inside the step honoring the chord-safe ring discipline (reserve the whole
burst). HUMAN knob (all three sequencers) = bounded random stamp offset, kept
under the 24 ms lookahead margin. SEQUELS grows per-step CHANCE (new parallel
array; the slide bit stays); DISCHORD uses its reserved fourth step byte for
CHANCE. SONG/mute semantics untouched.

### 19. ENSEMBLE — CHORUS grows up — LANDED 2026-12-04

Shipped as sketched, with these deviations: **the even pan fan was wrong,
measurably** — spreading voices across −s..+s parks the inner ones near
center, and a center-panned voice feeds L and R identically, so correlation
ROSE with voice count (0.39 → 0.62); voices now alternate hard sides at
±spread (N=2 keeps the original ∓s pair — back-compat by construction), and
width comes from the two sides' content differing, which is how hardware
ensembles do it. **The runtime lowpass moved into the buffer synthesis**: a
biquad at 0.8 Hz passes ~0.6% of white-noise RMS, so WANDER's buffers are
synthesized band-limited (0.25–2 Hz harmonics of the 4 s loop, random
phases per voice, peak-normalized, seamless). Measured on the return:
defaults r 0.38 (= the old device), 6 voices + full WANDER + full SPREAD
r 0.059 — the knob sweep crosses the Mompou 0.15 target. Everything else
as sketched; measurements in the ROADMAP entry.

VOICES 2/4/6 with per-voice random modulation (looped noise
AudioBufferSource → gain → `delayTime` AudioParam — stays native),
alternate-side pan spread, equal-power sum. Target: Mompou-grade
decorrelation (correlation ≈ 0.15 measured).

### 20. RESAMPLE — the rack eats itself (and the room) — LANDED 2026-12-05

Shipped as sketched, with these deviations: **no sample stepper existed to
"show up in"** — the capture lands as THE sample (the panel's single slot),
exactly like an upload; a browsable store is still future work. **Bar
captures need no trim** — the recorder starts and stops on the exact
boundary frames (no 64-frame backoff), so exactness IS the auto-trim; only
free and early-stopped captures trim to the −60 dBFS crossings. **AUDIO
IN's tap is pre-monitor by construction** (a new identity-stable GainNode
published only while the mic is open), so capture works with MONITOR off
and REC ghosts truthfully. **Per-strip capture came along free**: every
mixer channel advertises its post-pan node on the new capture bus, so a
synth can be resampled dry, or a return's tail alone — and solo+MASTER is
the "with sends" path by design. The measured-exit sketch line (band-tilt
comparison of a re-granulated bounce) was deferred to item 21, where the
fingerprint battery already lives. Measurements in the ROADMAP entry.

The 2026-12-02 preset attempt settled the open question in this study's gap
table: with every Phase 5 device landed, a rack of raw synth voices still
measured ~20 dB too bright above 6 kHz before desk EQ, and — the owner's
verdict — sounded synthetic after it. The record's roundness is source
material: resampled audio degraded into timbre ("sampler music at heart",
above). The missing primitive is capture: record AUDIO IN and the rack's
own mixer buses into the content-hash sample store, straight into
GRAINFIELD. Clock-armed capture (N master bars), auto-trim, ordinary
sample-store citizenship (hash dedupe, preset EXPORT embedding). The
Mouse on Mars loop becomes native: synthesize → bounce → granulate →
degrade → resequence.

### 21. NIUN revisited — the proof preset — LANDED 2026-12-05

The phase's exit test, passed with its terms stated honestly: the v8 mix
sits inside the fingerprint (centroid 1784 Hz, rolloff 4.2 kHz, crest
15.2 dB, correlation ~0.6, top band at the album's granular-track
separation), and the ear verdict is **keep — better, with the aesthetic
chase to continue from another angle later**. The mixing lessons that got
it there are in the ROADMAP entry; the biggest is that three of the four
"too bright / too mono" symptoms were not EQ problems at all (the master
limiter's distortion, collapsed wide returns, one unexamined loud fader).

What closes with it: the gap table at the top of this study is now empty —
degrade (TAPE), drift (DRIFT), granular (GRAINFIELD), stutters (STUTTER),
stumble (feel pack), width (ENSEMBLE) and capture (RESAMPLE) all landed,
and the record's production loop runs natively in the rack. What stays
open, deliberately: the distance between passing the measured fingerprint
and *being* the record — material, arrangement, taste. That is the
"another angle" the owner named, and it is not an item until it has one.

The phase's exit test. Rebuild NIUN on resampled sources + ENSEMBLE width,
measure against the fingerprint tables above (centroid, rolloff, band
tilt, crest, correlation), then ear QA. The dropped first attempt left the
working method: live build via controller APIs, export →
`scripts/factory-preset.mjs`, master rendered through a ScriptProcessor
tap and measured with this study's ffmpeg battery before any listen.
