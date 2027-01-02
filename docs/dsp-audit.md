# DSP audit — findings ledger (2026-08)

ROADMAP item 2. Three parallel audits (polyticks engine, monolog engine,
shared dsp/ + JS worklets + audio-path plumbing); the critical findings were
re-verified by hand and each fix was measured live and QA'd by ear, batch by
batch. This ledger records what was fixed (with the commit theme) and what was
**deliberately deferred** with its owner. Pointers, not specs — re-verify
before acting on old line numbers.

## Fixed

| Finding | Fix (commit theme) |
|---|---|
| Shared envelope: `setSustainLevel` re-anchored a running release every block — click on every release, sustain-0 tails cut in one sample; retrigger paths zeroed the level the attack was about to read | anti-click envelope/retrigger (`4b85a9a`) |
| Saw polyBLEP sign inverted (falling saw, residual subtracted → +4 wrap step, worse than naive) — both engines, subs, saw LFOs | saw sign fix (`7eb9fa8`) |
| Monolog SCREAM integrator latched to DC below ~1.4 kHz (saturated output written into state — bistable); KORG topology couldn't resonate at all (lowpassed feedback to input, −1.9 dB measured) and DC-latched; MOOG limit-cycled ~8 kHz at max cutoff; model switch used stale kernel state; dirt wavefolder aliased at 1× | filter model repairs (`de58aee`): SCREAM linear integrators + hotter stages, KORG rebuilt as true Korg35 (HPF-in-loop, clipped ring boosted pre-saturator; +42.5 dB resonance gain), MOOG cutoff cap 0.25·SR, model-switch reset, dirt through Oversampler2x |
| No param smoothing anywhere (~semitone cutoff steps per knob detent); mixer gain/pan/mute stepped with `setValueAtTime` | zipper (`38043cd`): poly ramped param buffers + smoothed stereo field, monolog 10 ms one-poles (+velocity), mixer `setTargetAtTime` |
| Poly 16-voice sum clipped (measured 1.71 on a 20-note chord) | voiceGain 0.5 (`222939b`) |
| Pitch LFOs linear in Hz (−12/+7 st asymmetry, 0 Hz reachable); poly LFOs at half amplitude; LFO→MIX pumped instead of crossfading; CUT VEL was a constant offset; key-sync inert in legato; NOISE LFO was per-sample white noise; duty 0/1 silenced the square via MIDI-learn; GLIDE learn stored raw CCs (hours of glide); linear velocity everywhere; accent unreachable (thresh 0.8 vs max input 0.79) | modulation semantics (`8bdff01`) |
| No denormal guards (wasm has no FTZ; DC-blocker tail reaches subnormals in ~2.8 s); sustain-0 held voices rendered forever; `pow` per sample in every cutoff map; monolog rendered a bit-identical osc2 at detune 0; glide paid 2 logs + a division per sample | perf/denormals (`fc1d713`) |
| Sequencer step index teleported on tempo changes (position re-derived from the whole sample history); swung high-gate offs choked repeated pitches; click truncated on stop; per-step object allocation on the render thread | sequencer clock (`2eed3f2`) |
| Template (the living reference) taught naive aliasing waveforms, ignored velocity, stepped its level | template DSP (this commit) |
| Polyticks voices summed linearly (+13.3 dB for six notes, single notes 10 dB under monolog — the cut-only mixer couldn't bridge it) | 1/sqrt(N) polyphony compensation on the voice sum, ~20 ms smoothed, voiceGain 0.5 → 1.0 (this commit) |
| Polyticks level laws took away what the knobs gave: SUB ducked the mains by (1 − level) (0 → half throw: band below 150 Hz flat, voice −1.2 dB); the osc MIX was a linear crossfade of two uncorrelated oscillators (50/50 detuned saws −3 dB under either alone); polyphony compensation counted heads, so release tails ducked the next note (a 16th line played every note 2–4 dB under the first) | fat pass (2026-12): SUB adds under the mains (+2.5 dB total, +3 dB below 150 Hz at half throw); equal-power cos/sin MIX, exact at both ends; effective voice count = Σenv² / max env² (a participation ratio — a tail at a tenth of the level counts a hundredth of a voice) |
| Polyticks DRIVE was a 1× soft clipper AFTER the filter: fizz on top of the tone instead of weight under it, and it aliased (1 kHz saw, full drive: −27.7 dB residue) | fat pass: `c·tanh(G·x/c)` at 2× AHEAD of the filter, G = the old clipper's small-signal gain so presets push as hard, ceiling c → ∞ as the knob reaches 0 (no step-in colour), bypassed at exactly 0 behind a 3-sample dry delay + 5 ms crossfade; a drive-tied soft limit after the filter (the monolog idiom) because nothing else bounds resonance on a driven input (+3.9 dBFS measured without it). Aliasing −37.8 dB; level within 0.4 dB of the old drive; `tanhPade` (7/6, error < 1e-4) replaces `std::tanh` in the loop. The old `softClip` is removed |
| Polyticks chord onset spike: one shared, smoothed compensation gain meant a chord struck in one block played its first milliseconds uncompensated (six phase-locked saws: +11.3 dBFS, +9.4 before the fat pass) | fat pass: the gain is held PER VOICE — a sounding voice glides to the new target, a voice starting from silence is born on it (`VoiceSlot::compSnap`). Onset +3.5 dBFS (what remains is phase-locked starts, < 1 ms); a note joining a held note still glides, no step |
| Shared envelope decayed and released on straight lines: a decay to a non-zero sustain held near the peak for the whole decay time (DECAY 5 / sustain 80: −0.4 dB at 50 ms), a release held the body then stopped dead | fat pass: opt-in `Envelope::Shape::RC` (`dsp/envelope.h`) — decay closes the gap to sustain by a fixed fraction per sample, release is exponential to −80 dB over twice the knob time. Polyticks' AMP envelope only; `RAMP` stays the default and is bit-identical (fingerprinted), so monolog and the cutoff envelope are untouched. Same patch: −3.1 dB at 50 ms; RELEASE 20 reaches −6 dB in 40 ms (was 100) and −60 dB in 402 ms (was 202); sustain-0 patches are the same curve |
| Polyticks had no way to stack a note | fat pass: UNISON — up to 7 detuned copies of the oscillator pair per voice, summed ahead of drive and filter (polyphony stays 16), sub and noise mono underneath; 3 appended params (VOICES / DETUNE / SPREAD, `PARAM_COUNT` 47). 1/sqrt(count) level (one note, 1 → 7: within ±0.7 dB), uneven detune spacing (`|pos|^1.6`, sharp side ×0.977 — evenly spaced copies realign and the stack swells on a fixed cycle), pans alternating by pair, gains gliding 5 ms so a count step never clicks. OFF is bit-identical in all four routings. 16 notes through the real worklet: 5 % → 10.4 % of realtime at 7 (17.3 % under FM) |
| BEATNIK sat about 9 dB under the synths and its voices were never levelled: `OUT_GAIN` 0.35 was 9.1 dB of fixed headroom (kick + snare + clap + CH at full velocity peaked at −6.3 dBFS, while one polyticks note measures −4.5 dBFS peak / −10.8 RMS and one monolog note −0.5 / −6), the snare's body sat 12 dB under the kick's, and SNAP was a linear crossfade of tone and noise | BEATNIK fat pass (2026-12), batch 1: `OUT_GAIN` 0.70 and a `VOICE_TRIM` table applied in `_mix`, so the main sum and the separate outs both get it — kick and the four metal voices +6 dB, tom +7, rim +9, snare about +10, clap +12; SNAP equal-power, exact at both ends. Level-only: with the old constants the output is bit-identical. The drums are tuned to the MEDIAN peak over 32 hits at INIT, velocity 127 (kick −4, snare −5, clap −6, tom −5, rim −7 dBFS); the metal voices keep their relation to the kick, because their peak swings up to 9 dB from hit to hit and is no level to tune to. `npm run measure:beatnik -- --targets` (`scripts/measure-beatnik.mjs`, the real processor file against a mocked worklet scope) is the check |
| BEATNIK's kick faded from its first sample, PUNCH added click and sweep but no weight (0 → 127: peak +5 dB, body RMS +0), and the click was a free-running noise burst, different on every hit | BEATNIK fat pass, batch 2: a two-stage pitch envelope (knock 36 st × PUNCH over a 40 ms T60, sag 10 st × PUNCH over 180 ms — the same onset pitch as before, a faster drop, a slow settle; PUNCH 0 is still a flat sine), a hold of min(30 ms, 0.15·T60) before the decay, a click that replays one seeded burst through a 5 kHz one-pole (matched to the old burst's 2–8 kHz energy; 8 hits are sample-identical), and DRIVE (appended param 48, `PARAM_COUNT` 49, default 0 = the old body): `tanh(1.8·2^(3·drive)·sin)` evaluated at two exact 2× points and decimated by the house half-band (`dsp/oversampling.h`, ported verbatim), the click joining after the shaper. INIT, velocity 127: peak −3.9 dBFS, RMS over the first 50 ms −11.6 → −7.6 (−6.0 at DRIVE 64); first 20 ms against the batch-1 kick: +2.5 dB below 60 Hz, +2.3 at 60–150, +1.0 at 150–500, +2.3 at 0.5–2 kHz (DRIVE 64: +3.7 / +3.7 / +4.6 / +5.6). Worst-case aliasing of the body (TUNE, PUNCH, DRIVE 127, first 10 ms): −49.7 dB at 2× against −40.9 at 1×. Kick-only cost 0.31 % → 0.39 % of realtime. The other eight voices are bit-identical. A first voicing (knock 30 st / 25 ms) measured 1.8 dB LESS at 150–500 Hz in the first 20 ms than the old kick, all its new weight below 60 Hz — a knock that short carries no energy |
| BEATNIK's snare had no crack (noise band-limited around 2 kHz, −14 dB of its energy above 8 kHz, static tones, a 15 dB crest), its clap was narrow and its tail only existed after the last strike, and the rim's free-running burst moved its peak 2 dB from hit to hit | BEATNIK fat pass, batch 3, no param added. Snare: the two tones bend 5 st down over a 30 ms T60 and ring 150 ms (was 110); the noise is full-band (RBJ highpass 1 kHz, one-pole lowpass 8 kHz) under the DECAY tail plus a 20 ms crack; tones and tail hold 6 ms; the sum goes through `tanh(2·x)` ahead of velocity and LEVEL, so the colour is the same at every velocity. `SNARE_NOISE_GAIN` 1.2 makes SNAP 0 and SNAP 127 equally loud THROUGH the saturator (RMS within 0.1 dB and peak within 0.3 dB across the throw). Clap: one noise source through two bandpasses at TONE (strikes Q 0.9, tail Q 0.7), three hands 11 ms apart cut to a 15 ms T60 with a 120 ms body after the last, the DECAY tail in parallel from the first hand at 0.25, the sum through `tanh(4·x)`; the gaps between hands stay 9–11 dB deep, as before. Rim: the burst is reseeded on every trigger. INIT, velocity 127, peak median / max and RMS over the first 50 ms: snare −5.0 / −3.5 → −5.0 / −5.0, −19.7 → −12.5 dBFS; clap −6.0 / −3.1 → −6.0 / −6.0, −18.8 → −13.5; rim −7.0 / −5.0 → −7.0 / −7.0 (spaced hits differ by 3.6e-5, leftover resonator state). Snare share above 8 kHz −14 → −5 dB. Kick, tom and the four metal voices are bit-identical; the three voices cost 0.09 % → 0.16 % of realtime. The first build had no saturators and measured 2 dB LESS RMS than batch 1 at the same peak — the noise onset alone set the peak, so the trim fell 1.07 → 0.76 and took the tones down 3 dB with it; a transient added to a voice tuned by peak costs body unless something bounds the peak |
| BEATNIK's hats and cymbals swung in level from hit to hit (peak, velocity 127: CH median −16.5 dBFS, max −7.7; OH 6.2 dB; ride and crash 3 dB; RMS over 10 ms up to 2.8 dB), the hats were sparse (bank kurtosis 4.9, where 3 is noise-dense) and about 10 dB short of body against the revoiced drums, and TONE moved every metal voice's level by 5–6 dB | BEATNIK fat pass, batch 4, no param added. The cause of the swing is edge coincidence: a bandpassed square is a train of short pulses, and the peak is whichever pulses meet in the first milliseconds. Every trigger now `strike()`s its `MetalBank`: phases restored to a SEARCHED start set (2500 draws per set, scored by the worst peak-over-RMS of the opening window across five TONE settings), filter state zeroed, so every hit is sample-identical — spaced or retriggered while ringing — and the swing is exactly 0. Hats: 12 squares (`HAT_FREQS` + `HAT_FREQS_B`, kurtosis about 4), two parallel bandpasses (10 kHz Q 1.1, 7 kHz Q 1.5 at 0.5) into a 6 kHz highpass, a 4 ms hold before the decay; the OH has its own start set, because on the CH's the two were one signal and summed to +6 dB on a shared frame (now −8.6 dBFS for the pair). Ride and crash keep their six squares and their filters (kurtosis 3.8 and 3.4: already dense). TONE compensation `scale^−0.45` in the bank: RMS across the TONE throw 5–6 dB → under 1 dB. INIT, velocity 127, peak median / max and RMS over 10 ms: CH −16.5 / −7.7 → −10.0 / −10.0, −30.3 → −21.1 dBFS; OH −13.8 / −7.6 → −10.0 / −10.0, −26.1 → −20.0; ride −9.4 / −6.1 → −10.0 / −10.0, −21.1 → −20.4; crash −6.1 / −3.1 → −7.0 / −7.0, −16.5 → −17.1. Body at equal peak: CH +2.7 dB, OH +1.7, ride +1.3, crash +0.3. Kick, snare, clap, tom and rim bit-identical; all four ringing cost 0.85 % → 1.03 % of realtime. `--targets` now fails on any metal voice whose max peak leaves its median by 0.1 dB. Ruled out by measurement first: a denser free-running bank (12 squares swing MORE, up to 12 dB — more edges, more coincidences) and a saturator (3.4 dB of swing left on the CH) |

