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

namespace wasm_audio {
namespace Envelope {

	enum class Stage {
		OFF,
		ATTACK,
		DECAY,
		SUSTAIN,
		RELEASE,
		DONE
	};

	enum class RampType {
		EXPONENTIAL,
		LINEAR
	};

	// How the decay and release stages move (Kernel::setShape).
	//   RAMP: the original timelines. Decay interpolates geometrically from
	//         peak to sustain over the whole decay time — a true exponential
	//         only when sustain is 0, close to a straight line otherwise —
	//         and release is a straight line to zero.
	//   RC:   what a capacitor does. Decay closes the gap to sustain by a
	//         fixed fraction per sample, so it drops fast and then settles:
	//         the note keeps a transient whatever the sustain level. Release
	//         is exponential: the body clears at once and a quiet tail
	//         lingers, instead of the body holding and then stopping dead.
	// RAMP stays the default, so an engine that does not opt in is
	// bit-identical to what it was.
	enum class Shape {
		RAMP,
		RC
	};

	// RC decay: the gap to sustain shrinks to this fraction over the decay
	// time. 1e-6 is the level the RAMP decay reaches at the same moment with
	// sustain at 0, so for those patches the two shapes are the same curve.
	constexpr float rcDecaySpan = 1e-6f;
	// RC release: falls 60 dB over this many release times. 2 keeps the
	// -26 dB point — about where a note stops reading as sounding — where
	// the straight-line release put it (0.87 against 0.95 of the knob time).
	constexpr float rcReleaseStretch = 2.f;
	// An RC stage never arrives, so it ends inside these distances: decay
	// parks on sustain, release stops the voice (-80 dB).
	constexpr float rcDecaySettled = 1e-5f;
	constexpr float rcReleaseFloor = 1e-4f;

	// The shortest attack of a voice struck again while it sounds, for its
	// amplitude and its cutoff alike (the engines pass it to enterAttackStage).
	// The waveform is under way there, so at ATTACK 0 the jump to the peak was
	// a step in the output. 1 ms already hides the step; 2 leaves up to
	// 8 dB less above 5 kHz. An attack from silence never takes it: 0 stays 0.
	constexpr float reattackSeconds = 0.002f;

	inline float epsilonIfZero(float x) {
		return x == 0 ? Constants::epsilon : x;
	}

	inline float computeExponentialCoefficient(float ya, float yb, unsigned long sampleCount) {
		return (std::log(epsilonIfZero(yb)) - std::log(epsilonIfZero(ya))) / epsilonIfZero(sampleCount);
	}

	inline float computeLinearMultiplier(float ya, float yb, unsigned long sampleCount, unsigned long sample) {
		// Clamped: shortening a time mid-stage leaves sample > sampleCount for
		// one call, which would otherwise overshoot past the target level.
		float level = ya + sample * (yb - ya) / epsilonIfZero(sampleCount);
		return std::clamp(level, std::min(ya, yb), std::max(ya, yb));
	}

	class TimeLine {
		public:
		TimeLine(RampType type, int sampleCount, float ya, float yb, Stage stage, Stage nextStage) :
			type(type),
			stage(stage),
			nextStage(nextStage),
			sample(0),
			sampleCount(sampleCount),
			ya(ya),
			yb(yb),
			exponentialCoefficient(computeExponentialCoefficient(ya, yb, sampleCount)) {
		}

		void setSampleCount(int count) {
			if (count == sampleCount) return;
			sampleCount = count;
			dirty = true;
		}

		void setStartLevel(float value) {
			if (value == ya) return;
			ya = value;
			dirty = true;
		}

		void setEndLevel(float value) {
			if (value == yb) return;
			yb = value;
			dirty = true;
		}

		float computeLevel() {
			if (dirty) {
				exponentialCoefficient = computeExponentialCoefficient(ya, yb, sampleCount);
				dirty = false;
			}
			switch (type) {
				case RampType::EXPONENTIAL:
					level = sample == 0 ? ya : level + level * exponentialCoefficient;
					break;
				case RampType::LINEAR:
					level = computeLinearMultiplier(ya, yb, sampleCount, sample);
					break;
			}
			return level;
		}

		Stage next() {
			if (++sample >= sampleCount) {
				return nextStage;
			}
			return stage;
		}

		void reset() {
			sample = 0;
			dirty = true;
		}

		private:
		float ya;
		float yb;
		int sampleCount;
		int sample;
		float level = 0.f;
		float exponentialCoefficient;
		bool dirty = false;
		RampType type;
		Stage stage;
		Stage nextStage;
	};

	class Kernel {
		public:
		Kernel(float sampleRate, float peakLevel, float sustainLevel, float attackTime, float decayTime, float releaseTime) :
			stage(Stage::OFF),
			sampleRate(sampleRate),
			peakLevel(peakLevel),
			sustainLevel(sustainLevel),
			attackSamples(static_cast<int>(attackTime * sampleRate)),
			attackTimeLine(TimeLine(RampType::LINEAR, attackTime * sampleRate, 0.f, peakLevel, Stage::ATTACK, Stage::DECAY)),
			decayTimeLine(TimeLine(RampType::EXPONENTIAL, decayTime * sampleRate, peakLevel, sustainLevel, Stage::DECAY, Stage::SUSTAIN)),
			releaseTimeLine(TimeLine(RampType::LINEAR, releaseTime * sampleRate, sustainLevel, 0.f, Stage::RELEASE, Stage::DONE)) {
			setRcDecayTime(decayTime);
			setRcReleaseTime(releaseTime);
		}

