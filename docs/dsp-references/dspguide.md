# dspguide.com — digest

*The Scientist and Engineer's Guide to Digital Signal Processing*, Steven W.
Smith. Table of contents: <https://www.dspguide.com/pdfbook.htm>. Chapter N
lives at `https://www.dspguide.com/chN.htm`, its sections at
`https://www.dspguide.com/chN/1.htm`, `/2.htm`, …

Notes are in our own words; see [README.md](README.md) for how the formulas
were verified and the list of gaps. Frequencies written as a fraction (`fc = 0.05`) are
fractions of the **sample rate**, 0 to 0.5, as in the book.

**Coefficient naming trap.** Smith writes recursion as
`y[n] = Σ a_k·x[n−k] + Σ b_k·y[n−k]`: `a` is feed-forward, `b` is feedback,
and feedback is **added**. RBJ's cookbook and most other texts swap the
letters and subtract the feedback. Convert before mixing sources
(`b_k(RBJ) = a_k(book)`, `a_k(RBJ) = −b_k(book)`; see ch 33).

---

## Foundations (ch 1–7)

### 1 — The Breadth and Depth of DSP
<https://www.dspguide.com/ch1.htm> — sections 1–5: roots, telecom, audio,
echo location, imaging.

- Survey chapter. Audio examples: artificial reverb from delays, speech
  synthesis by vocal-tract simulation, echo cancellation by anti-signal.

Relevance: background only.

### 2 — Statistics, Probability and Noise
<https://www.dspguide.com/ch2.htm> — 1 terminology · 2 mean and standard
deviation · 3 signal vs underlying process · 4 histogram, pmf, pdf · 5 normal
distribution · 6 digital noise generation · 7 precision and accuracy.

- Mean `μ = Σx/N`; sample standard deviation divides by `N−1`. SNR is taken
  as `μ/σ`.
- Running statistics need three accumulators only: count, sum, sum of
  squares. Use short windows on non-stationary signals.
- Uniform [0,1) has `σ = 1/√12 ≈ 0.29`. Summing 12 uniforms and subtracting
  6 gives a unit-variance near-Gaussian (central limit theorem).
- Averaging improves precision (random error) and does nothing for accuracy
  (systematic error).

Relevance: noise sources and HUMAN-style jitter distributions; the
three-accumulator form is the cheap way to meter RMS.

### 3 — ADC and DAC
<https://www.dspguide.com/ch3.htm> — 1 quantization · 2 sampling theorem ·
3 DAC · 4 analog filters for data conversion · 5 selecting the antialias
filter · 6 multirate data conversion · 7 single-bit conversion.

- Quantization error is uniform over ±½ LSB: RMS noise = `LSB/√12`
  (≈ 0.29 LSB). Independent noises add in quadrature.
- Dither of roughly ⅔ LSB RMS makes quantization error behave as noise, so
  averaging can resolve below one LSB.
- Content at or above `fs/2` aliases back into the band.
- A zero-order hold droops by `sinc`: amplitude ≈ 0.64 at `fs/2`.
  Correction is a `1/sinc` boost.
- Analog prototypes: Butterworth = flattest passband, Chebyshev = sharper
  roll-off for ripple, Bessel = best step response (no overshoot). The top
  of the band (roughly 0.4–0.5 `fs`) is transition band in practice.
- Multirate: oversample, filter digitally, decimate — the hard filtering
  moves into software.

Relevance: the reason nonlinear stages run oversampled (`Oversampler2x`) and
why the transition band of any decimation filter is spent near Nyquist.

### 4 — DSP Software
<https://www.dspguide.com/ch4.htm> — 1 computer numbers · 2 fixed point ·
3 floating point · 4 number precision · 5–7 execution speed (language,
hardware, programming tips).

- float32: 24 bits of mantissa, exact integers to 2^24, relative error per
  operation around 1 part in 40 million. float64: 53 bits.
- Round-off accumulates: roughly ∝ √N for random error over N operations,
  ∝ N in the worst (biased) case. Long-running accumulators are where it
  shows.
- Loop counters and indices stay integer. A float incremented by a
  non-power-of-two step drifts.
- Transcendentals cost roughly an order of magnitude more than add/multiply:
  precompute per block or per event, not per sample.

Relevance: matches the house rules — absolute-phase LFOs instead of
accumulators, `exp2(c·log2 base)` hoisting, frame stamps mod 2^24 (the
float32 exact-integer limit).

### 5 — Linear Systems
<https://www.dspguide.com/ch5.htm> — 1 signals and systems · 2 requirements
for linearity · 3 static linearity and sinusoidal fidelity · 4 examples ·
5 special properties · 6 superposition · 7 common decompositions ·
8 alternatives to linearity.

- Linear = homogeneity + additivity; DSP also assumes shift invariance.
- Sinusoidal fidelity: sine in, same-frequency sine out. Anything that adds
  frequencies is nonlinear.
- Linear stages commute; multiplying two signals is not linear.
- Superposition is the working method: decompose (impulse, step, even/odd,
  interlaced, Fourier), process the parts, sum.

Relevance: EQ and filters may be reordered freely; drive, waveshapers and
ring-mod may not, and they are where new (aliasable) harmonics appear.

### 6 — Convolution
<https://www.dspguide.com/ch6.htm> — 1 delta function and impulse response ·
2 convolution · 3 input-side algorithm · 4 output-side algorithm · 5 sum of
weighted inputs.

- `y = x * h`; an N-point input with an M-point kernel yields `N+M−1`
  outputs.
- Input side: each input sample scatters a scaled copy of `h` into the
  output (`y[i+j] += x[i]·h[j]`). Good for understanding.
- Output side: `y[i] = Σ_j h[j]·x[i−j]` — the kernel is flipped; each output
  is a weighted sum of recent inputs. This is the form to implement.
- The first and last `M−1` outputs are computed from incomplete data.

Relevance: direct FIR form for short kernels (oversampling filters); cost is
M multiply-adds per sample.

### 7 — Properties of Convolution
<https://www.dspguide.com/ch7.htm> — 1 common impulse responses ·
2 mathematical properties · 3 correlation · 4 speed.

