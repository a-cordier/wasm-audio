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

#include "constants.h"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace wasm_audio {
namespace Oscillator {
	namespace SineTable {
		static constexpr int SIZE = 2048;
		static constexpr float INDEX_SCALE = SIZE / Constants::twoPi;
		static float table[SIZE + 1];
		static bool initialized = false;

		static void init() {
			if (initialized) return;
			for (int i = 0; i < SIZE; ++i)
				table[i] = std::sin(Constants::twoPi * i / SIZE);
			table[SIZE] = table[0];
			initialized = true;
		}

		static float lookup(float phase) {
			float index = phase * INDEX_SCALE;
			int i0 = static_cast<int>(index);
			float frac = index - i0;
			// Float rounding can hand wrapPhase's callers a phase of exactly
			// twoPi, making i0 == SIZE and table[i0 + 1] a one-past-end read.
			i0 &= SIZE - 1;
			return table[i0] + frac * (table[i0 + 1] - table[i0]);
		}
	} // namespace SineTable

	enum class Mode {
		SAW,
		SINE,
		SQUARE,
		TRIANGLE,
		NOISE,
	};

	class Kernel {
		public:
		Kernel(float sampleRate) :
			sampleRate(sampleRate) { SineTable::init(); }

		float nextSample(float frequency) {
			return nextSample(frequency, 0.f);
		}

		// phaseOffset is in radians and is applied to the waveform lookup only:
		// it never accumulates into the running phase, which is what makes this
		// phase modulation rather than frequency modulation.
		float nextSample(float frequency, float phaseOffset) {
			frequency = shiftFrequency(frequency);
			phaseIncrement = computePhaseIncrement(frequency);
			float readPhase = (phaseOffset == 0.f) ? phase : wrapPhase(phase + phaseOffset);
			float sample = amplitude * computeSample(readPhase);
			updatePhase();
			return sample;
		}

		// True for the sample on which the phase last wrapped past 2pi.
		bool didWrap() const {
			return wrapped;
		}

		// How far into the current sample the wrap happened, as a fraction of one
		// phase increment. Lets a synced slave restart at the sub-sample position
		// of the master's wrap instead of at the sample boundary.
		float wrapFraction() const {
			return wrapFrac;
		}

		// Hard sync, called right after nextSample(): the master wrapped between
		// the sample just made and the next one, `frac` of a sample before the
		// next. Restarts the phase there and band-limits the step the restart
		// makes. Returns what to add to the sample just made; the other half
		// belongs to the next one (takeSyncTail).
		//
		// nextSample() corrects the waveform's OWN edges as if no restart came.
		// So, besides the restart's own step (sized by where the slave was):
		//   - an own edge ahead of the restart happened: the next sample no
		//     longer sees it, and gets its second half here;
		//   - an own edge past the restart never happens: its first half,
		//     already in the sample just made, is taken back;
		//   - the next sample reads a phase just past 0 and adds the second half
		//     of a full-height natural wrap: taken back too.
		float hardSync(float frac) {
			const float dt = phaseIncrement / Constants::twoPi;
			float from = phase / Constants::twoPi - dt;
			if (from < 0.f) from += 1.f;
			phase = wrapPhase(frac * phaseIncrement);
			if (dt <= 0.f) return 0.f;

			SyncEdges edges{ from, dt, frac };
			// Whether the slave wrapped by itself ahead of the restart is
			// decided ONCE: near unison the two fall together, and where the
			// slave was (0 or 1) has to agree with which edges happened.
			const bool wrappedFirst = edges.comesFirst(1.f);
			const float last = std::clamp(from + (1.f - frac) * dt - (wrappedFirst ? 1.f : 0.f), 0.f, 1.f);

			switch (mode) {
				case Mode::SAW:
					edges.restart(2.f * last, 2.f);
					edges.own(1.f, 2.f);
					break;
				case Mode::SQUARE:
					edges.restart(edges.firstHalf(dutyCycle) ? 0.f : 2.f, 2.f);
					edges.own(1.f, 2.f);
					edges.own(dutyCycle, -2.f);
					break;
				case Mode::TRIANGLE: {
					const bool rising = edges.firstHalf(0.5f);
					const float value = (last < 0.5f) ? 4.f * last - 1.f : 3.f - 4.f * last;
					edges.restart(-1.f - value, 0.f);
					edges.restartSlope(rising ? 0.f : 8.f * dt, 8.f * dt);
					edges.ownSlope(1.f, 8.f * dt);
					edges.ownSlope(0.5f, -8.f * dt);
					break;
				}
				case Mode::SINE: {
					const float angle = wrapPhase(last * Constants::twoPi);
					edges.restart(-computeSine(angle), 0.f);
					const float cosine = computeSine(wrapPhase(angle + Constants::halfPi));
					edges.restartSlope((1.f - cosine) * Constants::twoPi * dt, 0.f);
					break;
				}
				case Mode::NOISE:
					break;
			}
			syncTail = amplitude * edges.next;
			return amplitude * edges.now;
		}

