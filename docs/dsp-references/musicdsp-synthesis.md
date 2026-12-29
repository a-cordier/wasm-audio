# musicdsp.org — Synthesis section, digest

Index: <https://www.musicdsp.org/en/latest/Synthesis/index.html> — 57
entries, all read on 2026-12-29 **including their comment threads**, where
most of the corrections live. Entry URLs are
`https://www.musicdsp.org/en/latest/Synthesis/<slug>.html`; the slug is
given with each entry.

These are forum-era snippets (2002–2009): unreviewed, often fragments, often
buggy as posted. Each note says what the idea is, what the comments fixed,
and gives a verdict against this repo's house standards:

- **use** — sound idea, worth lifting (after the stated fix)
- **reference** — worth knowing; not what the house does today
- **historical** — superseded (usually by polyBLEP)
- **skip** — wrong, unexplained or unanalysed

Formulas are stated compactly in our own notation; open the entry for the
original listing. "(gk)" marks a remark from general knowledge, not from the
page. See [README.md](README.md) for gaps (linked downloads were not read).

Porting notes that apply to almost every entry (gk):
function-local `static` state and global `rand()` must become per-instance
fields (worklet rule: no module-scope state); pointer type-punning becomes a
typed-array view or `memcpy`; `unsigned long` becomes an explicit `uint32`;
free-running LFO phases must be re-expressed as absolute phase from the beat
clock.

---

## Band-limited oscillators

The house answer is polyBLEP/BLAMP. These entries matter for what polyBLEP
does not cover well: hard sync (minBLEP), arbitrary shapes (mip-mapped
wavetables), and closed-form harmonic control (DSF).

| Entry | Slug | Verdict |
| --- | --- | --- |
| Waveform generator using MinBLEPS | `112-waveform-generator-using-minbleps` | reference |
| Matlab/octave code for minblep table generation | `211-matlab-octave-code-for-minblep-table-generation` | reference |
| Arbitary shaped band-limited waveform generation (oversampling + low-pass) | `134-arbitary-shaped-band-limited-waveform-generation-using-oversampling-and-low-pass-filtering` | reference |
| Band Limited waveforms my way | `268-band-limited-waveforms-my-way` | reference |
| (Allmost) Ready-to-use oscillators | `16-allmost-ready-to-use-oscillators` | reference |
| DSF (super-set of BLIT) | `140-dsf-super-set-of-blit` | reference |
| Discrete Summation Formula (DSF) | `68-discrete-summation-formula-dsf` | reference |
| Bandlimited sawtooth synthesis | `90-bandlimited-sawtooth-synthesis` | reference |
| Bandlimited waveforms… | `12-bandlimited-waveforms` | reference |
| Alias-free waveform generation with analog filtering | `1-alias-free-waveform-generation-with-analog-filtering` | reference |
| Generator | `215-generator` | reference |
| PulseQuad | `242-pulsequad` | reference |
| RBJ Wavetable 101 | `199-rbj-wavetable-101` | reference (pointer) |
| Wavetable Synthesis | `80-wavetable-synthesis` | reference (pointer) |
| PADsynth synthesys method | `213-padsynth-synthesys-method` | reference (pointer) |
| Bandlimited waveforms synopsis. | `75-bandlimited-waveforms-synopsis` | historical |
| Pulsewidth modulation | `8-pulsewidth-modulation` | historical |
| Square Waves | `2-square-waves` | historical |
| SawSin | `67-sawsin` | historical |
| Bandlimited waveform generation | `17-bandlimited-waveform-generation` | skip |
| Audiable alias free waveform gen using width sine | `123-audiable-alias-free-waveform-gen-using-width-sine` | skip |
| Antialiased square generator | `219-antialiased-square-generator` | skip |

**MinBLEP pair (112, 211).** A minimum-phase band-limited step is mixed
into a shared output buffer at every discontinuity, so nothing tracks a
list of active steps; hard sync falls out for free (the project is named
"hardsync"). Table generation: Blackman-windowed sinc (N zero crossings ×
oversampling factor) → minimum-phase via cepstral folding → integrate →
normalise. The author of 112 reports slight aliasing on fast high sweeps; a
commenter argues the correction should also start before the discontinuity.
Open these if hard sync is ever needed.