- Kernel vocabulary: delta = identity, scaled delta = gain, shifted delta =
  delay, delta + shifted scaled delta = echo, first difference = discrete
  derivative, running sum = discrete integral.
- Low-pass kernels sum to 1 (unity DC gain); high-pass kernels sum to 0.
- Symmetric kernel = linear phase; symmetric about sample 0 = zero phase.
- Commutative, associative (a cascade collapses to one kernel = the
  convolution of the stages), distributive (parallel paths = summed kernels).
- A pulse convolved with itself repeatedly tends to a Gaussian.
- Correlation is convolution with one signal time-reversed; it is the
  optimal detector of a known shape in white noise (matched filter).

Relevance: the echo/derivative/integrator kernels are the native-node
effects in miniature; correlation is the tool for onset or pitch detection.

---

## Fourier methods (ch 8–13)

### 8 — The Discrete Fourier Transform
<https://www.dspguide.com/ch8.htm> — 1 family of Fourier transforms ·
2 notation of the real DFT · 3 the frequency variable · 4 basis functions ·
5 synthesis · 6 analysis · 7 duality · 8 polar notation · 9 polar nuisances.

- Real DFT: N time samples ↔ `N/2+1` cosine amplitudes (Re) and `N/2+1`
  sine amplitudes (Im), k = 0…N/2. Im at k = 0 and k = N/2 is always zero.
- Frequency axis in four notations: index k, fraction `f = k/N` (0–0.5),
  `ω = 2πf` (0–π), Hz.
- Scaling quirk when synthesising from a real DFT: amplitudes = spectrum
  values ÷ `N/2`, except k = 0 and k = N/2 which are ÷ `N`; sine terms take a
  minus sign. Getting this wrong is the classic factor-of-two bug.
- Analysis by correlation with each basis function is fine for small N
  (≈ 32 or fewer); use the FFT beyond.
- Polar form: `mag = √(Re²+Im²)`, `phase = atan2(Im, Re)`. Phase is
  meaningless where magnitude is tiny, wraps at 2π, and shows ±π jumps from
  round-off. Compute in rectangular, convert for display only.

Relevance: conventions for any offline FFT work (wavetable building,
spectrum views). Not on the per-sample path.

### 9 — Applications of the DFT
<https://www.dspguide.com/ch9.htm> — 1 spectral analysis · 2 frequency
response of systems · 3 convolution via the frequency domain.

- Spectrum estimation: split into segments, window each, average the
  magnitudes; noise falls ∝ √(segment count).
- Resolution comes from the length of signal analysed. Zero-padding only
  interpolates the same curve.
- Windows trade main-lobe width for side-lobe leakage: rectangular
  (narrowest lobe, worst leakage) → Hamming → Blackman (widest lobe, lowest
  leakage). Flat-top for accurate amplitude readings.
- Frequency response = DFT of the impulse response; pad the impulse
  response for a smoother plot.
- Frequency-domain convolution: multiply spectra (in polar: magnitudes
  multiply, phases add). Both inputs must be padded to ≥ `N+M−1` or the
  result wraps (circular convolution).

Relevance: recipe for meters/analysers and for checking a filter's response
from its impulse response in tests.

### 10 — Fourier Transform Properties
<https://www.dspguide.com/ch10.htm> — 1 linearity · 2 characteristics of
the phase · 3 periodic nature of the DFT · 4 compression and expansion,
multirate · 5 multiplying signals (AM) · 6 the DTFT · 7 Parseval.

- Add spectra in rectangular form only.
- A delay of s samples leaves magnitude alone and adds linear phase
  `−2π·s·f`. Symmetric signal ⇒ linear (or zero) phase.
- Time reversal ↔ complex conjugate of the spectrum.
- The DFT treats both domains as periodic with period N: this is where
  circular wrap (time aliasing) comes from.
- Compressing in time expands in frequency and vice versa.
- Band-limited interpolation: zero-pad the spectrum, inverse-transform at
  the larger size.
- Multiplying in time = convolving in frequency. AM of a carrier by a
  modulator creates sidebands at `carrier ± modulator`.
- Parseval: energy is the same in both domains (mind the k = 0 and k = N/2
  terms in the real DFT).

Relevance: sideband arithmetic for ring-mod/AM/FM aliasing estimates; the
delay ↔ linear-phase rule behind comb, chorus and all-pass behaviour.

### 11 — Fourier Transform Pairs
<https://www.dspguide.com/ch11.htm> — 1 delta function pairs · 2 the sinc
function · 3 other pairs · 4 Gibbs effect · 5 harmonics · 6 chirp signals.

- Impulse ↔ flat spectrum; shifted impulse ↔ linear phase.
- Rectangle ↔ `sinc(a) = sin(πa)/(πa)` (special-case `a = 0`). An ideal
  low-pass is a rectangle in frequency, so its kernel is a sinc — the basis
  of ch 16.
- Triangle ↔ sinc²; Gaussian ↔ Gaussian (narrower in one domain = wider in
  the other).
- Gibbs: truncating the harmonics of a discontinuity leaves ≈ 9 % overshoot
  however many harmonics are kept; more harmonics only narrow the ringing.
- A periodic signal has energy only at integer multiples of its
  fundamental. Half-wave symmetry removes even harmonics. Any nonlinearity
  creates harmonics, and those above `fs/2` alias if the nonlinearity runs
  after sampling.
- Chirp: flat magnitude, quadratic phase. Its time-reversed twin compresses
  it back to an impulse.

Relevance: high. Explains why additive/IFFT wavetables ring (and why that is
correct), and why every waveshaper needs oversampling.

### 12 — The Fast Fourier Transform
<https://www.dspguide.com/ch12.htm> — 1 real DFT using the complex DFT ·
2 how the FFT works · 3 FFT programs · 4 speed and precision · 5 further
speed increases.

- Real signal through a complex FFT: load Re, zero Im; bins 0…N/2 are the
  real DFT. For the inverse, fill bins above N/2 by symmetry (Re even, Im
  odd) and expect Im ≈ 0 on output — a cheap self-check.
- Structure: bit-reversal reorder, then `log2 N` stages of `N/2`
  butterflies, in place. Cost ≈ `N·log2 N` against `N²` for correlation.