		// The second half of the last hardSync(), due on the sample after it.
		float takeSyncTail() {
			float tail = syncTail;
			syncTail = 0.f;
			return tail;
		}

		// Force the running phase (radians). The tempo-synced LFO path sets an
		// ABSOLUTE phase before every read, so the kernel can never drift from
		// the master clock. Unlike reset() it touches nothing else — the caller
		// detects cycle wraps itself from the forced-phase sequence.
		void setPhase(float p) {
			phase = wrapPhase(p);
		}

		// A fresh phase in [0, 2pi) drawn from this oscillator's own RNG.
		float randomPhase() {
			return computeRandomValue() * Constants::twoPi;
		}

		void setMode(Mode newMode) {
			mode = newMode;
		}

		void setAmplitude(float newAmplitude) {
			amplitude = newAmplitude;
		}

		void setSemiShift(float newSemiShift) {
			if (newSemiShift != semiShift) {
				semiShift = newSemiShift;
				updateShiftMultiplier();
			}
		}

		void setCentShift(float newCentShift) {
			if (newCentShift != centShift) {
				centShift = newCentShift;
				updateShiftMultiplier();
			}
		}

		void setDutyCycle(float newDutyCycle) {
			dutyCycle = newDutyCycle;
		}

		void setSampleRate(float newSampleRate) {
			sampleRate = newSampleRate;
		}

		void reset() {
			reset(0.f);
		}

		void reset(float startPhase) {
			phase = wrapPhase(startPhase);
			phaseIncrement = 0.f;
			wrapped = false;
			wrapFrac = 0.f;
			syncTail = 0.f;
		}

		private:
		// The corrections around one hard-sync restart, in waveform units: `now`
		// for the sample ahead of it, `next` for the one after. A step of height
		// h that falls f of a sample before `next` is +h/2 f^2 and -h/2 (1-f)^2,
		// the residual computePolyBLEP() evaluates; a slope change of s per
		// sample is its integral, +s/6 f^3 and +s/6 (1-f)^3, as in
		// computePolyBLAMP().
		struct SyncEdges {
			float from; // phase (0..1) of the sample ahead of the restart
			float dt;
			float frac; // restart to next sample, in samples
			float now = 0.f;
			float next = 0.f;

			SyncEdges(float from, float dt, float frac) :
				from(from), dt(dt), frac(frac) {}

			// The restart steps by `height`; `assumed` is the natural wrap's step
			// the next sample will correct for by itself.
			void restart(float height, float assumed) {
				float rest = 1.f - frac;
				now += 0.5f * height * frac * frac;
				next -= 0.5f * (height - assumed) * rest * rest;
			}

			void restartSlope(float change, float assumed) {
				float rest = 1.f - frac;
				now += change * frac * frac * frac / 6.f;
				next += (change - assumed) * rest * rest * rest / 6.f;
			}

			// The waveform's own step of `height` at phase `at`.
			void own(float at, float height) {
				float e = samplesTo(at);
				if (e >= 1.f) return;
				float rest = 1.f - e;
				if (comesFirst(at)) next -= 0.5f * height * e * e;
				else now -= 0.5f * height * rest * rest;
			}

			void ownSlope(float at, float change) {
				float e = samplesTo(at);
				if (e >= 1.f) return;
				float rest = 1.f - e;
				if (comesFirst(at)) next += change * e * e * e / 6.f;
				else now -= change * rest * rest * rest / 6.f;
			}

			// Whether the waveform passes `at` ahead of the restart.
			bool comesFirst(float at) const {
				return samplesTo(at) < 1.f - frac;
			}

			// Whether the restart finds the waveform between phase 0 and `edge`.
			bool firstHalf(float edge) const {
				const bool wrappedFirst = comesFirst(1.f);
				if (comesFirst(edge)) return wrappedFirst && samplesTo(edge) < samplesTo(1.f);
				return wrappedFirst || from <= edge;
			}

			float samplesTo(float at) const {
				float distance = at - from;
				if (distance < 0.f) distance += 1.f;
				return distance / dt;
			}
		};

		static float wrapPhase(float p) {
			if (p >= 0.f && p < Constants::twoPi) return p;
			p = std::fmod(p, Constants::twoPi);
			return (p < 0.f) ? p + Constants::twoPi : p;
		}

		float computeSample(float p) {
			switch (mode) {
				case Mode::SINE:
					return computeSine(p);
				case Mode::SAW:
					return computeSaw(p);
				case Mode::SQUARE:
					return computeSquare(p);
				case Mode::TRIANGLE:
					return computeTriangle(p);
				case Mode::NOISE:
					return computeNoise();
			}
			return 0.f;
		}

		float computeSine(float p) {
			return SineTable::lookup(p);
		}

