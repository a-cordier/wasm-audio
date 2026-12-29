# DSP references — digests

Distilled notes on two external DSP sources, kept here so a session can look
a technique up without re-reading the web. They are **notes, not mirrors**:
own-words summaries with a link per chapter or entry. Open the link for the
full text, figures and code.

| File | Source | Coverage |
| --- | --- | --- |
| [dspguide.md](dspguide.md) | *The Scientist and Engineer's Guide to DSP*, Steven W. Smith — <https://www.dspguide.com> | 34 chapters; depth follows audio relevance |
| [musicdsp-synthesis.md](musicdsp-synthesis.md) | musicdsp.org archive, Synthesis section — <https://www.musicdsp.org/en/latest/Synthesis/index.html> | all 57 entries, with comment-thread corrections and a verdict each |

Read on 2026-12-29 from the HTML pages. Conventions used in both files:

- dspguide prints its equations and tables as images on the HTML pages.
  Every formula in `dspguide.md` for chapters 16, 19, 20 and 30–33 was
  checked against the chapter PDFs (page images), and the chapter 33 design
  procedure was run in a script against the book's printed coefficients
  (test vectors under chapter 20). No unverified (†) values remain.
- "(gk)" marks a remark from general knowledge, not from the source.
  "Reader's check" marks our own arithmetic on top of what is printed.
- "House" means this repo's standards in `CLAUDE.md` (DSP — house standards)
  and `docs/dsp-audit.md`. Where a source disagrees with the house, the house
  wins; the note says so.

## Known gaps

- dspguide chapters 30–33 (complex numbers, complex Fourier, Laplace,
  z-transform) have no HTML text ("Available Soon!"); they were read in
  full from the PDFs (`https://www.dspguide.com/CH30.PDF` … `CH33.PDF`).
- Other dspguide chapters were read from the HTML text only, so their
  image-only equations are described in words, not transcribed (the real
  DFT equations of ch 8, Parseval in ch 10, the convolution integral of
  ch 13). Chapter 3's analog filter design tables (Butterworth, Chebyshev,
  Bessel stage values) and the full coefficient tables of chapter 20 are
  not transcribed. Any chapter's PDF is at `https://www.dspguide.com/CHnn.PDF`.
- dspguide chapters 23–25, 29, 34 (imaging, DSP eval kits, Benford):
  landing pages only. Chapter 26 sections 1–5 (neural networks) and chapter
  27 sections 2, 3, 5–7 (RLE, Huffman, LZW, JPEG, MPEG): not read.
- musicdsp linked downloads (zips, PDFs, `.txt`/`.cpp` attachments) were not
  read, with one exception (entry 3's text file). The two RBJ wavetable
  entries and PADsynth are pointer pages: their substance lives in those
  links.

## Where to look, by house concern

| Concern | Open |
| --- | --- |
| One-pole param smoothing, time constants | dspguide ch 19; ch 15 for the moving-average alternative |
| Biquad cascades, why not one high-order section | dspguide ch 20 (stability), ch 33 (pole/zero ↔ coefficients, gain formulas); musicdsp "Butterworth" |
| Designing a Butterworth / Chebyshev low- or high-pass from scratch | dspguide ch 33 (full procedure), ch 32 (analog prototype, Sallen-Key) |
| FFT bin layout, scaling and phase sign | dspguide ch 31, ch 8, ch 12 |
| Oversampling / half-band / anti-alias FIR design | dspguide ch 16 (windowed-sinc), ch 3 (multirate), ch 21 (FIR vs IIR) |
| Band-limited oscillators beyond polyBLEP (hard sync, wavetables) | musicdsp minBLEP entries, DSF/BLIT entries, mip-table entries; dspguide ch 11 (Gibbs, harmonics) |
| Wavetable band-limiting by IFFT | dspguide ch 8, 12; musicdsp "Arbitary shaped band-limited…" comments |
| Convolution reverb / long kernels | dspguide ch 6, 9, 18 |
| Cheap sines for LFOs and additive banks | musicdsp sine entries (coupled form, recursive, polynomial) |
| Noise sources (white, Gaussian, pink) | musicdsp noise entries; dspguide ch 2 |
| Envelopes (exponential, parabolic) | musicdsp envelope entries |
| Drift / random modulation | musicdsp "Drift generator", "Smooth random LFO", Rossler/Lorenz |
| FM vs PM operator design | musicdsp "Phase modulation Vs. Frequency modulation II" |
| Float precision, denormals, accumulator drift | dspguide ch 4, 15 (recursive drift), 20, 28 |
| Hearing limits, dB, companding | dspguide ch 14 (dB), ch 22 |