- Precompute the sine/cosine (twiddle) table; never call trig in the loop.
- The FFT also has less round-off than the direct DFT (fewer operations).
- Tests: forward-then-inverse returns the input; spectrum of a real signal
  is symmetric.
- Savings for real data: two real signals in one complex FFT (Re and Im),
  or an N-point real FFT from an N/2 complex one.

Relevance: any future spectral feature (analyser, convolution, IFFT
wavetables). In a worklet the table and scratch buffers are constructor
allocations.

### 13 — Continuous Signal Processing
<https://www.dspguide.com/ch13.htm> — 1 delta function · 2 convolution ·
3 Fourier transform · 4 Fourier series.

- Continuous twins of ch 6–8. A brief pulse acts through its area, not its
  shape.
- RC low-pass: impulse response is a one-sided exponential with
  `α = 1/RC`; cutoff `fc = α/2π`.
- Fourier series: a periodic waveform is DC + harmonics; a pulse train's
  harmonic amplitudes follow a sinc set by the duty cycle.

Relevance: low for code; the RC exponential is the analog model behind the
one-pole smoother of ch 19.

---

## Digital filters (ch 14–21) — the core for this repo

### 14 — Introduction to Digital Filters
<https://www.dspguide.com/ch14.htm> — 1 filter basics · 2 how information
is represented · 3 time-domain parameters · 4 frequency-domain parameters ·
5 high-pass, band-pass, band-reject · 6 classification.

- Impulse, step and frequency response each fully describe a linear filter.
  Step response = running sum of the impulse response.
- Time-domain quality: rise time (10 %–90 %), overshoot, phase linearity
  (symmetric edges). Frequency-domain quality: roll-off, passband ripple,
  stopband attenuation. A filter is good at one or the other, not both.
- Cutoff is a convention: −3 dB (0.707 amplitude) for analog-style and
  recursive designs, 0.5 amplitude for windowed-sinc. Know which one a
  number means.
- `dB = 20·log10(amplitude ratio)`; −3 dB = 0.707 amplitude = half power.
- **Spectral inversion** (low-pass → high-pass): negate the kernel, add 1 to
  the centre sample (`δ − h`). Needs a symmetric, odd-length kernel.
- **Spectral reversal**: negate every other sample; flips the response
  around 0.25, so `fc` becomes `0.5 − fc`.
- Band-reject = low-pass + high-pass kernels added (parallel). Band-pass =
  the two convolved (cascade).

Relevance: vocabulary for every filter spec; inversion/reversal are the
quick routes from a low-pass prototype to the other shapes.

### 15 — Moving Average Filters
<https://www.dspguide.com/ch15.htm> — 1 implementation by convolution ·
2 noise reduction vs step response · 3 frequency response · 4 relatives ·
5 recursive implementation.

- `y[n] = (1/M)·Σ` of M inputs. Random noise falls by `√M`, and for that
  noise reduction it keeps the sharpest possible step — optimal in the time
  domain.
- Its frequency response is a sinc: slow roll-off, poor stopband. A bad
  frequency-domain filter.
- Multiple passes: two = triangular kernel, four or more ≈ Gaussian, with a
  much better stopband.
- Recursive form: add the newest sample, subtract the oldest — two
  operations per sample for any M. The accumulator drifts in floating
  point; integers (or periodic recomputation) avoid it.

Relevance: meter averaging and box-car decimation. For param smoothing the
house uses one-poles (ch 19); the drift warning applies to any running-sum
state.

### 16 — Windowed-Sinc Filters
<https://www.dspguide.com/ch16.htm> — 1 strategy · 2 designing the filter ·
3 examples · 4 pushing it to the limit.

- Recipe: ideal sinc at cutoff `fc`, truncated to `M+1` points (M even),
  centred at `M/2`, multiplied by a window, normalised to unity DC gain.
- Kernel (Eq. 16-4), i = 0…M:
  `h[i] = sin(2π·fc·(i − M/2)) / (i − M/2) · w[i]`, with the centre sample
  `h[M/2] = 2π·fc` (both windows are exactly 1 there); then divide every
  sample by `Σh` for unity DC gain.
  Blackman (Eq. 16-2) `w[i] = 0.42 − 0.5·cos(2πi/M) + 0.08·cos(4πi/M)`;
  Hamming (Eq. 16-1) `w[i] = 0.54 − 0.46·cos(2πi/M)`;
  Hanning `w[i] = 0.5 − 0.5·cos(2πi/M)`.
- **Length rule (Eq. 16-3): `M ≈ 4 / BW`**, BW = transition width as a
  fraction of the sample rate, measured roughly from the 99 % to the 1 %
  point of the curve. An approximation used for both windows; Hamming rolls
  off about 20 % faster than Blackman for the same M. The roll-off shape
  does not depend on `fc`.
- Stopband attenuation: Blackman −74 dB (≈ 0.02 %, same passband ripple),
  Hamming −53 dB (≈ 0.2 %), Hanning −44 dB (0.63 %), Bartlett −25 dB
  (5.6 %), rectangular −21 dB (8.9 %, but ≈ 2.5× the roll-off of Blackman).
  Blackman is the default choice: a slow roll-off is easier to live with
  than a poor stopband.
- Cutoff is the half-amplitude point (not −3 dB), because the response is
  symmetric between passband and stopband — which is also what makes
  spectral inversion work.
- High-pass: normalise the low-pass kernel, negate every sample, add 1 to
  the centre sample. Band-pass between two edges, same M: the upper-edge
  low-pass kernel minus the lower-edge one (the book builds it as a
  band-reject, then inverts).
- Filtering twice doubles the dB attenuation (Blackman −74 → −148 dB), and
  the two passes merge into one kernel by convolving it with itself
  (101 points → 201). Past about −100 dB use doubles: float32 round-off from
  passband signals shows up in the stopband at −100 to −120 dB.
- Output is delayed by `M/2` samples. Use floating point: the small tail
  samples matter collectively.
- Linear phase, but the step response overshoots and rings on both sides.

Relevance: the design recipe for oversampling/decimation low-passes and
offline wavetable band-limiting. The `M ≈ 4/BW` rule prices a filter before
writing it.

