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

#include <cmath>
#include <cstdint>

#include "constants.h"

namespace wasm_audio {

// Continuous PITCH drift — the slow random wander of an analog oscillator or
// a tape motor. (NOT start-phase randomization: that is
// Oscillator::Kernel::resetWithDrift / poly-ticks PHASE_DRIFT.)
//
// C++ port of TAPE's ear-QA'd wow generator
// (src/devices/tape/tape-processor.js WowGen, same constants, same
// character): a sample-and-hold target in [-1, 1] re-drawn every 0.8..2.5 s
// (jittered), eased through two cascaded ~150 ms one-poles so the pitch
// trace has no slope steps.
//
// Stepped at BLOCK rate: drift moves well under a cent per 128-frame block,
// so per-sample evaluation buys nothing — callers take nextBlock(frames)
// once per block and cache their exp2 pitch ratio there, keeping the
// per-sample cost at one multiply.
//
// Seeding follows the dsp static-counter idiom (oscillator.h): unique per
// kernel within one wasm instance, which is exactly what per-voice
// decorrelation needs. Two INSTANCES of a synth seed identically — accepted:
// the worklet scope has no cheap entropy source, and two devices rarely
// hold the same note.
class DriftKernel {
	public:
	explicit DriftKernel(float sampleRate) : sampleRate(sampleRate) {
		timerSamples = holdSamples();
	}

	// Advance by one block of `frames`; returns the drift value in [-1, 1].
	float nextBlock(int frames) {
		timerSamples -= frames;
		if (timerSamples <= 0) {
			target = nextRandom();
			timerSamples = holdSamples();
		}
		const float k =
		    1.f - std::exp(-static_cast<float>(frames) / (kSlewSeconds * sampleRate));
		s1 = flushDenormal(s1 + k * (target - s1));
		s2 = flushDenormal(s2 + k * (s1 - s2));
		return s2;
	}

	private:
	static constexpr float kSlewSeconds = 0.15f;

	float nextRandom() {
		rngState ^= rngState << 13;
		rngState ^= rngState >> 17;
		rngState ^= rngState << 5;
		return static_cast<float>(rngState) / static_cast<float>(UINT32_MAX) * 2.0f - 1.0f;
	}

	int holdSamples() {
		// 0.8..2.5 s per hold, jittered per draw (nextRandom()+1 spans 0..2).
		return static_cast<int>((0.8f + 0.85f * (nextRandom() + 1.f)) * sampleRate);
	}

	static uint32_t nextSeed() {
		static uint32_t counter = 3000;
		return ++counter * 2654435761u;
	}

	uint32_t rngState = nextSeed();
	float target = 0.f;
	int timerSamples = 0;
	float s1 = 0.f;
	float s2 = 0.f;
	float sampleRate;
};

} // namespace wasm_audio