		void setShape(Shape newShape) {
			shape = newShape;
		}

		float nextLevel() {
			switch (stage) {
				case Stage::ATTACK:
					level = attackTimeLine.computeLevel();
					stage = attackTimeLine.next();
					return level;
				case Stage::DECAY:
					if (shape == Shape::RC) {
						if (decayFresh) {
							// Same first sample as the timeline: the attack
							// ramp stops one step short and decay opens ON
							// the peak.
							decayFresh = false;
							level = peakLevel;
							return level;
						}
						// Aimed at the LIVE sustain level, so a sustain move
						// mid-decay bends the curve instead of stepping it.
						level = sustainLevel + (level - sustainLevel) * rcDecayCoef;
						if (std::fabs(level - sustainLevel) < rcDecaySettled) {
							level = sustainLevel;
							stage = Stage::SUSTAIN;
						}
						return level;
					}
					level = decayTimeLine.computeLevel();
					stage = decayTimeLine.next();
					return level;
				case Stage::RELEASE:
					if (shape == Shape::RC) {
						// From wherever the note is: no anchor to set, so a
						// release-time move mid-tail is just a new slope.
						level *= rcReleaseCoef;
						if (level < rcReleaseFloor) {
							level = 0.f;
							stage = Stage::DONE;
						}
						return level;
					}
					level = releaseTimeLine.computeLevel();
					stage = releaseTimeLine.next();
					return level;
				case Stage::SUSTAIN:
					return level;
				case Stage::OFF:
				case Stage::DONE:
					return 0.f;
			}
		}

		// Retrigger from any stage, starting from the current level to avoid
		// clicks. Resets the later timelines too, so it is safe to call
		// mid-note without a preceding Kernel::reset(). This attack, and only
		// this one, takes at least `shortest` seconds.
		void enterAttackStage(float shortest = 0.f) {
			shortestAttack = static_cast<int>(shortest * sampleRate);
			attackTimeLine.setSampleCount(std::max(attackSamples, shortestAttack));
			attackTimeLine.setStartLevel(level);
			attackTimeLine.reset();
			decayTimeLine.reset();
			releaseTimeLine.reset();
			decayFresh = true;
			stage = Stage::ATTACK;
		}

		void enterReleaseStage() {
			// Anchor at the level the note actually has (during SUSTAIN this
			// equals the sustain param, kept in sync by setSustainLevel).
			releaseTimeLine.setStartLevel(level);
			releaseTimeLine.reset();
			stage = Stage::RELEASE;
		}

		bool isDone() {
			return stage == Stage::DONE;
		}

		bool isSilent() const {
			return level == 0.f;
		}

		void setAttackTime(float seconds) {
			attackSamples = static_cast<int>(seconds * sampleRate);
			attackTimeLine.setSampleCount(std::max(attackSamples, shortestAttack));
		}

		void setDecayTime(float seconds) {
			decayTimeLine.setSampleCount(seconds * sampleRate);
			setRcDecayTime(seconds);
		}

		void setReleaseTime(float seconds) {
			releaseTimeLine.setSampleCount(seconds * sampleRate);
			setRcReleaseTime(seconds);
		}

		void setSustainLevel(float newLevel) {
			sustainLevel = newLevel;
			decayTimeLine.setEndLevel(newLevel);
			// Never re-anchor a running release: enterReleaseStage captured the
			// level the note actually had, and stomping it back to the sustain
			// param mid-release is an audible step (with sustain 0 it cut the
			// whole tail in one sample).
			if (stage != Stage::RELEASE) {
				releaseTimeLine.setStartLevel(newLevel);
			}
			// A note parked in SUSTAIN reads `level` directly — track the knob
			// so sustain is live on held notes instead of jumping at note-off.
			if (stage == Stage::SUSTAIN) {
				level = newLevel;
			}
		}

		void setPeakLevel(float level) {
			peakLevel = level;
			attackTimeLine.setEndLevel(level);
			decayTimeLine.setStartLevel(level);
		}

		void reset() {
			attackTimeLine.reset();
			decayTimeLine.reset();
			releaseTimeLine.reset();
			decayFresh = true;
			stage = Stage::OFF;
			level = 0.f;
		}

		private:
		// The setters run every sample from the engines' parameter fan-out,
		// so each coefficient is recomputed only when its time moves.
		void setRcDecayTime(float seconds) {
			if (seconds == rcDecaySeconds) return;
			rcDecaySeconds = seconds;
			rcDecayCoef = std::exp(std::log(rcDecaySpan) / std::max(1.f, seconds * sampleRate));
		}

		void setRcReleaseTime(float seconds) {
			if (seconds == rcReleaseSeconds) return;
			rcReleaseSeconds = seconds;
			rcReleaseCoef = std::exp(std::log(1e-3f) / std::max(1.f, rcReleaseStretch * seconds * sampleRate));
		}

		float sampleRate;
		float level = 0.f;
		float peakLevel;
		float sustainLevel;

		// ATTACK as set, and the floor under the attack in progress.
		int attackSamples;
		int shortestAttack = 0;

		Shape shape = Shape::RAMP;
		bool decayFresh = true;
		float rcDecaySeconds = -1.f;
		float rcDecayCoef = 0.f;
		float rcReleaseSeconds = -1.f;
		float rcReleaseCoef = 0.f;

		Stage stage;
		TimeLine attackTimeLine;
		TimeLine decayTimeLine;

		TimeLine releaseTimeLine;
	};
} // namespace Envelope
} // namespace wasm_audio