### 17 — Custom Filters
<https://www.dspguide.com/ch17.htm> — 1 arbitrary frequency response ·
2 deconvolution · 3 optimal filters.

- Arbitrary response: write the wanted magnitude (and phase) on `N/2+1`
  points, inverse-FFT, rotate to centre, truncate to `M+1`, window, then FFT
  the result to verify what was actually built.
- Deconvolution = spectral division; it amplifies noise wherever the
  original response was small, so practical gains are modest.
- Optimal filters: moving average (time domain), matched filter (detection),
  Wiener (`gain = S²/(S²+N²)` per frequency).

Relevance: offline tools — baking a measured or drawn EQ curve into an FIR.

### 18 — FFT Convolution
<https://www.dspguide.com/ch18.htm> — 1 overlap-add method · 2 FFT
convolution · 3 speed improvements.

- Overlap-add: cut the input into segments, zero-pad each to the FFT size,
  FFT, multiply by the kernel's spectrum (computed once), inverse FFT, add
  the `M−1`-sample tail into the start of the next segment's output.
- FFT size ≥ segment length + kernel length − 1, rounded up to a power of
  two.
- Crossover against direct convolution: kernels of roughly 40–80 taps
  (≈ 60 as a rule). Longer kernels favour the FFT, and it also carries less
  round-off.

Relevance: any future convolution reverb or cabinet IR. A 128-frame quantum
means partitioned convolution with latency equal to the segment length.

### 19 — Recursive Filters
<https://www.dspguide.com/ch19.htm> — 1 the recursive method · 2 single-pole
filters · 3 narrow-band filters · 4 phase response · 5 using integers.

- Form: `y[n] = Σ a_k·x[n−k] + Σ b_k·y[n−k]` (see the naming trap at the
  top). Impulse responses are decaying exponentials and sinusoids.
- **Single-pole low-pass** (Eq. 19-2): `a0 = 1 − x`, `b1 = x`.
  **Single-pole high-pass** (Eq. 19-3): `a0 = (1+x)/2`, `a1 = −(1+x)/2`,
  `b1 = x`. Worked numbers: low-pass 0.15 / 0.85; high-pass
  0.93 / −0.93 / 0.86.
- Decay `x`, 0 < x < 1 (unstable above 1): from a time constant of `d`
  samples — the samples needed to fall to 36.8 %, the analogue of RC —
  **`x = exp(−1/d)`** (Eq. 19-4; x = 0.86 ↔ d = 6.63). From a −3 dB cutoff,
  `x = exp(−2π·fc)` (Eq. 19-5).
  Reader's check, not in the book: the −3 dB label only holds for small
  `fc`; at `fc = 0.25` the gain at the nominal cutoff is ≈ 0.78.
- The response is below float32 round-off after about 15–20 time constants
  — the practical length to truncate or pad by.
- Four single-pole stages folded into one (Eq. 19-6): `x = exp(−14.445·fc)`,
  `a0 = (1−x)⁴`, `b1 = 4x`, `b2 = −6x²`, `b3 = 4x³`, `b4 = −x⁴`.
  Comparable to the Blackman and Gaussian smoothers of ch 15 at a fraction
  of the cost; much better stopband, still a poor roll-off.
- Narrow band-pass (Eq. 19-7) and notch (Eq. 19-8) at centre `f`, bandwidth
  `BW` measured between the −3 dB (0.707) points; compute `R`, then `K`,
  then the coefficients:
  `R = 1 − 3·BW`, `K = (1 − 2R·cos(2πf) + R²) / (2 − 2·cos(2πf))`,
  feedback `b1 = 2R·cos(2πf)`, `b2 = −R²`;
  band-pass `a0 = 1−K`, `a1 = 2(K−R)·cos(2πf)`, `a2 = R² − K`;
  notch `a0 = K`, `a1 = −2K·cos(2πf)`, `a2 = K`.
  The band-pass is exactly `1 − notch`, and the notch has unity DC gain.
  Narrowest usable in float32 ≈ 0.0003 of the sample rate. The band-pass has
  wide skirts — run it two or three times for a cleaner peak.
- Keep any single recursion to about a dozen coefficients or fewer; beyond
  that it goes unstable (ch 20).
- Recursive filters have nonlinear phase. Filtering forward, then filtering
  the result backward with the same coefficients (Eq. 19-9), gives zero
  phase and the squared magnitude, at twice the cost. For block processing,
  overlap-add with each segment padded by 15–20 time constants.
- Integer implementations: write coefficients as fractions (0.15 ≈ 19/128)
  or use look-up tables — and first ask whether a moving average would do.

Relevance: this is the house ~10 ms one-pole smoother: at 48 kHz,
`d = 480` samples, `x = exp(−1/480)`. Also the tone/damping filters inside
delay and reverb feedback paths (where `flushDenormal` applies).

### 20 — Chebyshev Filters
<https://www.dspguide.com/ch20.htm> — 1 Chebyshev and Butterworth
responses · 2 designing the filter · 3 step response overshoot · 4 stability.

- Chebyshev type 1 buys roll-off with passband ripple; 0 % ripple is
  Butterworth. The book's default is **0.5 %** (≈ 0.044 dB): invisible on a
  plot, as accurate as the analog electronics around it, and already much
  steeper than Butterworth. Type 2 (stopband ripple) is not covered;
  elliptic is steeper still but needs a design package.
- Inputs to the design: low- or high-pass, cutoff, ripple 0–29 %, even pole
  count 2–20. The procedure is written out formula by formula under ch 33.
- Cutoff is the 0.707 (−3 dB) point. Reader's check on the tables: with
  ripple, that is −3 dB below the passband **peak**, while DC is normalised
  to 1 at the ripple minimum — so a rippled passband rises slightly above 1.
- Cutoffs near 0 or 0.5 roll off faster for the same pole count: two poles
  at `fc = 0.05` ≈ four poles at `fc = 0.25`.
- Step response overshoots 5–30 %, more with more poles (about 6 % for two
  poles, 17–23 % for six, read off the figure), with a small dependence on
  cutoff.