## Deferred — owned by a roadmap item

- **Item 4 (transport/clock)** — **RESOLVED 2026-08-07**: events are
  frame-stamped (mod 2^24, ring slot +3) and emitted from a 24 ms-lookahead
  scheduling clock; instrument processors apply only events due in their
  block. Measured: 91/91 note-ons arrive with 13.5–23.5 ms margin (median
  18.4), zero late — every event lands in its exact scheduled block. Residual
  error is the constant ≤2.9 ms block quantum. **Sample-exact sub-block
  rendering was evaluated and deliberately NOT built**: it would require
  variable-length renders in all three engines to shave a constant ≤2.9 ms,
  and the measured result is jitter-free. Revisit only if drums make the
  block quantum audible. *(Picked up 2026-11-05 by item 9: BEATNIK was born
  with sample-accurate in-block triggering — a greenfield per-sample render
  loop fires each frame-stamped trigger at its in-block offset, so drums
  carry zero quantum. The melodic engines stay block-quantized by the
  original decision.)* **Play-press latency**: the transport lead is 25 ms
  and the sequencer pre-rolls its scheduling clock through it, stamping the
  BOUNDARY's grid frame (not the tick's position time) — first notes land
  exactly ON the anchor (measured 0.00 ms, 3/3 runs; two synced children
  stamp the identical downbeat frame regardless of `__start` arrival
  jitter).