		// This saw FALLS (1-2t): its wrap step is +2, while the BLEP residual's
		// step is -2 (it is shaped for the rising saw 2t-1, where it is
		// subtracted). For the falling saw the residual must therefore be
		// ADDED — subtracting it doubled the discontinuity instead of
		// cancelling it, leaving the saw buzzier and ~6 dB hotter than naive.
		float computeSaw(float p) {
			float value = 1.0 - (2.0 * p / Constants::twoPi);
			return value + computePolyBLEP(p / Constants::twoPi, phaseIncrement / Constants::twoPi);
		}

		// Two discontinuities per cycle: the rising edge at phase 0 and the
		// falling edge at the duty-cycle point. Each gets its own PolyBLEP.
		float computeSquare(float p) {
			float t = p / Constants::twoPi;
			float dt = phaseIncrement / Constants::twoPi;

			// Must be float: an int here silently truncates both corrections
			// away and leaves a naive, aliasing three-level wave.
			float value = (t <= dutyCycle) ? 1.f : -1.f;

			value += computePolyBLEP(t, dt);

			// The falling edge sits at dutyCycle, not at a fixed half cycle,
			// otherwise the correction is misplaced for any duty other than 50%.
			float fallingEdge = t - dutyCycle;
			if (fallingEdge < 0.f) fallingEdge += 1.f;
			value -= computePolyBLEP(fallingEdge, dt);

			return value;
		}

		// PolyBLAMP triangle: direct computation from phase, amplitude-stable at all frequencies.
		// Replaces the old leaky-integrator approach which was frequency-dependent.
		float computeTriangle(float p) {
			float t = p / Constants::twoPi;
			float dt = phaseIncrement / Constants::twoPi;

			float naive = (t < 0.5f) ? (4.0f * t - 1.0f) : (3.0f - 4.0f * t);

			naive += 4.0f * computePolyBLAMP(t, dt);
			float t2 = t + 0.5f;
			if (t2 >= 1.0f) t2 -= 1.0f;
			naive -= 4.0f * computePolyBLAMP(t2, dt);

			return naive;
		}

		float computeNoise() {
			return computeRandomValue() * 2.0f - 1.0f;
		}

		float computeRandomValue() {
			rngState ^= rngState << 13;
			rngState ^= rngState >> 17;
			rngState ^= rngState << 5;
			return static_cast<float>(rngState) / static_cast<float>(UINT32_MAX);
		}

		float computePhaseIncrement(float frequency) {
			return frequency * Constants::twoPi / sampleRate;
		}

		float computePolyBLEP(float t, float dt) {
			if (t < dt) {
				t /= dt;
				return t + t - t * t - 1.f;
			} else if (t > 1.f - dt) {
				t = (t - 1.f) / dt;
				return t * t + t + t + 1.f;
			} else {
				return 0.f;
			}
		}

		// Integrated PolyBLEP for correcting slope (ramp) discontinuities in the triangle.
		// Derived as the running integral of computePolyBLEP, continuous across the transition.
		float computePolyBLAMP(float t, float dt) {
			if (t < dt) {
				float d = t / dt;
				float x = 1.0f - d;
				return dt * x * x * x / 3.0f;
			} else if (t > 1.0f - dt) {
				float d = (t - (1.0f - dt)) / dt;
				return dt * d * d * d / 3.0f;
			}
			return 0.0f;
		}

		void updatePhase() {
			phase += phaseIncrement;
			if (phase >= Constants::twoPi) {
				phase -= Constants::twoPi;
				wrapped = true;
				wrapFrac = (phaseIncrement > 0.f) ? phase / phaseIncrement : 0.f;
			} else {
				wrapped = false;
				wrapFrac = 0.f;
			}
		}

		float shiftFrequency(float frequency) {
			return frequency * shiftMultiplier;
		}

		void updateShiftMultiplier() {
			shiftMultiplier = std::pow(Constants::semiFactor, semiShift)
			                * std::pow(Constants::centFactor, centShift);
		}

		static uint32_t nextSeed() {
			static uint32_t counter = 0;
			return ++counter * 2654435761u;
		}

		Mode mode = Mode::SINE;

		uint32_t rngState = nextSeed();

		float phase = 0.f;
		float phaseIncrement = 0.f;
		bool wrapped = false;
		float wrapFrac = 0.f;
		float syncTail = 0.f;

		float semiShift = 0.f;
		float centShift = 0.f;
		float shiftMultiplier = 1.f;

		float amplitude = 0.5f;

		float dutyCycle = 0.5f;

		float sampleRate;
	};

	// Standalone noise generator, no phase/frequency dependency.
	class NoiseKernel {
		public:
		float nextSample() {
			rngState ^= rngState << 13;
			rngState ^= rngState >> 17;
			rngState ^= rngState << 5;
			return static_cast<float>(rngState) / static_cast<float>(UINT32_MAX) * 2.0f - 1.0f;
		}

		void reset() {
			rngState = nextSeed();
		}

		private:
		static uint32_t nextSeed() {
			static uint32_t counter = 1000;
			return ++counter * 2654435761u;
		}

		uint32_t rngState = nextSeed();
	};
} // namespace Oscillator
} // namespace wasm_audio