- **Stability**: the 6-pole, 0.5 %, `fc = 0.01` low-pass written as one
  recursion has `|b|` up to ≈ 19 and `a` ≈ 10⁻⁹–10⁻¹⁰. float32 round-off on
  the feedback terms is ≈ 10⁻⁶, a thousand times the input's contribution:
  the filter cannot work.
- **Float32 pole limits for a single recursion** (Table 20-3, approximate):

  | `fc` | 0.02 | 0.05 | 0.10 | 0.25 | 0.40 | 0.45 | 0.48 |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | max poles | 4 | 6 | 10 | 20 | 10 | 6 | 4 |

  Near the limit: more overshoot, worse stopband, more ripple; past it the
  output oscillates until it overflows.
- Remedies: (1) doubles throughout — including the coefficient calculation
  and π; (2) **run the filter as its separate two-pole stages** instead of
  the merged coefficient set. The book says the staged form is the more
  stable one.
- Test vectors, 0.5 % ripple, normalised (book convention, `a0 a1 a2 | b1
  b2`):
  low-pass 2-pole `fc = 0.1`:
  `0.06372802 0.1274560 0.06372802 | 1.194365 −0.4492774`;
  low-pass 2-pole `fc = 0.25`:
  `0.2858110 0.5716221 0.2858110 | 0.05423258 −0.1974768`;
  high-pass 2-pole `fc = 0.1`:
  `0.6362307 −1.272461 0.6362307 | 1.125379 −0.4195440`.
  Un-normalised single stages (Table 20-6): low-pass, 0 %, 4 poles, pair 1,
  `fc = 0.1`: `0.061885 0.123770 0.061885 | 1.048600 −0.296140`;
  high-pass, 10 %, 4 poles, pair 2, `fc = 0.1`:
  `0.922919 −1.845840 0.922919 | 1.446913 −0.836653`.
  **Checked**: the ch 33 formulas as written in this file, run in a script
  on 2026-12-29, reproduce all five to six or seven digits.
- A high-pass at `fc` is the low-pass at `0.5 − fc` with the signs of the
  odd-index `a` and `b` flipped.

Relevance: why `dsp/filter.h` and the mixer EQ are biquad cascades, and why
low cutoffs (sub-100 Hz at 48 kHz is `fc ≈ 0.002`) are the precision-hungry
corner.

### 21 — Filter Comparison
<https://www.dspguide.com/ch21.htm> — 1 analog vs digital · 2 windowed-sinc
vs Chebyshev · 3 moving average vs single pole.

- Analog vs digital: digital wins flatness, roll-off, stopband and phase
  symmetry; analog wins speed and dynamic range.
- Windowed-sinc vs Chebyshev: the FIR has the better stopband and linear
  phase, and can be pushed far past the IIR's precision ceiling; the IIR is
  roughly ten times cheaper for a comparable job, more so near 0 and 0.5.
- Moving average vs single pole: similar frequency behaviour; the moving
  average gives a straight-ramp step and is fastest in recursive form, the
  single pole is the easier one to write and retune.

Relevance: confirms the split — IIR biquads/one-poles on the per-sample
path, FIR for oversampling and offline work.

---

## Applications (ch 22–29)

### 22 — Audio Processing
<https://www.dspguide.com/ch22.htm> — 1 human hearing · 2 timbre · 3 sound
quality vs data rate · 4 high-fidelity audio · 5 companding · 6 speech
synthesis and recognition · 7 nonlinear audio processing.

- Hearing: ≈ 120 dB range; ≈ 1 dB (≈ 12 % amplitude) is the smallest
  loudness step; 20 Hz–20 kHz, most sensitive 1–4 kHz. Perceived loudness
  ∝ roughly the cube root of power. Pitch discrimination ≈ 0.3 % at 3 kHz,
  ≈ 3 % at 100 Hz.
- Timbre of a steady tone is set by harmonic amplitudes; the ear is nearly
  deaf to their relative phase. Pitch perception is logarithmic.
- Rates: CD 44.1 kHz × 16 bit ≈ 706 kbit/s per channel; telephone speech
  8 kHz × 8 bit companded = 64 kbit/s; LPC speech 2–6 kbit/s.
- CD playback oversamples 4× by zero-stuffing then digital filtering, so a
  gentle (Bessel) analog filter is enough.
- Companding: μ-law (μ = 255) and A-law give 8 bits the range of 12 linear
  bits, as 16 piecewise-linear segments (1 sign, 3 segment, 4 step bits).
- Speech: source–filter model — pulse train (voiced) or noise (fricative)
  through formant resonances; LPC sends about a dozen bytes per 25 ms frame.
- Nonlinear processing: time-varying Wiener-style spectral gain on
  overlapping windowed segments; homomorphic processing (log to turn
  products into sums, cepstrum). Taking a log creates harmonics — oversample
  heavily first.

Relevance: backs "velocity is perceptual" and exponential pitch; the 1 dB
step sizes fader and knob resolution; source–filter is the model behind any
formant/vowel feature.

### 23 — Image Formation and Display
<https://www.dspguide.com/ch23.htm> — landing page only. Relevance: low.

### 24 — Linear Image Processing
<https://www.dspguide.com/ch24.htm> — landing page only. 2-D convolution,
separable kernels, FFT convolution. Relevance: low.

### 25 — Special Imaging Techniques
<https://www.dspguide.com/ch25.htm> — landing page only. Resolution, SNR,
morphology, tomography. Relevance: low.

### 26 — Neural Networks (and more!)
<https://www.dspguide.com/ch26.htm> — only section 6 read:
<https://www.dspguide.com/ch26/6.htm> (recursive filter design).

- Iterative IIR design: start from the identity filter, measure the
  squared error between the filter's FFT magnitude and the target, estimate
  each coefficient's gradient by perturbing it, step downhill, shrink the
  step whenever the error rises.
- Magnitude only: phase is uncontrolled and stability is not guaranteed —
  check the poles.

Relevance: medium, offline — fitting an odd EQ or body curve to a small
recursive filter.

### 27 — Data Compression
<https://www.dspguide.com/ch27.htm> — sections 1 and 4 read.

- Lossless vs lossy. Delta encoding stores sample-to-sample differences,
  which are small and entropy-code well; LPC generalises it by predicting
  from several past samples.