**Mip-mapped wavetables (134, 268, 16).** 134 renders each shape at 32×,
low-passes with a 511-tap Blackman-Harris windowed sinc, decimates, and
keeps tables of 4096…2 samples, read with Hermite interpolation and a linear
crossfade between adjacent tables. Comments: build the tables by IFFT
instead; the fixed 12 kHz cutoff also dulls the audible band (author
concedes); keep table size constant across octaves. 268 builds the same
pyramid additively, `Σ (1/h)·cos(ω·h·2π)·sin(h·phase·2π)` for `ω·h < 0.5`
(the cosine is a Gibbs taper); comment fixes: amplitude is `scale/h`, a
smoother taper `cos(sin(ω·h·π)·π/2)`, scale ≈ 1.25 for ±1. 16 shows the
table read with none/linear/cubic interpolation from precomputed
coefficient tables; its phase-increment expression looks inverted (should
be `tableSize·freq/sampleRate`).

**DSF / BLIT (140, 68, 90, 12).** Moorer's closed form for
`Σ a^k·sin(β + kθ)`, k < N, with `N = 1 + floor(Nyquist/f)` so no partial
passes Nyquist and `a < 1` setting the roll-off. 140 is the cleaner
statement (comment fix: do not normalise the frequency before computing N).
68's exponents and N convention are disputed in its comments — check it
against 140. 90 and 12 integrate an impulse train with a leaky integrator
to get a saw (`saw = leak·saw + dc + sinc`, leak ≈ 0.995); a commenter on
90 reduces the integrator to `leak += rate·(blit − leak)`. All cost
per-sample trig and powers.

**Other.** 1 integrates the waveform analytically through an analog
one-pole and corrects at the exact sub-sample crossing — the idea behind
BLEP, unoptimised and unverified by its author. 215 is a 5th-order
polynomial phase shape sharpened by four first differences (a
higher-order relative of polyBLEP; aliasing attenuated, not removed; offline
demo). 242 morphs sine-like to pulse with zero slope at the edges (code in
a linked file).

**Why the rest are out.** 75: its comment thread says the `abs(sin)` method
is not band-limited and recommends minBLEP. 8, 2, 67: naive constructions
(two saws for PWM; 2's description is wrong and the author says so; 67 has
a wrap discontinuity). 17: no text, and a comment reports aliasing when
crossfading between its tables. 123: heuristic with a formula disputed in
the comments. 219: an obfuscated April-fool listing.

---

## Sine generation

| Entry | Slug | Verdict |
| --- | --- | --- |
| Fast sine and cosine calculation | `10-fast-sine-and-cosine-calculation` | use |
| Fast sine wave calculation | `9-fast-sine-wave-calculation` | use |
| Sine calculation | `13-sine-calculation` | use |
| Fast SIN approximation for usage in e.g. additive synthesizers | `261-fast-sin-approximation-for-usage-in-e-g-additive-synthesizers` | use |
| Quick & Dirty Sine | `241-quick-dirty-sine` | reference |
| Quick and dirty sine generator | `161-quick-and-dirty-sine-generator` | historical |

- **Coupled form (10)**: `a = 2·sin(π·f/fs)`; per sample `s0 −= a·s1;
  s1 += a·s0`. Gives sine and cosine together; stable to about `fs/6`.
  Amplitude is set by the initial state; an optional renormalisation is
  `×(1.5 − 0.5·(s0² + s1²))`. Arbitrary start phase is awkward.
- **Two-delay recursion (9)**: `w = 2π·f/fs` (the page's `π` is corrected
  to `2π` in a comment), `b1 = 2·cos w`, `y0 = b1·y1 − y2`, seeded with
  `y1 = sin(φ − w)`, `y2 = sin(φ − 2w)`. One multiply per sample. On a
  frequency change, re-seed from the current phase or the amplitude jumps.
  Poor below ≈ 1 Hz in float32.
- **Polynomial from a phase accumulator (13, 261)**: wrap/reflect the phase
  into a quarter or half cycle, evaluate the odd Taylor polynomial to `x⁹`.
  13 claims ≥ 16-bit accuracy and suits FM/PM because frequency control is
  linear. 261 does the range reduction in integer phase bits (bit 30
  mirrors, bit 31 is the sign) — the pointer cast must be replaced.
- 241 is a rational curve fit (≈ −70 dB error); 161 calls `sin()` per sample
  and its time reset makes the phase jump.

House fit: the recursions accumulate, so they suit free oscillators and
additive banks, not LFOs — the house reads LFO phase absolutely. For FM/PM
operators use the accumulator + polynomial forms.

---

## LFOs, drift and random modulation

