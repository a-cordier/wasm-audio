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
#pragma once

#include <array>
#include <cmath>

namespace wasm_audio {

// The shared half-band FIR: N = 31, linear phase, unity DC gain, an exact zero
// at the 2x Nyquist. The centre tap is 0.5 and every other even-offset tap is
// zero, so only the 16 taps at odd offsets (±1, ±3 ... ±15) are ever evaluated,
// 8 multiplies by symmetry.
//
// Recipe: Parks-McClellan (Remez exchange) on
//   H(w) = 0.5 + 2 * sum(taps[i] * cos((2i + 1) * w)),  w at the 2x rate,
// equiripple around 1 from 0 to 0.42 x the base rate (w = 0.42 pi), with
// 2 * sum(taps) held at 0.5. A half-band mirrors its passband error into its
// stopband, so ripple and depth are ONE number: ±0.036 dB up to 0.42, -47.7 dB
// from 0.58 x the base rate up. 31 is the shortest N = 4k + 3 whose ripple
// stays under ±0.05 dB over that band (27 gives ±0.064, 23 ±0.115).
//
// Mirrored BY HAND in instruments/beatnik/beatnik-processor.js and
// devices/tape/tape-processor.js: change them here, change them there.
namespace HalfBand {
	constexpr int LENGTH = 31;
	// Taps at offsets ±1, ±3, ±5 ... from the centre.
	constexpr int PAIRS = (LENGTH + 1) / 4;
	constexpr float centre = 0.5f;
	constexpr float taps[PAIRS] = {
		0.316525837f,
		-0.0999303378f,
		0.0543916031f,
		-0.0326654286f,
		0.0206931645f,
		-0.0120864610f,
		0.00730537390f,
		-0.00423375073f,
	};

	// Delays in base-rate samples, both exact integers.
	// Decimator alone, counted from the FIRST of a frame's two 2x samples.
	constexpr int DECIMATOR_DELAY = (LENGTH - 3) / 4;
	// Oversampler2x, up and down.
	constexpr int ROUND_TRIP_DELAY = (LENGTH - 1) / 2;

	// The last SIZE samples of a stream, newest at [0], contiguous: every write
	// lands twice, SIZE apart, so a read never wraps and nothing is shifted.
	class History {
		public:
		static constexpr int SIZE = 2 * PAIRS;

		void push(float sample) {
			head = (head == 0 ? SIZE : head) - 1;
			buffer[head] = sample;
			buffer[head + SIZE] = sample;
		}

		float operator[](int age) const {
			return buffer[head + age];
		}

		// The odd-offset taps over the whole history.
		float convolve() const {
			const float *x = buffer.data() + head;
			float sum = 0.0f;
			for (int i = 0; i < PAIRS; ++i) {
				sum += taps[i] * (x[PAIRS - 1 - i] + x[PAIRS + i]);
			}
			return sum;
		}

		void reset() {
			buffer.fill(0.0f);
			head = 0;
		}

		private:
		std::array<float, 2 * SIZE> buffer{};
		int head = 0;
	};
} // namespace HalfBand

// Decimator for a signal already generated at 2x the target rate.
// Feed it the two 2x-rate samples belonging to one output frame; it filters
// away everything above the target Nyquist and returns a single sample,
// HalfBand::DECIMATOR_DELAY frames behind `first`.
class HalfBandDecimator {
	public:
	// Polyphase: the odd-offset taps only ever meet the `second` samples, and
	// the centre tap a `first` one.
	float decimate(float first, float second) {
		firsts.push(first);
		seconds.push(second);
		return seconds.convolve() + HalfBand::centre * firsts[HalfBand::DECIMATOR_DELAY];
	}

	void reset() {
		firsts.reset();
		seconds.reset();
	}

	private:
	HalfBand::History firsts;
	HalfBand::History seconds;
};

// 2x oversampling wrapper for a processing callback that transforms an input
// sample. The callback runs twice per input sample at 2x rate.
// Typical use: oversample a saturating filter stage to reduce aliasing.
// The output is HalfBand::ROUND_TRIP_DELAY samples behind the input: a dry
// signal mixed with it has to wait as long, and dry() is that signal.
//
// A stage that is skipped while its knob sits at 0 calls bypass() instead of
// process(), and lets an OversamplerFade say which: see there.
//
// For sources that synthesise directly at 2x (oscillators doing ring
// modulation, hard sync or phase modulation) use HalfBandDecimator directly —
// there is nothing to interpolate.
class Oversampler2x {
	public:
	template<typename ProcessFn>
	float process(float input, ProcessFn fn) {
		// Half-band interpolation by 2, in polyphase form: the input samples
		// themselves are one phase (a pure delay), the taps give the points
		// halfway between them. The input sample goes FIRST, onto the
		// decimator's centre tap, which makes the round trip a whole number
		// of samples; the other way round it is half a sample short of one.
		history.push(input);
		float onSample = history[HalfBand::PAIRS];
		float halfway = 2.0f * history.convolve();

		float first = fn(onSample);
		float second = fn(halfway);

		return decimator.decimate(first, second);
	}

	// The input of the last process() or bypass(), as late as its output. The
	// interpolator's history is exactly that long, so it is its own delay line.
	float dry() const {
		return history[HalfBand::ROUND_TRIP_DELAY];
	}

	// The stage skipped: the input, late, for the price of the delay.
	float bypass(float input) {
		history.push(input);
		return dry();
	}

	void reset() {
		history.reset();
		decimator.reset();
	}

	private:
	static_assert(HalfBand::ROUND_TRIP_DELAY == HalfBand::History::SIZE - 1);
	HalfBand::History history;
	HalfBandDecimator decimator;
};

// Takes an oversampled stage in and out as its knob crosses 0 under a held
// sound. Dry and wet come out equally late, so the two crossfade (~5 ms) in
// place of a jump; at rest at 0 the stage is skipped. Switched on, the
// decimator still holds what it last saw, or nothing: the fade waits the few
// frames it takes to fill, or the wet would drop out under it.
class OversamplerFade {
	public:
	explicit OversamplerFade(float sampleRate) :
		alpha(1.f - std::exp(-1.f / (0.005f * sampleRate))) {}

	// Fresh voice: the next step() starts where the knob is, so an attack is
	// never half-processed for the length of the crossfade.
	void reset() {
		snap = true;
	}

	// One frame on. True: process() and mix by level(). False: bypass().
	bool step(bool on) {
		if (snap) {
			snap = false;
			blend = on ? 1.f : 0.f;
			filled = on ? HalfBand::History::SIZE : 0;
		} else if (!on && blend < 1e-4f) {
			blend = 0.f;
			filled = 0;
		} else if (filled < HalfBand::History::SIZE) {
			++filled;
		} else {
			blend += alpha * ((on ? 1.f : 0.f) - blend);
		}
		return on || blend > 0.f;
	}

	// The wet share, 0..1.
	float level() const {
		return blend;
	}

	private:
	float alpha;
	float blend = 0.f;
	int filled = 0;
	bool snap = true;
};

} // namespace wasm_audio