Relevance: low; only if stored sample data ever needs shrinking.

### 28 — Digital Signal Processors
<https://www.dspguide.com/ch28.htm> — 1 how DSPs differ · 2 circular
buffering · 3 architecture · 4 fixed vs floating point · 5 C vs assembly ·
6 speed · 7 market.

- DSP work is dominated by multiply-accumulate at a guaranteed sample rate,
  not by throughput on average.
- Circular buffer = start, length, step, moving pointer: the real-time FIR
  and delay-line structure (power-of-two length turns the wrap into a mask).
- Fixed point has a quantization floor tied to full scale; floating point's
  error scales with the signal, at the cost of denormals and uneven spacing.
- FFT convolution overtakes direct at about 60 taps on that hardware too.

Relevance: delay lines, FDN and oversampler state are circular buffers; the
rest is hardware history.

### 29 — Getting Started with DSPs
<https://www.dspguide.com/ch29.htm> — landing page only (SHARC eval kit).
Relevance: low.

---

## Complex techniques (ch 30–34)

The HTML sections of chapters 30–33 read "Available Soon!", so these four
were read from the PDFs (every page, formulas taken from the page images).

### 30 — Complex Numbers
<https://www.dspguide.com/CH30.PDF> (16 pages) — 1 the complex number
system · 2 polar notation · 3 using complex numbers by substitution ·
4 complex representation of sinusoids · 5 complex representation of
systems · 6 electrical circuit analysis.

- `a + jb`, `j = √−1`; conjugate `a − jb`. Algebra: treat `j` as a constant
  and replace `j²` by −1.
  `(a+jb)(c+jd) = (ac − bd) + j(bc + ad)`;
  `(a+jb)/(c+jd) = [(ac + bd) + j(bc − ad)] / (c² + d²)`.
- Polar: `M = √(Re² + Im²)`, `θ = arctan(Im/Re)`; `Re = M·cos θ`,
  `Im = M·sin θ`. Bare `arctan` picks the wrong quadrant when `Re < 0` and
  divides by zero at `Re = 0` — use `atan2(Im, Re)` in code.
- Euler: `e^{jx} = cos x + j·sin x`, so `a + jb = M·e^{jθ}`. Multiply in
  polar (magnitudes multiply, angles add); add in rectangular.
- "Substitution" = parking two real quantities in Re and Im. It is only
  valid where complex arithmetic mirrors the physics (2-D vectors: yes;
  unrelated pairs: no).
- **Phasor rule (rectangular)**: `A·cos(ωt) + B·sin(ωt) ↔ a + jb` with
  `a = A`, `b = −B`. Cosine amplitude is the real part; the **negated** sine
  amplitude is the imaginary part. The sign is chosen to agree with the
  complex Fourier transform.
- Our reader's check: that rule gives `M·cos(ωt + φ) ↔ M·e^{+jφ}`, while
  the chapter's polar statement (`θ = −φ`) and the polar labels of its
  worked figure are the conjugate of that. Use the rectangular rule; it
  matches `Re{P·e^{jωt}}` and FFT bin phases.
- Phasors are valid for one shared frequency and linear operations only:
  adding phasors adds sinusoids; multiplying two signal phasors means
  nothing.
- **A linear system is a complex gain**: output phasor = input phasor ×
  system phasor. Magnitude = amplitude ratio, angle = phase shift
  (`φ_out − φ_in` in the standard convention). The Re and Im of that gain
  are not separate "cosine gain" and "sine gain".
- Circuits: `V = I·Z` with `Z = R`, `jωL`, `−j/(ωC)`; impedances combine
  like resistors. The RLC notch (series R, output across L + C) nulls at
  `ω = 1/√(LC)` with a ±π/2 phase flip across it — chapter 32 revisits it
  with poles and zeros.

Relevance: a biquad's frequency response is exactly this complex gain
evaluated at `e^{jω}`; cascaded stages multiply. The sign convention is the
thing to get right when reading phase out of an FFT.

### 31 — The Complex Fourier Transform
<https://www.dspguide.com/CH31.PDF> (14 pages) — 1 the real DFT ·
2 mathematical equivalence · 3 the complex DFT · 4 the family of Fourier
transforms · 5 why the complex Fourier transform is used.

- Real DFT in the book's scaling, k = 0…N/2:
  `ReX[k] = (2/N)·Σ x[n]·cos(2πkn/N)`,
  `ImX[k] = −(2/N)·Σ x[n]·sin(2πkn/N)`.
  Its three flaws: complex numbers only by substitution, no negative
  frequencies, and `ReX[0]` / `ReX[N/2]` needing to be halved.
- Bridge: `cos x = (e^{jx} + e^{−jx})/2`, `sin x = (e^{jx} − e^{−jx})/(2j)`
  — every real sinusoid is half a positive-frequency exponential plus half
  a negative-frequency one.
- **Complex DFT** (both arrays complex, n and k = 0…N−1):
  forward `X[k] = (1/N)·Σ x[n]·e^{−j2πkn/N}`;
  inverse `x[n] = Σ X[k]·e^{+j2πkn/N}`.
  The book puts `1/N` on the forward transform. Most FFT libraries leave
  the forward unscaled and put `1/N` on the inverse (gk) — divide by N to
  match the book's amplitudes.
- Bin layout: k = 0…N/2 are positive frequencies; k above N/2 is frequency
  `k − N` (negative). Bins 0 (DC) and N/2 (Nyquist) have no mirror partner.
- **Factor of two**: a unit cosine is 1 in the real DFT and ½ at `+f` plus
  ½ at `−f` in the complex DFT. Single-sided amplitude = 2 × the complex
  bin, except DC and Nyquist — which is the real DFT's "halve the ends"
  rule seen from the other side.
- Sign: a positive `ImX` at a positive frequency is a **negative** sine.
  Mandatory in the complex DFT, merely conventional in the real one.
- Symmetry: a real signal has an even real part and an odd imaginary part
  (`X[−k] = X*[k]`). This is what lets two real signals share one complex
  FFT (ch 12).