- **Item 5 (mixer)** — **RESOLVED 2026-11-02**: desk fader law replaced the
  linear-amplitude taper (`mixer/fader-law.ts`: +6 dB top, unity at 3/4
  throw, −∞ at 0; state stays linear amplitude, signed dB readout);
  per-filter-model trims in the monolog kernel (post-saturator: SCREAM
  −1.5 dB, KORG +0.5 dB — measured <1 dB spread at three reference patches);
  master safety limiter (hard-knee DynamicsCompressor, −3 dB/20:1/3 ms,
  GR LED on the MASTER strip). Bonus finding fixed en route: Web Audio
  lowpass **Q is in dB** — the echo's "zero" Q peaked +1.25 dB and
  self-oscillated in the feedback loop (now Butterworth −3.01 dB, plus a
  4x-oversampled tanh loop saturator).
- **Item 3 (shell)** — **RESOLVED** (found done 2026-12-31): `unmountSlotNow`
  ramps an audio producer's output to zero (`setTargetAtTime`, 10 ms)
  before the graph is torn down; a preset switch skips it under the
  blackout.

## The engine harness (2026-12-31)

`npm run measure:polyticks` / `measure:monolog` (`scripts/measure-engines.mjs`)
run the real chain in plain Node — controller, node, param buffer, MIDI
ring, processor, wasm kernel — over 76 + 38 fixed scenarios (every factory
preset on a fixed phrase, plus the focused cases the items below name; the
20 that repeat a held pitch also state which note must be heard when) and
print level, inharmonic residue and CPU. `npm run measure:engines -- --check`
holds every scenario to a bit-exact baseline (`scripts/engine-baselines.json`,
4.5 s). It is what the engine items below were waiting for. What it taught
on its first day:

- **The kernels are build output** (`*.wasmmodule.js` is git-ignored), so a
  hash can move because the COMPILER did. Before judging a source change,
  build the untouched sources (`git archive HEAD` into a scratch folder,
  `make build` there) and `--check --wasm` that: on 2026-12-31 (emscripten 7.0.5) the
  control build was byte-identical to the kernels in place, and the
  dead-code sweep then rendered all 81 scenarios bit-identically from
  smaller kernels. ~~Pinning the image is open.~~ *(Pinned the same day:
  `EMSDK_IMAGE = emscripten/emsdk:7.0.5` in the Makefile; a forced rebuild
  gives the same bytes. ~~Open: the Pages workflow still installs emsdk
  6.0.2.~~ 2027-01-02: it installs 7.0.5 too, and each file names the
  other. The workflow has not run on it yet.)*
- **Noise, drift and phase seeds are counters that live as long as the
  wasm instance** — one per AudioWorkletGlobalScope — so a second synth in
  a scope does not render what the first did. The harness opens a scope
  per render; all 81 scenarios are run-to-run identical that way.
- **Residue is everything inharmonic, not only aliasing** (method floor
  −151.7 dB on a synthetic saw; a line planted at −80 dB reads −80.0).
  Polyticks, 1 kHz saw: cutoff 90 at drive 0 / 64 / 127 = −70.4 / −50.8 /
  −46.4 dB; cutoff 127 = −38.9 / −39.7 / −38.2 dB. With the filter open
  the bare oscillator's own polyBLEP residue dominates (bare saw C7 −35.3,
  square −37.2), so a longer half-band was judged at cutoff 90, where drive
  alone costs 20 dB (it turned out not to be the half-band's cost: see
  "The half-band" below). The drive-64 figure reads 2 dB worse than the −52.8
  quoted below; the earlier patch and method were not recorded.
- Hard sync (osc2 +7 st) at 220 / 440 / 880 / 1760 Hz: −44.3 / −41.2 /
  −38.0 / −34.8 dB — the number a BLEP at the sync instant has to move (it
  did: "Hard sync and steals" below).
  FM sine 1:2 at 3520 Hz: −40.9 dB.
- Monolog, 1 kHz saw, cutoff 90, MOOG / ACID / SCREAM / KORG: drive 127
  −36.0 / −33.8 / −25.9 / −69.7; dirt 127 −34.9 / −29.9 / −20.3 / −34.5.
- CPU (Node on arm64, compare on one machine only): polyticks 16 voices ×
  unison 7 = 10.6 % of realtime, 18.2 % with FM and drive; one saw voice
  0.31 %. Monolog with everything on: 0.40 / 0.47 / 1.04 / 0.50 % — SCREAM
  costs twice the others, and none of it is worth a `tan()` rewrite.
- Not covered: 44.1 kHz, knob moves mid-note, voices still in release in
  the CPU table's count.
- The figures above are from the day the harness landed, with the 7-tap
  half-band. The next section has the ones that moved.

## The half-band (2026-12-31)

