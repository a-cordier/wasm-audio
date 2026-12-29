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

namespace wasm_audio {
namespace Constants {
	constexpr float epsilon = 0.000001f;
	constexpr float pi = 3.14159265358979323846264338327950288f;
	constexpr float twoPi = 2.f * pi;
	constexpr float semiFactor = 1.0594630943592953f;
	constexpr float centFactor = 1.0005777895065548f;
	constexpr unsigned renderFrames = 128;

	constexpr float e = 2.71828182845904523536028747135266250;
	constexpr float log2e = 1.44269504088896340735992468100189214;
	constexpr float log10e = 0.434294481903251827651128918916605082;
	constexpr float ln2 = 0.693147180559945309417232121458176568;
	constexpr float ln10 = 2.30258509299404568401799145468436421;
	constexpr float halfPi = pi / 2.f;
	constexpr float quarterPi = pi / 4.f;
	constexpr float oneOverPi = 1.f / pi;
	constexpr float twoOverPi = 2.f / pi;
	constexpr float twoOverSqrtPi = 1.12837916709551257389615890312154517;
	constexpr float sqrtTwo = 1.41421356237309504880168872420969808;
	constexpr float sqrtOneOverTwo = 0.707106781186547524400844362104849039;
	constexpr float oneOverTwoPi = 1.f / twoPi;
} // namespace Constants

// Denormal guard: wasm has no flush-to-zero mode, and a feedback state that
// decays into the subnormal range makes every subsequent operation on it
// orders of magnitude slower. Snap tiny magnitudes to true zero at state
// writes (filter integrators, DC-blocker memory).
inline float flushDenormal(float x) {
	return (x > -1e-25f && x < 1e-25f) ? 0.f : x;
}

// Poly-ticks-specific constants (kept here temporarily for backward compatibility)
namespace PolyTicksConstants {
	constexpr float subOscPresence = 0.25f;
	// Sized with the engine's 1/sqrt(N) polyphony compensation in play: a
	// single note sits closer to the mono instruments, and an 8-note chord
	// (sqrt(8) * this * max velocity) still clears the rails.
	constexpr float voiceGain = 1.0f;
	// Pre-filter drive ceiling, c = floor + knee / (gain - 1): where the
	// tanh flattens out at full drive, and how fast the ceiling comes down
	// to it as the knob leaves zero (voice-kernel.h applyDrive).
	constexpr float driveCeilingFloor = 0.89f;
	constexpr float driveCeilingKnee = 0.07f;
	// Post-filter soft limit, as a multiple of the drive ceiling: room for
	// a resonant peak to stand above the body before it compresses.
	constexpr float driveLimitRatio = 1.3f;
	// Unison (voice-kernel.h layoutUnison). Up to 7 copies of the
	// oscillator pair per note; the outermost sit +/- unisonMaxCents from
	// the note at full DETUNE.
	constexpr int unisonMaxVoices = 7;
	constexpr float unisonMaxCents = 60.f;
	// Detune offsets follow |position|^shape, sharp side scaled by the
	// asymmetry: close to the spacing the classic 7-saw stacks use
	// (inner copies at ~0.18 and ~0.57 of the outer one, sharp side ~2%
	// short), and never evenly spaced.
	constexpr float unisonDetuneShape = 1.6f;
	constexpr float unisonAsymmetry = 0.977f;
	// Start phase of each copy after the main pair, in cycles. Found by
	// search so that for EVERY count the stack's first ten harmonics start
	// at the level they average once the detune has scattered them
	// (saw-weighted: +2.8 dB at 2 copies, within 0.7 dB from 3 to 7).
	// Do not "tidy" these into an even spread: phases spread evenly round
	// the cycle cancel the fundamental (a golden-ratio fan started 9-17 dB
	// down and every note swelled in), and copies started together thump.
	constexpr float unisonStartPhase[unisonMaxVoices - 1] = {
		0.9694f, 0.6477f, 0.1545f, 0.7309f, 0.7260f, 0.1175f,
	};
} // namespace PolyTicksConstants
} // namespace wasm_audio