- The family (discrete in one domain ⇔ periodic in the other), with
  analysis scale factors: DFT `1/N`; DTFT `1/2π` (sum over n, ω from 0 to
  2π); Fourier series `1/T` (integral over one period, harmonics k);
  Fourier transform `1/2π` (integral over all time). The real forms use
  double those factors and a minus sign on the sine analysis.
- Why bother: compact equations, symmetric analysis/synthesis, negative
  frequencies built in, and it is the stepping stone to Laplace and z.

Relevance: any FFT code works on this form. Needed facts: bins above N/2
are the conjugate mirror for real audio, ×2 for single-sided amplitudes
except DC and Nyquist, and where the `1/N` sits in the library used.

### 32 — The Laplace Transform
<https://www.dspguide.com/CH32.PDF> (24 pages) — 1 nature of the s-domain ·
2 strategy of the Laplace transform · 3 analysis of electric circuits ·
4 importance of poles and zeros · 5 filter design in the s-domain.

- Scope: continuous systems described by linear differential equations.
  Their impulse responses are sums of exponentials and decaying sinusoids,
  which is exactly what the transform is built to probe.
- `s = σ + jω`: σ is exponential rate, ω is frequency in rad/s.
  `X(s) = ∫ x(t)·e^(−st) dt` — equivalently, weight the signal by
  `e^(−σt)` and take its Fourier transform. **The `jω` axis (σ = 0) is the
  Fourier transform**, i.e. the frequency response.
- A **pole** is a point where the probing waveform grows exactly as fast as
  the impulse response decays; a **zero** is where the product integrates to
  nothing.
- A pole pair at `σp ± jωp` means the impulse response contains a sinusoid
  at `ωp` with envelope `e^(σp·t)`: further left = faster decay (time
  constant `1/|σp|`), closer to the `jω` axis = longer ring and a taller
  peak, on the real axis = no oscillation.
- **Stability**: all poles in the left half-plane. Poles on the `jω` axis =
  an oscillator; right half-plane = unbounded growth.
- Circuit method: impedances `R`, `sL`, `1/(sC)`; solve with voltage-divider
  algebra for `H(s) = Vout/Vin`; write it as a ratio of polynomials; factor
  into `(s−z1)(s−z2)… / ((s−p1)(s−p2)…)`.
- Pole count = number of independent energy-storing parts (L and C);
  zeros ≤ poles.
- Only quadratics factor in closed form, so filters are designed as
  **cascades of second-order stages (biquads)**, plus one first-order stage
  for an odd order. A limit of the maths, not of the hardware.
- Reading the response off the plot: at any point,
  `|H| = (product of distances to the zeros) / (product of distances to
  the poles)`. Walk up the `jω` axis: a zero on the axis is a total null, a
  nearby pole is a peak, and far from a pole–zero pair they cancel to ≈ 1.
- RLC notch example: `H(s) = (L·s² + 1/C) / (L·s² + R·s + 1/C)`. Zeros at
  `±j/√(LC)` (on the axis, so the null is complete); poles at
  `[−R ± √(R² − 4L/C)] / (2L)`. **Notch width = pole-to-zero distance** —
  the same rule as the digital notch in ch 19 and 33.
- Sallen-Key two-pole low-pass (equal R, equal C, amplifier gain `A`):
  poles at `σ = (A − 3)/(2RC)`, `ω = ±√(−A² + 6A − 5)/(2RC)` — always on a
  circle of radius `1/RC`, so `fc = 1/(2π·RC)` and the gain alone sets the
  damping. `A = 1`: two real poles, soft knee. `A = 1.586`: poles at 45°,
  Butterworth. `A = 2.5`: peaked. `A = 3`: poles on the axis,
  self-oscillation. Above 3: unstable.
  (Derived, not printed in the chapter: stage `Q = 1/(3 − A)`.)
- Low-pass → high-pass: replace `s` by `1/s`; in a Sallen-Key stage that is
  swapping the resistors and capacitors, which adds two zeros at the origin.
- Families by pole geometry: Butterworth = equally spaced on a circle
  (maximally flat); Chebyshev = the circle squashed to an ellipse (ripple
  for a sharper knee; each stage needs its own R and C); elliptic = adds
  zeros on the `jω` axis just above cutoff (sharpest, ripple in both bands).
- Not in this chapter: the per-stage design tables (Butterworth, Chebyshev,
  Bessel values for 2–8 poles), Bessel itself and the overshoot comparison
  are in **chapter 3** ("Analog Filters for Data Conversion"), whose tables
  are images on the site. The Butterworth and Chebyshev pole-position
  formulas are in ch 33 (design steps 1 and 2).

Relevance: the vocabulary behind every analog-modelled synth filter.
Resonance is how close a pole pair sits to the `jω` axis and
self-oscillation is the pair reaching it; ch 33 carries the same picture to
the unit circle.

### 33 — The z-Transform
<https://www.dspguide.com/CH33.PDF> (26 pages) — 1 nature of the z-domain ·
2 analysis of recursive systems · 3 cascade and parallel stages · 4 spectral
inversion · 5 gain changes · 6 Chebyshev-Butterworth filter design · 7 the
best and worst of DSP.

All formulas are in the **book's convention** (feed-forward `a`, feedback
`b`, feedback added). To reach the RBJ / Web Audio convention:
`b_k(RBJ) = a_k(book)`, `a_k(RBJ) = −b_k(book)`. The chapter itself warns
that a table found elsewhere has an even chance of the opposite feedback
sign, and that the wrong sign gives a wildly unstable filter.

**The z-plane**

- `X(z) = Σ x[n]·z^(−n)`, `z = r·e^(jω)`. It is the s-plane in polar form:
  radius = decay (`σ = ln r`), angle = frequency.
- The `jω` axis becomes the **unit circle**; the left half-plane becomes its
  inside. DC is `z = 1`; frequency runs counter-clockwise, `ω = 2πf` for
  f = 0…0.5; Nyquist is `z = −1`. Real systems have conjugate-pair poles and
  zeros.
- **Stability: every pole inside the unit circle.**

**Coefficients ↔ poles and zeros**

- `H(z) = (a0 + a1·z⁻¹ + a2·z⁻² + …) / (1 − b1·z⁻¹ − b2·z⁻² − …)` — the
  `b`s enter the denominator negated. Biquad in positive powers:
  `(a0·z² + a1·z + a2) / (z² − b1·z − b2)`.