The 7-tap half-band is a 31-tap one at all five sites (polyticks oscillator
pair and DRIVE, monolog DIRT, the BEATNIK kick, TAPE's SAT). Recipe and taps:
`dsp/oversampling.h`, mirrored by hand in the two JS processors.

- **Why 31.** Equiripple designs with the passband edge at 0.42 × the base
  rate; a half-band's ripple and stopband depth are one number. N = 11 / 15 /
  19 / 23 / 31: ripple ±0.76 / 0.39 / 0.21 / 0.12 / 0.036 dB, stopband −21.6 /
  −27.1 / −32.5 / −37.6 / −47.7 dB (7 taps: −3.3 dB at the edge, −10.0). Only
  31 holds ±0.05 dB, and no shorter one stays within 1 dB of its residue
  everywhere (TAPE, 5 kHz at SAT 127: 23 taps −44.9, 31 taps −46.5).
- **Residue, before → after** (dB under the total): FM sine 1:2 at 3520 Hz
  −40.9 → −57.9; hard sync 220 / 440 / 880 / 1760 Hz −44.3 → −47.1, −41.2 →
  −44.2, −38.0 → −41.0, −34.8 → −37.6 (all of it above 10 kHz); monolog DIRT
  127, MOOG / ACID / SCREAM / KORG −34.9 → −38.2, −29.9 → −33.1, −20.3 →
  −23.5, −34.5 → −37.6; TAPE at SAT 127, −6 dBFS, 5 kHz −37.5 → −46.5, 1 kHz
  −102.3 → −108.4; kick body at full DRIVE, steady 907 Hz −43.7 → −47.4,
  first 10 ms with everything at 127 −46.6 → −49.6. FM saw 1:1 at 440 Hz
  is 0.4 dB worse (−17.0 → −16.6): its products outrun 2x altogether.
- **Polyticks DRIVE was never limited by the half-band**: −50.8 → −51.5 at
  drive 64, −46.4 → −47.4 at 127 (cutoff 90). Fed a band-limited saw, the
  same stage reads −54.0 → −66.4 at drive 64 and stays at −46 to −47 at
  drive 127. So the floor is the 1x polyBLEP saw's own aliases going into
  the shaper at mid drive, and the 2x rate itself at full drive. The next
  lever is the oscillator (or 4x), not the filter.
- **Top octave.** The old kernel lost 0.26 dB at 10 kHz and 1.2 dB at 15 kHz
  per pass (48 kHz; 0.36 / 1.6 at 44.1), twice that up and down. Measured
  gain at 10 / 15 kHz: polyticks drive 64 +0.4 / +1.6 dB, drive 127 +0.2 /
  +1.0, sync and FM +0.3 / +1.2, TAPE SAT on a quiet sine +0.6 / +2.6 (+0.7 /
  +3.5 at 44.1). Monolog DIRT goes both ways: +0.4 / +0.9 up to half throw,
  +2 / −6 at 127, where the old round trip was making up treble (against a
  16x fold it read 6.2 dB hot at 14–16 kHz, the new one 1.2).
- **Alignment.** Delays are whole samples now: 7 for a decimator, 15 up and
  down. `Oversampler2x` used to feed its interpolated point first, which
  made the round trip 2.5 samples beside a dry delay of 3; the input sample
  goes first now. Polyticks' dry path waits 15: a linear shaper at full
  blend nulls against it at −49.0 dB (was −21.4) at cutoff 90. The sub and
  noise wait 7 for the decimated oscillator pair (they ran one sample ahead;
  now 0.004). The kick's click starts 7 frames in, with the body.
- **A stage skipped at 0 crossfades in** (`OversamplerFade`; `_stepSat` on
  TAPE). DIRT and SAT used to switch between an oversampled path and one
  with no delay, through an empty or stale history; now the bypass waits the
  same 15 samples (the interpolator's own history is the delay line), the
  two cross over in ~5 ms, and at rest at 0 the stage still costs nothing.
  The fade first waits 16 frames for the decimator to fill: without that,
  polyticks' DRIVE, whose crossfade was the model, ticked too, and the
  longer kernel had made it worse. On the way out the amount is held, so the
  colour leaves with the fade. Largest step between two samples on a held
  110 Hz sine, worst of 24 phases, 7 taps → 31 taps → now, against the
  undisturbed tone:

  | move | 7 taps | 31 taps | now | undisturbed |
  |---|---|---|---|---|
  | DIRT 0 → 1 | 0.233 | 0.249 | 0.014 | 0.014 |
  | DIRT 1 → 0 | 0.017 | 0.068 | 0.014 | 0.014 |
  | DIRT 0 → 127 | 0.246 | 0.249 | 0.022 | 0.022 |
  | DIRT 127 → 0 | 0.362 | 0.371 | 0.020 | 0.022 |
  | SAT 0 → 1 | 0.418 | 0.418 | 0.007 | 0.007 |
  | SAT 1 → 0 | 0.035 | 0.098 | 0.007 | 0.007 |
  | SAT 0 → 127 | 0.418 | 0.418 | 0.031 | 0.031 |
  | SAT 127 → 0 | 0.579 | 0.631 | 0.032 | 0.031 |
  | DRIVE 0 → 1 | 0.0077 | 0.0189 | 0.0073 | 0.0073 |

- **SAT 0 → 1 was a dropout**: the first saturated sample came out of
  histories full of zeros, so the output fell from 0.34 to 0.07 in one
  sample, whatever the kernel. What is left is the voicing, now a 5 ms glide:
  at SAT 1 the stage is already a tanh at unity gain, so a sine at 0.25 /
  0.5 / full scale comes out 0.2 / 0.7 / 2.4 dB lower than at SAT 0.
- **What moved in the baseline** since the 7-tap kernel: all 81. The 13
  monolog scenarios with DIRT up and 36 polyticks ones moved with the
  kernel. The other 15 polyticks (no drive, MIX routing) and 17 monolog
  ones (no DIRT) only wait longer: the older sources with that delay alone
  added render them bit for bit. TAPE at SAT 0 likewise, hiss and wow
  included (the hiss joins after the saturator, so it is not delayed).
- **CPU**: polyticks 16 × 7 10.2 → 10.4 % of realtime, with FM and drive
  17.6 → 17.9; monolog unchanged on all four models, DIRT up or at 0; kick
  unchanged; TAPE 0.61 → 0.74, at SAT 0 unchanged (0.30).
- The three copies of the taps are held together by `check:conventions`.
- **DIRT and SAT are smoothed above 0 too** (~10 ms one-poles, per sample).
  DIRT was not smoothed at all and SAT's gain and bias moved once per block:
  a jump from 127 to 1 stepped 0.37 and 0.24, now 0.020 and 0.031, the size
  of the undisturbed tone's own. Both land on the target while the stage is
  silent (a fresh voice, the start of the fade in), and every held setting
  renders bit for bit as it did.
- **Open: TAPE inserted at mid MIX combs**, as it always has: its dry is a
  native node and its wet is at least 2 ms late. WOW and FLUTTER at 0, MIX
  64: first notch 243 → 216 Hz, spacing 483 → 429 Hz, and at SAT 0 250 → 216.
  No compensating delay was added.

## Hard sync and steals (2027-01-02)

- **Hard sync is band-limited at the restart** (`Oscillator::Kernel::hardSync`).
  The master's wrap is known one sample ahead, so both halves of the polyBLEP
  land where they belong: no latency. The step is the slave's real one, and the
  slave's own edges around the restart are put right (one that no longer
  happens is taken back). A BLAMP goes with it for triangle and sine: without
  it a triangle at +19 st came out 5 dB WORSE than with no correction. Residue
  (in brackets: below 10 kHz), before → after:

  | slave | before | after |
  |---|---|---|
  | saw +7 st, 220 Hz | −47.1 (−50.3) | −63.0 (−78.9) |
  | saw +7 st, 440 Hz | −44.2 (−47.4) | −60.0 (−76.1) |
  | saw +7 st, 880 Hz | −41.0 (−44.0) | −56.8 (−72.6) |
  | saw +7 st, 1760 Hz | −37.6 (−40.6) | −52.9 (−68.9) |
  | saw +19 st, 440 Hz | −39.9 (−42.7) | −56.4 (−72.8) |
  | saw +23 st, 1760 Hz | −29.9 | −45.5 |
  | saw −5 st, 880 Hz | −32.9 (−35.5) | −58.3 (−73.8) |
  | square +7 st, 440 Hz | −40.7 | −62.6 |
  | triangle +7 st, 440 Hz | −27.8 | −61.4 |
  | sine +7 st, 440 Hz | −70.8 | −97.5 |

  At +0 and +24 st the restart falls on the slave's own wrap: nothing to
  correct, nothing moves. What is left sits above 10 kHz: the 2-point BLEP at
  2x. Slave swept +5 to +19 st under 440 Hz: saw −39.4 → −46.8, triangle −30.4
  → −55.4. CPU unchanged (0.38 %).
- **A steal hands the old note over** (`SynthEngine::handOver`). Taken over in
  place, the voice jumped to the new note's velocity and pan in one sample.
  Largest step at the steal, dark saw, 16 voices held (in brackets: the
  signal's own): velocity 127 → 30 0.051 (0.019) → 0.009; 30 → 127 0.048
  (0.008) → 0.004; SPREAD 127 0.114 (0.012) → 0.006. Energy above 5 kHz there
  31 to 41 dB over the signal's own → 1 to 3 dB under. With one velocity and no
  spread there was never a step, but the note had no attack: it carried on at
  the old level whatever ATTACK said. Now it starts at once on the slot's spare
  kernel, as on a free voice (the two differ by less than 5e-5 after 0.5 s),
  while the old one renders one more block under a half cosine (2.7 ms). The
  compensation does not count it. Cost: 16 kernels of about 3 KB; the block
  that steals 16 voices at once takes 40 % of realtime instead of 20 (unison 7,
  FM, drive), any other block the same as before. 27 presets on phrases
  without a steal: 54 renders bit-identical.

## Re-strikes (2027-01-02)

- **A new velocity glides in on a voice that is sounding** (`advanceNote`,
  POLYTICKS `voice-kernel.h`): one-pole, 10 ms, landing exactly on its target;
  a voice that starts from a full reset is born on it. It landed in one sample,
  on the gain and on CUT VEL's depth. A mono note's place in the field (SPREAD
  up) did the same, legato, retriggered or falling back to a held note, and
  glides with it. Largest step at the strike, dark saw, worst of 10 instants
  (in brackets: the tone's own):

  | strike | before | after |
  |---|---|---|
  | poly, in the release, 127 → 30, ATTACK 5 | 0.153 (0.009) | 0.007 |
  | poly, in the release, 30 → 127, ATTACK 5 | 0.154 (0.009) | 0.003 |
  | the same with CUT VEL 127, 127 → 30 | 0.165 (0.014) | 0.008 |
  | mono, legato or retrigger, 127 → 30 | 0.183 (0.009) | 0.008 |
  | mono, legato or retrigger, 30 → 127 | 0.185 (0.008) | 0.003 |
  | mono, one velocity, SPREAD 127, C3 → C5 | 0.245 (0.006) | 0.011 (0.011) |

  With every note at one velocity the scenarios are bit-identical, the two
  with a moving pan apart. CPU unchanged. Monolog already glided: legato on or
  off, accent crossed or not, no velocity step above the tone's own (0.0076
  against 0.0081 at worst), so nothing changed there.
- **BEATNIK's tom has the kick's tail** (`CutTail`, one class for both). Step
  the cut-off hit leaves, DECAY 127, 1 to 60 ms apart, across TUNE and the
  three pitches: 0.19 to 0.58 → 0.001 to 0.011 (own 0.084 to 0.098). The
  attack and everything past 3 ms are untouched; the kick, and toms never
  struck inside their ring, are byte-identical. Level, as on the kick, goes up;
  INIT, 16 hits, peak / RMS in dBFS:

  | apart | before | after |
  |---|---|---|
  | 1.6 ms | −4.2 / −8.4 | +1.7 / −0.5 |
  | 3.1 ms | −4.5 / −8.3 | −3.4 / −7.4 |
  | 7.8 ms | −4.4 / −9.3 | −1.6 / −7.4 |
  | 15.6 ms | −4.5 / −10.1 | −2.1 / −9.0 |
  | 31.3 ms | −4.4 / −11.5 | −3.0 / −11.1 |
  | 62.5 ms | −4.6 / −13.8 | −4.0 / −13.7 |

## Last clicks (2027-01-02)

- **A voice struck again while it sounds takes at least 2 ms to its peak**
  (`Envelope::reattackSeconds`, passed by `retrigger()` on both engines to
  `enterAttackStage`). At ATTACK 0 it got there in one sample. An attack from
  silence has no floor, nor has the second of two notes in the block that
  starts a mono voice. ATTACK raw 1 is already 3.9 ms, so only raw 0 moves.
  Largest step within 4 ms of the strike, dark saw, velocity 60, worst of 10
  instants (in brackets: the tone's own), and the energy above 5 kHz there
  against the tone's:

  | strike, ATTACK 0 | before | after | > 5 kHz |
  |---|---|---|---|
  | POLYTICKS, 10 ms into the release | 0.034 (0.005) | 0.005 | +36 → −1 dB |
  | POLYTICKS, 30 ms into the release | 0.086 (0.005) | 0.005 | +44 → +2 dB |
  | POLYTICKS, mono retrigger | 0.140 (0.003) | 0.005 | +54 → +13 dB |
  | the same with the cutoff envelope at 0, 30 ms | 0.160 (0.077) | 0.164 | +11 → −5 dB |
  | CUT VEL 127, 127 → 30, 10 ms | 0.226 (0.012) | 0.153 | +41 → +21 dB |
  | monolog, retrigger over a held note | 0.188 (0.004) | 0.005 | +62 → +22 dB |
  | monolog, 30 ms into the release | 0.204 (0.005) | 0.005 | +61 → +22 dB |
  | monolog, with the filter envelope, held | 0.201 (0.055) | 0.137 | +43 → +3 dB |

  On the presets, one key tapped six times 0.12 s apart at velocity 60, the
  step on the strike itself (median): GROWL BASS 0.192 → 0.002, ACID BASS
  0.362 → 0.004, CLAV FUNK 0.374 → 0.004, FUNK BASS 0.265 → 0.003.
  Why 2 ms: 1, 2 and 3 all bring the amplitude's step down to the tone's own;
  above 5 kHz 2 ms is 3 to 8 dB under 1 ms, 3 ms at most 4 dB further. Why
  the cutoff too: with the amplitude alone the filter still opens in one
  sample, 8 to 27 dB more above 5 kHz at the strike on the test patches (21 on
  FUNK BASS, 2 to 6 on CLAV FUNK, nothing on ACID BASS). What is left with a
  cutoff envelope is the waveform's own edge through a filter that is meant to
  be open: a fresh note makes as large a one (0.145 in the fourth row).
  Cost: the first 20 ms of such a re-strike are 0.2 to 0.3 dB quieter; median
  peaks stay within 0.4 dB, notes and chords. Under CUT VEL a soft note after a hard one
  still opens the filter like the hard one while its velocity glides (10 ms).
  120 random phrases per engine with no re-strike, and 40 re-struck ones at
  ATTACK 4 ms or more: bit-identical.
- **BEATNIK's snare holds its tones under a new hit** (`CutTail`, as the kick
  and tom, but ahead of the saturator). Step at the hit, SNAP 0, INIT TUNE
  (own 0.050), the hit's own opening sample taken off: 0.50 → 0 at 5 ms, 0.14
  → 0 at 20, 0.075 → 0.0002 at 60. SNAP 70: 1.07 → 0.76 at 1 ms, 1.05 → 1.00
  at 5 (own 1.00). Peak / RMS of a roll at 120 BPM, dBFS, the two places the
  tail could go:

  | roll | before | after the saturator | inside it (kept) |
  |---|---|---|---|
  | SNAP 0, x4 in a 16th | −5.3 / −10.7 | −4.0 / −10.6 | −5.3 / −10.7 |
  | SNAP 0, x16 | −5.3 / −8.6 | −5.3 / −9.1 | −5.3 / −8.7 |
  | SNAP 0, TUNE 127, x16 | −5.3 / −8.9 | −0.1 / −7.0 | −5.0 / −8.3 |
  | INIT, x4 | −5.0 / −10.8 | −1.5 / −10.7 | −5.0 / −10.8 |
  | INIT, x16 | −5.0 / −8.4 | +0.5 / −8.1 | −5.0 / −8.4 |

  Only the tones are held: the noise never restarts, so SNAP 127 is
  byte-identical. Velocity comes after the saturator, so a hit at another
  velocity stepped what was held (0.15 at 127 / 60, 5 ms apart): the tones are
  held where they come out as loud as they were, and what a softer hit has no
  room for fades beside them. 120 random runs with no snare struck inside its
  ring, and 30 with a sample on the snare: byte-identical.
- **What a fresh note's onset is made of** (ATTACK 0, one note from silence at
  velocity 60, median of 6 notes; nothing changed). The first 15 samples are
  silent: the drive and dirt paths wait for their oversampler. Largest step in
  the first 3 ms, as it is, then with ENV at 0 (the amplitude alone), then as
  it would be with a 2 ms floor on every attack:

  | preset | as is | ENV 0 | floored | the tone's own |
  |---|---|---|---|---|
  | GROWL BASS | 0.029 | 0.000 | 0.022 | 0.003 |
  | ACID BASS | 0.045 | 0.000 | 0.028 | 0.004 |
  | FUNK BASS | 0.028 | 0.000 | 0.026 | 0.006 |
  | CLAV FUNK | 0.314 | 0.016 | 0.183 | 0.026 |
  | CLAV | 0.127 | 0.020 | 0.007 | 0.034 |
  | RAZOR LEAD | 0.266 | 0.030 | 0.015 | 0.092 |
  | SYNC LEAD | 0.292 | 0.081 | 0.023 | 0.143 |
  | INIT (no ENV) | 0.247 | 0.247 | 0.041 | 0.394 |
  | CHIPTUNE (no ENV) | 0.336 | 0.336 | 0.165 | 0.626 |
  | monolog ACID | 0.588 | 0.127 | 0.287 | 0.429 |
  | monolog PLUCK BASS | 0.205 | 0.041 | 0.024 | 0.295 |
  | monolog SCHNEK | 0.491 | 0.207 | 0.049 | 0.543 |

  On the basses it is the pluck, all of it: with the filter shut the amplitude
  arriving makes no step. It is the amplitude alone only where the filter is
  open and has no envelope, and there the tone steps more by itself.

## Deferred — no owner yet (pick up opportunistically)

- **Re-strikes left as they are (2027-01-02, measured)**:
  - BEATNIK clap: under its own step at TONE 60 and 127, up to 3.6 dB over at
    TONE 0 (0.42 against 0.28). Rim: under it, except TUNE 0 5 ms apart (0.14
    against 0.11).
  - Monolog's LFO DELAY re-arms on a retrigger, so a cutoff LFO drops to zero
    in one sample: no step in the output (0.005 against 0.037), 15 dB more
    energy above 5 kHz there than in the tone.
  - Monolog, ATTACK 0, SUSTAIN 0, LEGATO off: a key struck over one still held
    whose note has decayed to nothing steps to full level in one sample (0.42,
    dark saw): the voice never stopped, so its wave is anywhere. From silence,
    so the re-attack floor leaves it alone. POLYTICKS retires a voice after
    50 ms of silence and starts it afresh.
  - POLYTICKS, MONO with RETRIG on: `monoNoteOff` re-attacks the voice
    whenever a key is released while another is held, including a key that is
    NOT the one sounding (hold A, play B, let go of A: B is struck again).
    Read in `synth-engine.h`, not measured; monolog guards the same case.
- **Fresh notes at ATTACK 0 (2027-01-02, measured, nothing changed)**: "Last
  clicks" above has the split. A 2 ms floor on every attack would take 6 to
  44 dB off the onset above 5 kHz where there is any (GROWL, ACID and FUNK BASS
  have none to speak of) and up to 1.5 dB off its first 10 ms.

- **From samples in BEATNIK (2026-12)**:
  - A sample tuned UP is not band-limited: the read is 4-point Hermite at
    up to 2× speed, so content above half Nyquist folds back. Bright
    hits an octave up will show it; the cure is a half-band ahead of the
    read at rates above 1, not a better interpolator.
  - ~~Two read heads per voice: a third trigger inside the 3 ms fade cuts
    the head still fading.~~ *(2026-12-31: one playing head and TWO fading
    ones; a release hands the playing head to the idle fading head, else to
    the one nearest silence. Three hits 1 ms apart step no more than two do
    (0.018 against 0.528 before; `--samples` holds it). Every sequence that
    never has three heads alive is byte-identical to before.)* What is
    left: a FOURTH hit at 1 ms spacing still cuts a head with a third of
    its fade to go (a step of 0.19).
  - A voice whose source changed under a running MOTION holds both its
    synth value and its sample value at rest (fixed: `CONTROL_MAP_CHANGED`
    and the directory's relearn). What is left is `release()`'s own rule:
    on retarget or eject both become ordinary settings wherever the sweep
    left them, the one that is not playing included, where no knob shows
    it.
  - A loaded file cannot be taken off a device: the pool only sheds its
    oldest unused entry past 32. A decode failure leaves the bytes in
    the sample store, as on GRAINFIELD.
  - ~~A replaced sample buffer is released on the audio thread and
    collected there.~~ *(2026-12-31: a replaced or cleared sample waits in
    a preallocated list until no head reads it, then goes back to the main
    thread as `__sample_released`, its arrays transferred, and is dropped
    there. Past 32 waiting samples the old path applies.)* `process()`
    itself allocates nothing beyond that one message per swap.
- **From the BEATNIK fat pass (2026-12, all four batches landed)**:
  - Hats and cymbals are now the same on every hit, which is what closed
    the level swing. Fast 16ths have no hit-to-hit variation left; if
    that reads as static, the way back is a start set per hit from a
    short searched list, not a free-running bank.
  - A metal voice retriggered while it rings restarts its bank and zeroes
    its filters: a jump of at most 0.048 between samples against 0.31 in
    the ordinary signal, masked by the new attack. Not yet judged by ear
    on a long crash.
  - `METAL_TONE_COMP` (0.45) is one exponent fitted across four voices;
    the peak still moves 1 to 2 dB across TONE (OH 1.2 dB, CH 2.0).
  - Kick + snare + CH on the same frame at full velocity peak at
    +2.3 dBFS (median; max +2.4), so the master limiter works on those
    hits, as it does on polyticks chords. If it pumps, take the whole kit
    down with `OUT_GAIN`.
  - The factory workspaces that mount a BEATNIK (NIUN, COLD FRONT, SIDE
    DOOR) are retuned against the new kit, on the strip gain and the nine
    LEVELs only. The rule: each voice comes down by the midpoint of what
    the pass added to its peak and to its K-weighted energy, at the
    workspace's own patch (matching one alone moves the other: the pass
    raised energy more than peak on every voice). Strip 0.90 → 0.363,
    1.409 → 0.824, 1.995 → 0.977; the kick's LEVEL is 100 in all three
    (it was pinned at 127 in two); snare, clap and hats land at 27 to 62.
    Every voice peaks 0.2 to 4.1 dB under the old mix and carries as much
    more energy; the drum bus on each workspace's own pattern reads +0.9
    to +2.5 dB K-weighted. The old strips sat 8 to 10 dB over the synth
    strips: the weakness the pass fixed, compensated by hand. The other
    reading — LEVELs untouched, strip only — adopts the new kit's balance
    and brings snare, clap and hats 4 to 10 dB forward of the kick.
  - The EIGHT and NINE kits are NOT retuned, on measurement: every voice
    still sits within 1.0 dB of its designed offset from INIT, inside the
    sampling noise of the old free-running hats.
  - Kick DRIVE defaults to 0, where the pass adds weight more than
    harmonics; the mid harmonics only arrive with the knob. It also adds
    level, uncompensated (+1.4 dB peak, +2 dB RMS at full throw). Default
    and compensation are the owner's call, by ear.
  - ~~A kick retriggered while it rings still restarts its phase (and now
    its decimator) on the spot — a step, as before the pass.~~ *(2027-01-02:
    the new hit still starts on its frame, its attack untouched; the last
    sample of the old one is held and ramps to zero over 3 ms under it. Step
    at the retrigger, DECAY 127, hits 1 to 60 ms apart: PUNCH 0 up to 0.55 →
    0.005 (the hit's own largest step 0.0065), INIT PUNCH 0.55 → 0.012 (own
    0.233). A second body ringing out was measured and dropped: it cuts again
    on the third hit 1 ms apart (0.25 to 0.46). `npm run measure:beatnik --
    --retriggers` holds it. Hits that never land in a ring are byte-identical,
    over 120 random runs, all outputs.)* What it costs is level: the old
    hit now adds to the new knock instead of vanishing. INIT, 16 hits: 7.8 ms
    apart peak +0.0 dB, 31 ms +3.9; PUNCH 127 +1.4 to +3.8; RMS −0.8 to +1.2
    from 7.8 ms up. Under 3 ms the tails pile up: 1.6 ms apart (RUDIMENT ×16
    on 32nds at 300 BPM) peak +6.4, RMS +7.2. ~~The tom restarts the same way
    and was not touched (read in the code, not measured).~~ *(Measured and
    fixed the same day: "Re-strikes" above.)*
  - ~~The 7-tap half-band shows its limit again: a steady 907 Hz body at
    full DRIVE leaves −43.6 dB of residue, nearly all of it near
    23.5 kHz (−87.7 dB below 10 kHz).~~ *(31 taps: −47.4, and −96.7 below
    10 kHz. What is left sits just under Nyquist, where any half-band is
    only 6 dB down.)*
  - The snare and clap saturators run at 1x, against the house rule
    (waveshapers get oversampled), like the rim's: the tones are low and
    the rest is noise, whose aliases are more noise. Not yet judged by
    ear against a 2x version.
  - The snare is brighter (−5 dB of its energy above 8 kHz, was −14) and
    its tones longer (150 ms, was 110). `SNARE_NOISE_LP_HZ` and
    `SNARE_TONE_T60` are the two constants to move if it fizzes or booms.
  - The rim's 4 ms burst is a sample count of a seeded sequence, so its
    level reads 0.3 dB higher at 44.1 kHz than at the harness's 48 kHz.
- **From the polyticks fat pass (2026-12)**:
  - At MID drive with the cutoff pulled down (drive 64, cutoff 90, 1 kHz
    saw) the residue got worse than the old post-filter clipper (−63.7 →
    −52.8 dB) even as the full-drive case improved 10 dB. Likely inaudible.
    ~~A longer half-band fixes it~~ *(it does not: 31 taps buy 0.7 dB there.
    The oscillator's own aliases set that floor — "The half-band" above.)*
  - Factory presets were NOT retuned for the RC envelope: any preset with
    sustain above zero and a long decay now reaches sustain three to four
    times sooner (ELECTRIC PIANO, RING MOD most; then FUNK BASS, GROWL
    BASS, BRASS, SYNC STAB). Retune by ear. WIDE STACK and THICK BASS (the
    two unison presets) were set by numbers, not by ear.
  - Unison copies are equal-weight, so a low note fades deep as they beat
    (7 copies, ±10 cents, A2: 8–10 dB swings over 50 ms windows; the mono
    sub holds the bottom). A centre-vs-sides balance (the classic MIX
    control) would anchor it — a fourth param, not built.
  - A full chord can leave the instrument above 0 dBFS (six notes with
    resonance and sub: +2.2 dBFS, +4.3 at full drive) — the per-voice
    compensation is equal-power, not peak-safe; the master limiter is
    what catches it.
  - Monolog still uses the `RAMP` envelope shape. Flipping it to `RC` is
    one line per envelope and changes every monolog patch's decay —
    owner's call, by ear.
- `tan()` per sample in every filter coefficient (the remaining transcendental
  hot spot). A rational prewarp approximation or block-rate coefficients with
  per-sample interpolation would cut real CPU; not attempted because it
  changes filter tuning near Nyquist — do it with an A/B harness.
- SampleParameters/`assignParameters` hoisting: ~20 per-sample setters and 8
  constant `Range::map`s per sample per voice could move to block rate.
- ~~`HalfBandDecimator::push` is a 7-element shift per sample~~ *(double-write
  history, 2026-12-31)*; ~~hard sync has no BLEP at the sync instant~~ *(see
  "Hard sync and steals" below, 2027-01-02)*; FM at high
  index outruns 2× oversampling (worth 4× when an FM-heavy patch shows it).
- ~~Poly LFO NOISE mode is still per-sample white noise~~ *(resolved in
  ROADMAP item 11, `ab62456`: poly's lfo1/lfo2 now run the shared
  LFOKernel, so NOISE samples-and-holds once per cycle like monolog's.)*
- ~~Voice stealing is retrigger-based (continuous but instant); a 2–5 ms
  two-stage fade would be strictly cleaner.~~ *(It was continuous only
  between notes of one velocity and one place in the field. Fixed
  2027-01-02: "Hard sync and steals" below.)*
- ~~**The same pitch struck again inside its release still steps** (found
  2027-01-02, not fixed): that is a re-attack, not a steal, and the new
  velocity lands in one sample. Dark saw, velocity 127 → 30 and back: 0.11
  between two samples, against 0.0085 in the tone. A mono note at another
  velocity takes the same path (read in the code, not measured).~~ *(Fixed
  2027-01-02, mono included: "Re-strikes" above.)*
- Sub-oscillator crossfade conventions differ between engines (poly `SubOsc`
  helper vs monolog inline); the drum synth should pick one and promote it to
  `dsp/`.
- ~~Dead code sweep of `dsp/`~~ *(done 2026-12-31: `Filter::SVFKernel`,
  `NaiveResonantKernel`, `Waveshaper::tanhDrive`, `resetWithDrift`, the
  three envelope RampType setters and `TimeLine::setType`, ten unused
  constants, `amplitudeRange` / `sustainRange` / `envelopeAmountRange`.
  The `RampType` enum is live and stays.)*
- Mono note stacks (duplicated line-for-line in both engines) drop silently
  when full; the glide helpers are also duplicated — promote both to `dsp/`
  when a third mono synth appears. ~~They don't dedupe a repeated note-on.~~
  *(Fixed 2026-12-31, in the order it had to happen. SEQUELS sent on, on,
  off for a slide into the SAME pitch, the last two on one frame, and only
  the duplicate stack entry kept that note held. First SEQUELS: a tie now
  sends nothing (DISCHORD's common-tone rule) — over 800 random runs the
  stream is the old one minus exactly those pairs (26,424 of them), roll
  for roll. Then both stacks: a repeated on moves its entry to the top.
  Strike A, B, A and release A: B sounds, where A used to stay for good;
  a pitch struck twice and released once goes silent. `measure:engines`
  holds both, the legacy stream included. What changes to the ear: a tied step no
  longer re-strikes a mono synth with LEGATO off, its velocity is not
  sent, and a one-shot target — BEATNIK — is not hit again.)*
- ~~**Polyticks in POLY mode cuts a same-pitch tie**~~ *(fixed 2026-12-31 at
  the source, by the SEQUELS change above: RMS over the tied step 0.144 →
  0.283. `polyNoteOn` still ignores a pitch already held, so two sources on
  one pitch share one voice and the first off releases it.)*
- ~~**A second start stranded what a slide holds**~~ *(fixed 2027-01-02: a
  master start on a SEQUELS or DISCHORD already playing forgot the held
  notes without sending their offs. `__start` now releases first, like
  ROLLMOPS. A release that finds the ring full is kept and retried every
  block, and SEQUELS now skips a step the ring cannot take whole, as
  DISCHORD did. 400 random runs per device, 1200 second starts: 0 notes left
  open (601 and 2136 before). 600 runs per device with no second start and
  no OUT move are event-for-event identical to before.)*
- ~~**SEQUELS forgot which channel a slide is held on**~~ *(fixed 2027-01-02,
  DISCHORD too: the channel is stored with the held note. OUT turned under a
  slide or a tie: at the next step the old channel is released one frame
  before the step, which strikes on the new one. Not a tie — nothing sounds
  there yet. 400 random runs per device, 3200 OUT moves: 0 left open (550
  and 2577 before).)*
- **A second start waits behind the old run's gate** (found 2027-01-02, not
  fixed): the offs already in the ring are stamped up to a step ahead and
  the ring is strict FIFO, so the new downbeat is late by what is left of
  that gate: up to 87 ms at 120 BPM in 16ths with gate 75, 495 ms at one step
  per beat with gate 100 (read off the SEQUELS stream; DISCHORD writes its
  offs the same way).
- **An off at stamp 0 can overtake its on, on hardware** (read in the code
  2027-01-02, not measured): `MidiOutSender` sends stamp 0 at once, while an
  on from the last 24 ms still waits in the port. Pause or a second start
  inside that window can leave the note on. In the rack the ring keeps the
  order.
- **DISCHORD can write an off behind a later-stamped one** (seen 2027-01-02,
  cause not traced): 3 of 400 random runs with song mutes, pauses and OUT
  moves, each with swing and STRUM up, the second off 391 to 651 frames
  earlier than the first. The same three on the code before the fixes
  above. The ring is FIFO, so that off plays up to 14 ms late.
- ~~**SYNC pressed while the master runs started the device off the
  grid**~~ *(fixed 2027-01-02, all four sequencers: the past anchor was sent
  as a start frame, so the device started from step 1 wherever the master
  stood, ROLLMOPS fired a burst of the notes it had missed, and past 2^23
  frames of play — about 3 minutes — the frame read as a future one and
  the device stayed silent. `addChild` now passes a `TransportJoin` and
  the processor enters at the next step as if it had started with the
  master, SONG's bar included. 189 of 190 simulated joins land on the
  frame, up to 6 minutes in; the miss is a SYNC message delivered 37 ms
  late, whose first ROLLMOPS note is 8 ms late. 56 random runs of plain
  starts, stops and pauses are what they were.)* What is left: PLAY on a
  device already synced starts from step 1 on the next beat; a ROLLMOPS
  note already under way at the join stays silent until its next start;
  SONG itself synced mid-play with CHAIN on applies the first scene until
  the next bar (read in the code, not measured).
- ~~**SEQUELS' recorder wrote SLIDE one step late**~~ *(fixed 2026-12-31:
  playback reads the bit as "hold this step into the next", but TIE and
  legato capture set it on the LATER step, so NOTE + TIE struck twice and a
  recorded legato pair never glided. The bit now goes on the EARLIER step:
  NOTE + TIE is one on and one off (gate 75: off at 1.75 steps), a legato
  pair overlaps, the last note of a run is gated. 400 random step-written
  takes play back exactly as played; 0 did before. Live legato slides only
  into the very next step, the last step's next being the first; across a
  gap no bit is written. An erased step takes no bit, and erasing a step
  leaves its neighbour's alone. Stored patterns are not migrated: old takes
  keep their late bits.)*
- ~~**What the three recorders got wrong**~~ *(fixed 2027-01-02. DISCHORD: a
  legato chord struck before the boundary now ties the step before it, as a
  late one does: 19 takes from 56 ms early to 56 ms late all record the
  same. REPLACE: only a note written AHEAD of the playhead is marked, so a
  late one goes on the next pass: against a model of the mode, 0 of 800
  random takes are wrong (77 before, SEQUELS and RUDIMENT). TIE under a key
  still down lands on the step after the one that key wrote. 2093 random
  takes that meet none of the three are unchanged, in the pattern and in
  playback.)*
- **What is left of them** (found 2027-01-02, not fixed): REST under a key
  still down erases the step that key just wrote (SEQUELS, DISCHORD). The
  REPLACE mark also outlives its pass when a note is recorded early under
  DUB, or step-written, and DUB off comes later: that one step is spared
  once (all three).
- `KeyboardController`/`MidiInputPort` reuse one mutable `MidiEvent` — any
  consumer that stores or defers an event must copy fields
  (sequencer-controller does, with a comment).
- ~~SEQUELS and DISCHORD measured the next-onset distance from the
  scheduler TICK, so the first step of an immediate start had its gate /
  strum clamp 24 ms early.~~ *(Fixed 2026-12-31. Not RUDIMENT's literal
  formula, which could move steady-state offs by a frame: the tick-relative
  distance stays and gains the whole frames the tick was LATE, measured
  from where the step was due, its own swing included — 0 for a tick on
  time. At gate 100 the first off moves +1151 frames (6127 → 7278 at
  120 BPM) and the first gate is 5998 frames like every other; a start
  armed inside the lookahead gains what it was short (+551 at 600 frames
  ahead). DISCHORD's first chord also gets its full STRUM (40 ms at
  120 BPM: ons +305 / +610 / +915). After the first step, 300 random
  16-bar runs per device are event-for-event identical to before.)*
- A tempo INCREASE between two steps can stamp the next step's first
  events before the previous step's already-written tail (the limit is
  computed at emit time with the old step length). The ring is FIFO, so
  the early events wait behind the tail — a few ms late, self-healing.
  Denser ratchets (RUDIMENT ×16) put more tail in flight; never observed
  as audible, noted for completeness.

## House DSP standards established by this audit

Band-limit every discontinuous waveform (polyBLEP/BLAMP — sign convention
documented at `dsp/oscillator.h` `computeSaw`); smooth every param that
touches the audio path (ramped block buffers or ~10 ms one-poles; snap on
fresh voices); flush denormals at feedback-state writes (`flushDenormal`,
`dsp/constants.h`); envelopes retrigger from their current level, `reset()`
is only for silent voices; velocity is perceptual (`pow 0.6`); pitch
modulation is exponential (semitones); oversample waveshapers, not tanh
output stages; `exp2(c·log2 base)` over `pow(base, c)` in per-sample maps.
The template instrument demonstrates all of the above that apply to a JS
worklet synth.