| Entry | Slug | Verdict |
| --- | --- | --- |
| Another cheap sinusoidal LFO | `167-another-cheap-sinusoidal-lfo` | use |
| Another LFO class | `152-another-lfo-class` | use |
| Fast LFO in Delphi… | `151-fast-lfo-in-delphi` | use |
| Drift generator | `183-drift-generator` | use |
| Smooth random LFO Generator | `269-smooth-random-lfo-generator` | reference |
| Rossler and Lorenz Oscillators | `184-rossler-and-lorenz-oscillators` | reference |
| Fast square wave generator | `69-fast-square-wave-generator` | reference |

- **Parabolic sine (167, 151)**: with phase `p` in [−1, 1),
  `out = 4·p·(1 − |p|)` (the page's unscaled form peaks at 0.25). Continuous
  at the wrap, branch-free. It is a pure function of phase, so it drops
  straight onto an absolute beat-clock phase. 151's comment fixes a
  speed-setter that did not recompute the increment.
- **Integer phase + 256-entry table (152)**: top 8 bits index, low 24 bits
  interpolate; resolution `fs/2³²`. Use the second Delphi port in the
  comments, not the first.
- **Drift (183)**: random walk on a phase (`where += rate·rand`, wrapped)
  read through a sine table: `out = limit·sin(where)`. Continuous, bounded,
  rate and depth independent. Comment fix: `rand` must span [−1, +1]. Compare
  with `dsp/drift.h` before adopting.
- **Smooth random (269)**: random piecewise-linear frequency drives a sine,
  with a new random amplitude target at each zero crossing. Matlab; wind- or
  brown-noise-like when fast.
- **Chaotic (184)**: Lorenz ≈ unpitched, Rossler ≈ peaky over noise;
  equations are in a zip, not on the page.
- 69 is a sign-bit square from a wrapping uint32 — LFO only, by its own
  description.

---

## Noise and random numbers

| Entry | Slug | Verdict |
| --- | --- | --- |
| Direct pink noise synthesis with auto-correlated generator | `244-direct-pink-noise-synthesis-with-auto-correlated-generator` | use |
| Gaussian White noise (polar) | `109-gaussian-white-noise` | use |
| Pseudo-Random generator | `59-pseudo-random-generator` | use |
| Fast Whitenoise Generator | `216-fast-whitenoise-generator` | reference |
| Trammell Pink Noise (C++ class) | `220-trammell-pink-noise-c-class` | historical |
| Gaussian White Noise (basic Box-Muller) | `113-gaussian-white-noise` | historical |
| C++ gaussian noise generation | `168-c-gaussian-noise-generation` | skip |
| Easy noise generation | `217-easy-noise-generation` | skip |
| PRNG for non-uniformly distributed values from trigonometric identity | `271-prng-for-non-uniformly-distributed-values-from-trigonometric-identity` | skip |

- **Pink, Trammell's newer generator (244)**: five held values; each sample
  one uniform draw picks at most one stage to refresh with a fresh random
  value × its gain, and the output is the sum. A few compares and one
  multiply per sample, no filter state; ≈ ±0.25 dB of 1/f over a little more
  than 9 octaves. Fixed-point listing with its tables on the page. 220 is
  the same author's older three-leaky-integrator version
  (`s_i = P_i·(s_i − r) + r`), superseded.
- **Gaussian (109)**: polar Box-Muller — draw `(x1, x2)` in [−1, 1]² until
  `w = x1² + x2² < 1`, scale both by `√(−2·ln w / w)`, use the pair on
  alternate calls. The cached second value is a function static: move it to
  instance state. 113 is the trig form (log + sqrt + cos per sample, and
  `ln 0` to guard).
- **LCG (59)**: `s = s·196314165 + 907633515` mod 2³²; take the **high**
  bits. Fine for audio noise.
- 216 is a two-word add/xor generator (`x1 ^= x2; out = x2; x2 += x1`); a
  2021 comment gives seeds with a much longer period
  (`0x70f4f854`, `0xe1e9f0a7`).
- Skips: 168 sums the same random value three times (a comment calls it
  out — not Gaussian); 217 is a squaring map with audible patterns; 271 is
  an unanalysed `sin` iteration.

"White" means a flat spectrum (independent samples), not a Gaussian
amplitude distribution; one comment thread confuses the two.

---

## Envelopes

| Entry | Slug | Verdict |
| --- | --- | --- |
| Fast Exponential Envelope Generator | `189-fast-exponential-envelope-generator` | use |
| Inverted parabolic envelope | `14-inverted-parabolic-envelope` | use |
| Cubic polynomial envelopes | `15-cubic-polynomial-envelopes` | historical |

- **Exponential segment (189)**: one multiply per sample,
  `level *= coeff`. As posted `coeff = 1 + (ln end − ln begin)/N`, a
  first-order approximation that drifts (the author measured ≈ 25 ms over
  30 s at 192 kHz, float32). Use the comment's exact form:
  **`coeff = pow(end/begin, 1/N)`**, computed once per segment. Levels must
  be non-zero (treat ≈ 0.001 as silence).
- **Parabolic grain window (14)**: with `r = 1/dur`,
  `slope = 4·amp·(r − r²)`, `curve = −8·amp·r²`; per sample
  `out = level; level += slope; slope += curve`. The posted loop order is
  corrupted — a comment gives the order above. Two adds per sample; a
  natural window for GRAINFIELD-style grains.
- 15 is the same forward-differencing trick through three points — and
  quadratic, despite the title.

House fit: house envelopes retrigger from their current level; both forms
allow it, since `begin` is whatever the level is now.

---

## Filters, shapers and everything else

| Entry | Slug | Verdict |
| --- | --- | --- |
| Butterworth | `227-butterworth` | use |
| Phase modulation Vs. Frequency modulation II | `160-phase-modulation-vs-frequency-modulation-ii` | reference |
| Phase modulation Vs. Frequency modulation | `111-phase-modulation-vs-frequency-modulation` | reference (stub) |
| Chebyshev waveshaper (using their recursive definition) | `187-chebyshev-waveshaper-using-their-recursive-definition` | reference |
| Parabolic shaper | `254-parabolic-shaper` | reference |
| AM Formantic Synthesis | `224-am-formantic-synthesis` | reference |
| Weird synthesis | `11-weird-synthesis` | reference |
| Simple Time Stretching-Granular Synthesizer | `262-simple-time-stretching-granular-synthesizer` | reference |
| Randja compressor | `272-randja-compressor` | reference |
| C# Oscilator class | `239-c-oscilator-class` | reference |

- **Butterworth 24 dB/oct low-pass (227)**: pre-warp `K = tan(π·f/fs)`, two
  biquads whose damping terms are `0.76536686·K` and `1.84775906·K`
  (`2·sin(π/8)` and `2·sin(3π/8)`), transposed-form state update.
  Comment fixes: one state line should read `+ State3`; precompute the
  reciprocals instead of dividing per sample; the `Q` knob is a resonance
  tweak, not Butterworth, once ≠ 1; high-pass numerator is `1, −2, 1`.
  Smooth the cutoff — fast modulation produces pitch artefacts.
- **PM vs FM (160, McCartney)**: FM adds the modulator to the frequency
  before the phase integrator; PM adds it to the phase after. PM's index is
  the modulator amplitude in radians, independent of modulator frequency,
  and a DC offset in the modulator shifts phase, not pitch — which is why
  stacked and feedback operators stay in tune under PM.
- **Chebyshev shaper (187)**: `T0 = 1`, `T1 = x`,
  `T_n = 2x·T_{n−1} − T_{n−2}`; output `Σ A_n·T_n(x)`. Harmonic n comes out
  exactly only for a full-scale sine input; anything else needs
  oversampling by the order (the house oversamples regardless).
- **Parabolic shaper (254)**: `f = 0.25 − |x|`, `out = 8·f·(1 − 2|f|)` —
  a table-free phase-to-sine-ish map.
- **AM formants (224)**: filterless vowels — a formant-shaped wavetable
  amplitude-modulated by two cosine carriers at adjacent harmonics,
  crossfaded by the fractional harmonic position. Aliasing is not addressed.
- **Weird synthesis (11)**: 256-sample delay, two taps, one-pole low-pass in
  a 99–99.9 % feedback loop — a Karplus-Strong-style resonator (denormal
  care in the loop).
- **OLA time-stretch (262)**: read windowed grains every `H` samples, write
  every `H2`; stretch = `H2/H`. No overlap-gain normalisation, no phase
  alignment (transients smear); variable-name mismatches in the listing.
- **Compressor (272)**: peak detector on `max(|L|,|R|)` with separate
  attack/release one-poles (`exp(−1/attack)`, `exp(−4/release)`, times in
  samples), power-law gain above threshold. `pow()` per sample; a setter is
  misnamed in the listing.
- **C# oscillator (239)**: cents-indexed increment table, 23-bit LFSR noise
  clocked on phase wrap (the C64 idea); its saw/pulse/triangle are naive.