- **Biquad from a zero pair at (`r0`, `±ω0`) and a pole pair at
  (`rp`, `±ωp`)**:
  `a0 = 1`, `a1 = −2·r0·cos ω0`, `a2 = r0²`,
  `b1 = 2·rp·cos ωp`, `b2 = −rp²`.
- Reverse (derived, not printed): a complex pole pair exists when
  `b1² + 4·b2 < 0`; then `rp = √(−b2)`, `ωp = acos(b1 / (2·rp))`, stable
  when `−b2 < 1`.
- Worked notch: zeros at radius 1.00 and poles at radius 0.90, both at
  angle π/4 (f = 0.125) →
  `a = 1.000, −1.414, 1.000`; `b1 = 1.273`, `b2 = −0.810`.
  Pole-to-zero distance sets the notch width. Un-normalised DC gain ≈ 1.09.
- Getting the frequency response: evaluate `H` on the unit circle
  (`z = e^(jω)`), or — the only way that sees round-off — run an impulse
  through the implemented recursion and FFT it. Check by doubling the
  length: if the two responses agree, truncation is not fooling you.

**Combining stages** (stage 1 lower-case, stage 2 upper-case)

- Cascade (transfer functions multiply):
  `a0' = a0·A0`, `a1' = a0·A1 + a1·A0`, `a2' = a0·A2 + a1·A1 + a2·A0`,
  `a3' = a1·A2 + a2·A1`, `a4' = a2·A2`;
  `b1' = b1 + B1`, `b2' = b2 + B2 − b1·B1`, `b3' = −b1·B2 − b2·B1`,
  `b4' = −b2·B2`.
- Parallel (transfer functions add): same denominator; numerator = each
  stage's numerator × the other's denominator, summed.
- General method: turn each `b` set into a polynomial (negate, put 1 at
  index 0), convolve polynomials, convert back.
- Low-pass cascaded with high-pass = band-pass; in parallel = band-reject.
- The chapter always collapses to one coefficient set, for the algebra. For
  running code keep the stages separate — ch 20 is why.

**Spectral inversion and gain**

- Inversion (`output = input − filtered`): `b`s unchanged, `a0' = 1 − a0`,
  `a_k' = −a_k − b_k` for k ≥ 1. **Rated poor for recursive filters**:
  subtraction only cancels when phases match, and IIR phase is not linear
  (an inverted 6-pole Butterworth low-pass is unusable as a high-pass). It
  works for symmetric FIR kernels (ch 14).
- **DC gain** `G = Σa / (1 − Σb)`.
  **Gain at Nyquist**: same with coefficient k weighted by `(−1)^k`, i.e.
  `(a0 − a1 + a2 − …) / (1 − (−b1 + b2 − b3 + …))`.
- Normalise by dividing every `a` by `G` (DC for a low-pass, Nyquist for a
  high-pass); never touch the `b`s to change gain.

**Chebyshev–Butterworth design, per pole pair p = 1 … NP/2**

Inputs: cutoff `FC` (0–0.5), low- or high-pass, percent ripple `PR` (0 =
Butterworth, up to 29), even pole count `NP` (2–20).

1. Butterworth prototype pole on the unit circle of the s-plane:
   `σ = −cos(π/(2·NP) + (p−1)·π/NP)`, `ω = sin(π/(2·NP) + (p−1)·π/NP)`.
2. Chebyshev only (`PR > 0`) — squash the circle to an ellipse:
   `ε = √((100/(100−PR))² − 1)`, `v = asinh(1/ε)/NP`,
   `k = cosh(acosh(1/ε)/NP)`, then `σ ← σ·sinh(v)/k`, `ω ← ω·cosh(v)/k`.
3. Bilinear transform `s → 2(1 − z⁻¹) / (T(1 + z⁻¹))` with
   `T = 2·tan(1/2)`; let `M = σ² + ω²`, `D = 4 − 4σT + M·T²`:
   `a0 = T²/D`, `a1 = 2T²/D`, `a2 = T²/D`,
   `b1 = (8 − 2M·T²)/D`, `b2 = (−4 − 4σT − M·T²)/D`.
   This is a low-pass with cutoff at 1 rad/sample and a double zero at
   Nyquist.
4. Move the cutoff to `W = 2π·FC` with an all-pass substitution:
   - low-pass: `K = sin(1/2 − W/2) / sin(1/2 + W/2)`
   - high-pass: `K = −cos(W/2 + 1/2) / cos(W/2 − 1/2)`

   With `D = 1 + b1·K − b2·K²`:
   `a0' = (a0 − a1·K + a2·K²)/D`,
   `a1' = (−2·a0·K + a1 + a1·K² − 2·a2·K)/D`,
   `a2' = (a0·K² − a1·K + a2)/D`,
   `b1' = (2K + b1 + b1·K² − 2·b2·K)/D`,
   `b2' = (−K² − b1·K + b2)/D`.
   For the high-pass, then negate `a1'` and `b1'`.
5. Normalise the gain (DC for low-pass, Nyquist for high-pass).

- The book's program convolves every stage into one long recursion and
  normalises at the end. To get a cascade instead, stop after step 4 and
  normalise each biquad on its own (with ripple, per-stage gains are not 1
  until you do).
- Steps 1–5 as written here reproduce the book's printed coefficients
  (test vectors under ch 20).
- The chapter's closing argument: this procedure is DSP at its most elegant
  and its most intricate at once — most users should treat it as a tool.

Reader's notes on the source: p. 608 once writes `σ = −ln r` and
`z = r·e^(−jω)`; the displayed definitions (used above) are `σ = ln r` and
`z = r·e^(jω)`.

Relevance: the algebra behind every biquad in `dsp/filter.h` and the mixer
EQ — radius/angle to coefficients, the two gain formulas for unit tests,
and a complete Butterworth/Chebyshev designer. The inversion warning is why
a high-pass is designed, never made by subtracting a recursive low-pass
from the dry signal.

### 34 — Explaining Benford's Law
<https://www.dspguide.com/ch34.htm> — landing page only. Relevance: low.
