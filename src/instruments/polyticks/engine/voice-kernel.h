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
#include "dc-blocker.h"
#include "drift.h"
#include "envelope.h"
#include "filter.h"
#include "lfo.h"
#include "oscillator.h"
#include "oversampling.h"
#include "range.h"
#include "sample-parameters.h"
#include "sub-oscillator.h"
#include "waveshaper.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <memory>
#include <vector>

namespace wasm_audio {
namespace Voice {

	enum class State {
		DISPOSED,
		STARTED,
		STOPPING,
		STOPPED
	};

	enum class LfoDestination {
		FREQUENCY = 0,
		OSCILLATOR_MIX = 1,
		CUTOFF = 2,
		RESONANCE = 3,
		OSC1_CYCLE = 4,
		OSC2_CYCLE = 5,
	};

	// How osc2 is derived from osc1. The mix knob keeps one meaning in every
	// routing — "how much of the second signal" — so a mix of 0 is always
	// plain osc1 and the LFO mix destination stays useful throughout.
	// MIX is 0 so a zero-initialised parameter block reproduces the original
	// crossfade behaviour.
	enum class OscRouting {
		MIX = 0,
		RING = 1,
		SYNC = 2,
		FM = 3,
	};

	struct StereoSample {
		float left = 0.f;
		float right = 0.f;
	};

	// Constant-power pan, normalised so that a centred signal passes through at
	// unit gain on both channels (rather than the usual -3dB), which keeps
	// pan 0 / width 0 identical to the original mono path.
	struct PanGains {
		float left = 1.f;
		float right = 1.f;
	};

	inline PanGains computePanGains(float position) {
		float theta = (position + 1.f) * Constants::quarterPi;
		return PanGains{
			Constants::sqrtTwo * std::cos(theta),
			Constants::sqrtTwo * std::sin(theta),
		};
	}

	struct ParameterBlock {
		float velocity;
		uint32_t osc1Mode;
		uint32_t osc2Mode;
		uint32_t filterMode;
		uint32_t lfo1Mode;
		uint32_t lfo1Destination;
		uint32_t lfo2Mode;
		uint32_t lfo2Destination;
		uintptr_t frequencyPtr;
		float amplitudeAttack;
		float amplitudeDecay;
		float amplitudeSustain;
		float amplitudeRelease;
		float osc1SemiShift;
		float osc1CentShift;
		float osc1Cycle;
		float osc2SemiShift;
		float osc2CentShift;
		float osc2Cycle;
		uintptr_t osc2AmplitudePtr;
		uintptr_t noiseLevelPtr;
		uintptr_t cutoffPtr;
		uintptr_t resonancePtr;
		uintptr_t drivePtr;
		float cutoffEnvelopeAmount;
		float cutoffEnvelopeVelocity;
		float cutoffEnvelopeAttack;
		float cutoffEnvelopeDecay;
		uintptr_t lfo1FrequencyPtr;
		uintptr_t lfo1ModAmountPtr;
		uintptr_t lfo2FrequencyPtr;
		uintptr_t lfo2ModAmountPtr;
		uint32_t oscRouting;
		float fmIndex;
		float subLevel;
		float stereoWidth;
		float pan;
		// Tempo sync (appended): per-block absolute master-clock phase +
		// per-sample increment per LFO, identical for every voice — which
		// is exactly what makes a chord's synced LFOs phase-coherent.
		uint32_t lfo1Synced;
		float lfo1SyncPhase01;
		float lfo1SyncInc;
		float lfo1SyncHz;
		uint32_t lfo2Synced;
		float lfo2SyncPhase01;
		float lfo2SyncInc;
		float lfo2SyncHz;
		// Continuous pitch drift depth (appended), raw 0..127.
		float pitchDrift;
		// Unison (appended): copies of the oscillator pair per note, then
		// their detune and stereo fan, raw 0..127.
		uint32_t unisonVoices;
		float unisonDetune;
		float unisonSpread;
	};

	class Kernel {
		public:
		// Initialiser order follows the member declaration order below.
		Kernel(float sampleRate, float renderFrames) :
			osc1(Oscillator::Kernel{ sampleRate }),
			osc2(Oscillator::Kernel{ sampleRate }),
			subOsc(sampleRate),
			// LFOKernel (shared with monolog, dsp/lfo.h): unit amplitude by
			// construction — the mod-amount mapping is halved to compensate,
			// so existing presets keep their depth — NOISE is true
			// sample-and-hold, and nextSampleAt is the tempo-sync path.
			lfo1(sampleRate),
			lfo2(sampleRate),
			drift(sampleRate),
			amplitudeEnvelope(Envelope::Kernel{ sampleRate, 1.f, 0.f, 0.5f, 0.5f, 0.9f }),
			filter(sampleRate),
			dcBlockerLeft(sampleRate),
			dcBlockerRight(sampleRate),
			driveFade(sampleRate),
			cutoffEnvelope(Envelope::Kernel{ sampleRate, 1.f, 0.f, 0.01f, 2.f, 0.f }),
			state(State::DISPOSED),
			sampleRate(sampleRate),
			renderFrames(renderFrames) {
			unisonAlpha = 1.f - std::exp(-1.f / (0.005f * sampleRate));
			noteAlpha = 1.f - std::exp(-1.f / (0.010f * sampleRate));
			extras.reserve(PolyticksConstants::unisonMaxVoices - 1);
			for (int i = 1; i < PolyticksConstants::unisonMaxVoices; ++i) {
				extras.emplace_back(sampleRate);
			}
			// RC decay + exponential release (dsp/envelope.h Shape). The
			// cutoff envelope decays to zero, where the two shapes are the
			// same curve, so it stays on the original.
			amplitudeEnvelope.setShape(Envelope::Shape::RC);
		}

		// Writes planar channels: channel n starts at outputPtr + n * renderFrames,
		// matching the layout the worklet reads back out of the WASM heap.
		void process(uintptr_t outputPtr, unsigned channelCount) {
			float *outputBuffer = reinterpret_cast<float *>(outputPtr);

			// Continuous pitch drift, ticked once per block: one exp2 here,
			// one multiply per sample in applyModulations. Each voice owns
			// its kernel (static-counter seeding), so a chord's notes wander
			// apart instead of in formation. At depth 0 the ratio is exactly
			// 1.f and the per-sample multiply is bit-inert.
			const float driftV = drift.nextBlock(static_cast<int>(renderFrames));
			driftRatio = (driftCents > 0.f)
				? std::exp2(driftCents * driftV * (1.f / 1200.f))
				: 1.f;

			if (channelCount < 2) {
				for (unsigned sample = 0; sample < renderFrames; ++sample) {
					startIfNecessary();
					assignParameters(sample);
					StereoSample out = computeSample();
					outputBuffer[sample] = out.left + out.right;
					stopIfNecessary();
				}
				return;
			}

			float *leftChannel = outputBuffer;
			float *rightChannel = outputBuffer + renderFrames;

			for (unsigned sample = 0; sample < renderFrames; ++sample) {
				startIfNecessary();
				assignParameters(sample);
				StereoSample out = computeSample();
				leftChannel[sample] = out.left;
				rightChannel[sample] = out.right;
				stopIfNecessary();
			}
			for (unsigned channel = 2; channel < channelCount; ++channel) {
				float *source = (channel & 1u) ? rightChannel : leftChannel;
				float *channelBuffer = outputBuffer + channel * renderFrames;
				std::copy(source, source + renderFrames, channelBuffer);
			}
		}

		void setVelocity(float velocityValue) {
			velocityTarget = zeroOneRange.map(velocityValue, midiRange);
		}

		void setParameters(uintptr_t blockPtr) {
			const ParameterBlock *block = reinterpret_cast<const ParameterBlock *>(blockPtr);

			// Perceptual velocity curve: linear velocity-to-gain leaves the
			// bottom half of the keybed nearly inaudible.
			velocityTarget = std::pow(zeroOneRange.map(block->velocity, midiRange), 0.6f);

			osc1.setMode(static_cast<Oscillator::Mode>(block->osc1Mode));
			subOsc.setOsc1Mode(static_cast<Oscillator::Mode>(block->osc1Mode));
			osc2.setMode(static_cast<Oscillator::Mode>(block->osc2Mode));
			subOsc.setOsc2Mode(static_cast<Oscillator::Mode>(block->osc2Mode));
			for (auto &copy : extras) {
				copy.osc1.setMode(static_cast<Oscillator::Mode>(block->osc1Mode));
				copy.osc2.setMode(static_cast<Oscillator::Mode>(block->osc2Mode));
			}
			filter.setMode(static_cast<Filter::Mode>(block->filterMode));
			setRouting(static_cast<OscRouting>(block->oscRouting));
			lfo1.setMode(static_cast<Oscillator::Mode>(block->lfo1Mode));
			lfo1Destination = static_cast<LfoDestination>(block->lfo1Destination);
			lfo2.setMode(static_cast<Oscillator::Mode>(block->lfo2Mode));
			lfo2Destination = static_cast<LfoDestination>(block->lfo2Destination);
			// Synced LFO phase re-seeds from the clock every block (absolute
			// readout, never an accumulator) and advances per sample below.
			lfo1Synced = block->lfo1Synced != 0;
			lfo1SyncPhase = block->lfo1SyncPhase01;
			lfo1SyncInc = block->lfo1SyncInc;
			lfo1SyncHz = block->lfo1SyncHz;
			lfo2Synced = block->lfo2Synced != 0;
			lfo2SyncPhase = block->lfo2SyncPhase01;
			lfo2SyncInc = block->lfo2SyncInc;
			lfo2SyncHz = block->lfo2SyncHz;
			// Squared taper, ±50 cents at full throw (shared DRIFT map).
			float driftT = zeroOneRange.map(block->pitchDrift, midiRange);
			driftCents = driftT * driftT * 50.f;

			sampleParameters.frequencyValues = reinterpret_cast<float *>(block->frequencyPtr);
			sampleParameters.osc2AmplitudeValues = reinterpret_cast<float *>(block->osc2AmplitudePtr);
			sampleParameters.noiseLevelValues = reinterpret_cast<float *>(block->noiseLevelPtr);
			sampleParameters.cutoffValues = reinterpret_cast<float *>(block->cutoffPtr);
			sampleParameters.resonanceValues = reinterpret_cast<float *>(block->resonancePtr);
			sampleParameters.driveValues = reinterpret_cast<float *>(block->drivePtr);
			sampleParameters.lfo1FrequencyValues = reinterpret_cast<float *>(block->lfo1FrequencyPtr);
			sampleParameters.lfo1ModAmountValues = reinterpret_cast<float *>(block->lfo1ModAmountPtr);
			sampleParameters.lfo2FrequencyValues = reinterpret_cast<float *>(block->lfo2FrequencyPtr);
			sampleParameters.lfo2ModAmountValues = reinterpret_cast<float *>(block->lfo2ModAmountPtr);

			sampleParameters.amplitudeEnvelopeAttack = attackRange.map(block->amplitudeAttack, midiRange);
			sampleParameters.amplitudeEnvelopeDecay = decayRange.map(block->amplitudeDecay, midiRange);
			sampleParameters.amplitudeEnvelopeSustain = zeroOneRange.map(block->amplitudeSustain, midiRange);
			sampleParameters.amplitudeEnvelopeRelease = releaseRange.map(block->amplitudeRelease, midiRange);
			sampleParameters.osc1SemiShift = semiShiftRange.map(block->osc1SemiShift, midiRange);
			sampleParameters.osc1CentShift = centShiftRange.map(block->osc1CentShift, midiRange);
			sampleParameters.osc1CycleBase = pulseWidthSafeRange.clamp(zeroOneRange.map(block->osc1Cycle, midiRange));
			sampleParameters.osc1Cycle = sampleParameters.osc1CycleBase;
			sampleParameters.osc2SemiShift = semiShiftRange.map(block->osc2SemiShift, midiRange);
			sampleParameters.osc2CentShift = centShiftRange.map(block->osc2CentShift, midiRange);
			sampleParameters.osc2CycleBase = pulseWidthSafeRange.clamp(zeroOneRange.map(block->osc2Cycle, midiRange));
			sampleParameters.osc2Cycle = sampleParameters.osc2CycleBase;
			sampleParameters.cutoffEnvelopeAmount = zeroOneRange.map(block->cutoffEnvelopeAmount, midiRange);
			sampleParameters.cutoffEnvelopeVelocity = zeroOneRange.map(block->cutoffEnvelopeVelocity, midiRange);
			sampleParameters.cutoffEnvelopeAttack = attackRange.map(block->cutoffEnvelopeAttack, midiRange);
			sampleParameters.cutoffEnvelopeDecay = decayRange.map(block->cutoffEnvelopeDecay, midiRange);

			fmIndex = fmIndexRange.map(block->fmIndex, midiRange);
			subLevel = zeroOneRange.map(block->subLevel, midiRange);

			// Pan positions only change per block, so the trigonometry stays out
			// of the per-sample path.
			float width = zeroOneRange.map(block->stereoWidth, midiRange);
			osc1Pan = computePanGains(-width);
			osc2Pan = computePanGains(width);
			voicePanTarget = computePanGains(std::max(-1.f, std::min(1.f, block->pan)));
			if (noteSnap) {
				velocity = velocityTarget;
				voicePan = voicePanTarget;
				noteSnap = false;
			}

			// Squared taper on the detune: most of the throw sits in the
			// 0-15 cent band where a stack thickens without going sour.
			float detuneT = zeroOneRange.map(block->unisonDetune, midiRange);
			layoutUnison(static_cast<int>(block->unisonVoices),
			             detuneT * detuneT * PolyticksConstants::unisonMaxCents,
			             zeroOneRange.map(block->unisonSpread, midiRange));
		}

		void setOsc1Mode(Oscillator::Mode newMode) {
			osc1.setMode(newMode);
			subOsc.setOsc1Mode(newMode);
		}

		void setOsc1SemiShift(float value) {
			sampleParameters.osc1SemiShift = semiShiftRange.map(value, midiRange);
		}

		void setOsc1CentShift(float value) {
			sampleParameters.osc1CentShift = centShiftRange.map(value, midiRange);
		}

		void setOsc1Cycle(float value) {
			sampleParameters.osc1CycleBase = pulseWidthSafeRange.clamp(zeroOneRange.map(value, midiRange));
			sampleParameters.osc1Cycle = sampleParameters.osc1CycleBase;
		}

		void setOsc2Mode(Oscillator::Mode newMode) {
			osc2.setMode(newMode);
			subOsc.setOsc2Mode(newMode);
		}

		void setOsc2SemiShift(float value) {
			sampleParameters.osc2SemiShift = semiShiftRange.map(value, midiRange);
		}

		void setOsc2CentShift(float value) {
			sampleParameters.osc2CentShift = centShiftRange.map(value, midiRange);
		}

		void setOsc2Cycle(float value) {
			sampleParameters.osc2CycleBase = pulseWidthSafeRange.clamp(zeroOneRange.map(value, midiRange));
			sampleParameters.osc2Cycle = sampleParameters.osc2CycleBase;
		}

		void setOsc2Amplitude(uintptr_t osc2AmplitudeValuesPtr) {
			sampleParameters.osc2AmplitudeValues = reinterpret_cast<float *>(osc2AmplitudeValuesPtr);
		}

		void setNoiseLevel(uintptr_t newLevelValuesPtr) {
			sampleParameters.noiseLevelValues = reinterpret_cast<float *>(newLevelValuesPtr);
		}

		void enterReleaseStage() {
			state = State::STOPPING;
			amplitudeEnvelope.enterReleaseStage();
		}

		void setAmplitudeAttack(float value) {
			sampleParameters.amplitudeEnvelopeAttack = attackRange.map(value, midiRange);
		}

		void setAmplitudeDecay(float value) {
			sampleParameters.amplitudeEnvelopeDecay = decayRange.map(value, midiRange);
		}

		void setAmplitudeSustain(float value) {
			sampleParameters.amplitudeEnvelopeSustain = zeroOneRange.map(value, midiRange);
		}

		void setAmplitudeRelease(float value) {
			sampleParameters.amplitudeEnvelopeRelease = releaseRange.map(value, midiRange);
		}

		void setFilterMode(Filter::Mode newFilterMode) {
			filter.setMode(newFilterMode);
		}

		void setCutoff(uintptr_t newCutoffValuesPtr) {
			sampleParameters.cutoffValues = reinterpret_cast<float *>(newCutoffValuesPtr);
		}

		void setResonance(uintptr_t newResonanceValuesPtr) {
			sampleParameters.resonanceValues = reinterpret_cast<float *>(newResonanceValuesPtr);
		}

		void setDrive(uintptr_t newDriveValuesPtr) {
			sampleParameters.driveValues = reinterpret_cast<float *>(newDriveValuesPtr);
		}

		void setCutoffEnvelopeAmount(float value) {
			sampleParameters.cutoffEnvelopeAmount = zeroOneRange.map(value, midiRange);
		}

		void setCutoffEnvelopeVelocity(float value) {
			sampleParameters.cutoffEnvelopeVelocity = zeroOneRange.map(value, midiRange);
		}

		void setCutoffEnvelopeAttack(float value) {
			sampleParameters.cutoffEnvelopeAttack = attackRange.map(value, midiRange);
		}

		void setCutoffEnvelopeDecay(float value) {
			sampleParameters.cutoffEnvelopeDecay = decayRange.map(value, midiRange);
		}

		void setLfo1Mode(Oscillator::Mode newMode) {
			lfo1.setMode(newMode);
		}

		void setLfo1ModAmount(uintptr_t newLfoModAmountValuesPtr) {
			sampleParameters.lfo1ModAmountValues = reinterpret_cast<float *>(newLfoModAmountValuesPtr);
		}

		void setLfo1Frequency(uintptr_t newLfoFrequencyValuesPtr) {
			sampleParameters.lfo1FrequencyValues = reinterpret_cast<float *>(newLfoFrequencyValuesPtr);
		}

		void setLfo1Destination(LfoDestination newLfoDestination) {
			lfo1Destination = newLfoDestination;
		}

		void setLfo2Mode(Oscillator::Mode newMode) {
			lfo2.setMode(newMode);
		}

		void setLfo2ModAmount(uintptr_t newLfoModAmountValuesPtr) {
			sampleParameters.lfo2ModAmountValues = reinterpret_cast<float *>(newLfoModAmountValuesPtr);
		}

		void setLfo2Frequency(uintptr_t newLfoFrequencyValuesPtr) {
			sampleParameters.lfo2FrequencyValues = reinterpret_cast<float *>(newLfoFrequencyValuesPtr);
		}

		void setLfo2Destination(LfoDestination newLfoDestination) {
			lfo2Destination = newLfoDestination;
		}

		bool isStopped() {
			return state == State::STOPPED;
		}

		// The amplitude envelope's level at the end of the last block (1 on
		// a voice that was just triggered, so its attack is counted before
		// it sounds). Read by the engine's polyphony compensation.
		float envelopeLevel() const {
			return lastEnvLevel;
		}

		void reset() {
			reset(0.f);
		}

		// Re-attack a voice that is still audibly sounding (same-note repress,
		// mono retrigger): the envelopes restart from their
		// CURRENT level and every phase-carrying state (oscillators, filter,
		// DC blockers) is left untouched, so the waveform stays continuous
		// instead of clicking to zero. Neither envelope gets to its peak in
		// less than reattackSeconds, unless nothing is sounding yet (a second
		// note in the block that started the voice). The new note's velocity
		// and place in the field glide in (advanceNote). A full reset() is for
		// silent voices.
		void retrigger() {
			float shortest = amplitudeEnvelope.isSilent() ? 0.f : Envelope::reattackSeconds;
			amplitudeEnvelope.enterAttackStage(shortest);
			cutoffEnvelope.enterAttackStage(shortest);
			lastEnvLevel = 1.f;
			silentSamples = 0;
			state = State::STARTED;
		}

		// drift scales how far every phase is randomised on note-on.
		// At 0 each note starts from an identical state, which keeps transients
		// repeatable and percussive; at 1 the voices of a chord no longer start
		// phase-locked, which is what stops held chords sounding static.
		void reset(float drift) {
			osc1.reset(drift * osc1.randomPhase());
			osc2.reset(drift * osc2.randomPhase());
			lfo1.reset(drift * lfo1.randomPhase());
			lfo2.reset(drift * lfo2.randomPhase());
			// Unison copies start on FIXED phase offsets (constants.h
			// unisonStartPhase): started together, N copies sum coherently
			// for as long as the detune takes to pull them apart — a
			// +sqrt(N) thump on every note (+8.5 dB at 7), the spike the
			// polyphony compensation was reworked to remove. The offsets
			// put the stack at its long-run level from the first sample
			// and keep every note identical; PHASE randomises them on top,
			// as it does the main pair.
			for (size_t i = 0; i < extras.size(); ++i) {
				float fan = PolyticksConstants::unisonStartPhase[i] * Constants::twoPi;
				extras[i].osc1.reset(fan + drift * extras[i].osc1.randomPhase());
				extras[i].osc2.reset(fan + drift * extras[i].osc2.randomPhase());
			}
			unisonSnap = true;
			noteSnap = true;
			subOsc.reset(drift);
			noise.reset();
			filter.reset();
			driveLeft.reset();
			driveRight.reset();
			driveFade.reset();
			decimatorLeft.reset();
			decimatorRight.reset();
			centreLine.fill(0.f);
			dcBlockerLeft.reset();
			dcBlockerRight.reset();
			amplitudeEnvelope.reset();
			cutoffEnvelope.reset();
			lastEnvLevel = 1.f;
			silentSamples = 0;
			state = State::DISPOSED;
		}

		private:
		void setRouting(OscRouting newRouting) {
			if (newRouting == routing) return;
			routing = newRouting;
			// Oversampled routings synthesise at 2x; the sub oscillator is left
			// at the base rate since it is already band-limited.
			float oscSampleRate = (routing == OscRouting::MIX) ? sampleRate : sampleRate * 2.f;
			osc1.setSampleRate(oscSampleRate);
			osc2.setSampleRate(oscSampleRate);
			osc2.takeSyncTail(); // half a correction from the last time SYNC ran
			for (auto &copy : extras) {
				copy.osc1.setSampleRate(oscSampleRate);
				copy.osc2.setSampleRate(oscSampleRate);
				copy.osc2.takeSyncTail();
			}
			decimatorLeft.reset();
			decimatorRight.reset();
		}

		void assignParameters(unsigned int sampleCursor) {
			sampleParameters.fetchValues(sampleCursor);
			advanceNote();
			applyModulations();
			osc1.setSemiShift(sampleParameters.osc1SemiShift);
			subOsc.setOsc1SemiShift(sampleParameters.osc1SemiShift);
			osc1.setCentShift(sampleParameters.osc1CentShift);
			subOsc.setOsc1CentShift(sampleParameters.osc1CentShift);
			osc1.setDutyCycle(sampleParameters.osc1Cycle);
			subOsc.setOsc1Cycle(sampleParameters.osc1Cycle);
			osc2.setSemiShift(sampleParameters.osc2SemiShift);
			subOsc.setOsc2SemiShift(sampleParameters.osc2SemiShift);
			osc2.setCentShift(sampleParameters.osc2CentShift);
			subOsc.setOsc2CentShift(sampleParameters.osc2CentShift);
			osc2.setDutyCycle(sampleParameters.osc2Cycle);
			subOsc.setOsc2Cycle(sampleParameters.osc2Cycle);
			for (int i = 0; i < activeExtras; ++i) {
				UnisonCopy &copy = extras[i];
				copy.osc1.setSemiShift(sampleParameters.osc1SemiShift);
				copy.osc1.setCentShift(sampleParameters.osc1CentShift);
				copy.osc1.setDutyCycle(sampleParameters.osc1Cycle);
				copy.osc2.setSemiShift(sampleParameters.osc2SemiShift);
				copy.osc2.setCentShift(sampleParameters.osc2CentShift);
				copy.osc2.setDutyCycle(sampleParameters.osc2Cycle);
			}
			advanceUnisonGains();
			amplitudeEnvelope.setAttackTime(sampleParameters.amplitudeEnvelopeAttack);
			amplitudeEnvelope.setDecayTime(sampleParameters.amplitudeEnvelopeDecay);
			amplitudeEnvelope.setSustainLevel(sampleParameters.amplitudeEnvelopeSustain);
			amplitudeEnvelope.setReleaseTime(sampleParameters.amplitudeEnvelopeRelease);
			cutoffEnvelope.setAttackTime(sampleParameters.cutoffEnvelopeAttack);
			cutoffEnvelope.setDecayTime(sampleParameters.cutoffEnvelopeDecay);
		}

		StereoSample computeSample() {
			// DRIVE sits AHEAD of the filter (the mixer-overdrive position):
			// the filter then rounds off the harmonics the saturator makes,
			// which is what reads as weight instead of fizz. It used to be a
			// 1x soft clipper after the filter.
			StereoSample driven = applyDrive(computeRawSample());

			float filteredLeft = 0.f;
			float filteredRight = 0.f;
			filter.nextSample(driven.left, driven.right,
			                  sampleParameters.cutoff, sampleParameters.resonance,
			                  filteredLeft, filteredRight);

			// With the drive ahead of the filter nothing bounds what the
			// filter adds on top: a resonant peak rode a hotter, squarer
			// input straight past full scale (+3.9 dBFS measured at full
			// drive). A soft limit after the filter makes the resonance
			// compress into the body instead, as it does on monolog. It
			// carries no gain of its own, engages only with DRIVE, and its
			// ceiling follows the drive's (infinite at 0, so it fades in).
			if (driveLimit > 0.f) {
				float inverse = 1.f / driveLimit;
				filteredLeft = driveLimit * Waveshaper::tanhPade(filteredLeft * inverse);
				filteredRight = driveLimit * Waveshaper::tanhPade(filteredRight * inverse);
			}

			float cleanLeft = dcBlockerLeft.process(filteredLeft);
			float cleanRight = dcBlockerRight.process(filteredRight);

			// voiceGain: per-voice headroom, working with the ENGINE's
			// 1/sqrt(N) polyphony compensation on the sum (synth-engine.h) —
			// together they keep dense chords inside the rails without
			// starving single notes.
			float envLevel = amplitudeEnvelope.nextLevel();
			lastEnvLevel = envLevel;
			float gain = velocity * envLevel * PolyticksConstants::voiceGain;
			return StereoSample{
				cleanLeft * gain * voicePan.left,
				cleanRight * gain * voicePan.right,
			};
		}

		StereoSample computeRawSample() {
			StereoSample pair = (routing == OscRouting::MIX)
				? computeOscPair()
				: computeOversampledOscPair();

			// Sub and noise stay centred: a mono low end is what makes the
			// stereo field read as wide rather than smeared.
			float noiseSample = noise.nextSample() * sampleParameters.noiseLevel;
			// The sub is two full band-limited oscillators — skip them entirely
			// while it is silent (phase continuity is irrelevant to a crossfaded
			// sub that re-enters against already-free-running mains).
			float subOscSample = 0.f;
			if (subLevel > 0.f) {
				subOsc.setMix(sampleParameters.osc1Amplitude, sampleParameters.osc2Gain);
				subOscSample = subOsc.nextSample(sampleParameters.frequency) * subLevel;
			}
			// The decimated pair comes out late; the centre waits for it. The
			// line always runs, so a routing switch finds it full.
			centreLine[centreIndex] = subOscSample + noiseSample;
			int centreDelay = (routing == OscRouting::MIX) ? 0 : HalfBand::DECIMATOR_DELAY;
			float centre = centreLine[(centreIndex + CENTRE_LINE - centreDelay) % CENTRE_LINE];
			centreIndex = (centreIndex + 1) % CENTRE_LINE;

			// The sub ADDS under the mains. It used to duck them by
			// (1 - subLevel), which made SUB a crossfade: measured, the
			// band below 150 Hz did not move from 0 to half throw and the
			// whole voice got 1.2 dB quieter — the knob took away as much
			// as it gave.
			return StereoSample{
				pair.left + centre,
				pair.right + centre,
			};
		}

		// Pre-filter drive: y = c * tanh(G * x / c), run at 2x (house rule:
		// waveshapers are oversampled).
		//   G = (1 + d) / (1 - d) is the small-signal gain — exactly the old
		//       soft clipper's, so a preset's drive setting pushes as hard as
		//       it did.
		//   c = ceilingFloor + ceilingKnee / k (k = G - 1) is the ceiling. It
		//       runs off to infinity as the knob reaches 0, so the stage
		//       tends to a plain wire there instead of stepping in with a
		//       fixed amount of colour, and settles on ceilingFloor as the
		//       knob rises.
		// At exactly 0 the oversampler is skipped: no cost. The dry path waits
		// as long as the driven one takes and driveFade crosses between them,
		// so a knob or an automation lane crossing zero mid-note never ticks.
		StereoSample applyDrive(const StereoSample &raw) {
			float d = sampleParameters.overdrive;
			driveLimit = 0.f;
			if (!driveFade.step(d > 0.f)) {
				return StereoSample{ driveLeft.bypass(raw.left), driveRight.bypass(raw.right) };
			}

			bool linear = d <= 0.f;
			float ceiling = 1.f;
			float gainOverCeiling = 1.f;
			if (!linear) {
				float gain = (1.f + d) / (1.f - d);
				ceiling = PolyticksConstants::driveCeilingFloor
					+ PolyticksConstants::driveCeilingKnee / (gain - 1.f);
				gainOverCeiling = gain / ceiling;
				driveLimit = ceiling * PolyticksConstants::driveLimitRatio;
			}
			auto shape = [=](float x) {
				return linear ? x : ceiling * Waveshaper::tanhPade(x * gainOverCeiling);
			};
			float wetLeft = driveLeft.process(raw.left, shape);
			float wetRight = driveRight.process(raw.right, shape);
			StereoSample dry{ driveLeft.dry(), driveRight.dry() };
			float blend = driveFade.level();
			return StereoSample{
				dry.left + blend * (wetLeft - dry.left),
				dry.right + blend * (wetRight - dry.right),
			};
		}

		// Ring modulation, hard sync and phase modulation all generate content
		// well above Nyquist, so in those routings the oscillators run at twice
		// the sample rate and each channel is decimated back down.
		StereoSample computeOversampledOscPair() {
			StereoSample first = computeOscPair();
			StereoSample second = computeOscPair();
			return StereoSample{
				decimatorLeft.decimate(first.left, second.left),
				decimatorRight.decimate(first.right, second.right),
			};
		}

		// The unison stack: the main pair plus the copies in play, each at
		// its own detune ratio and stereo gains. With UNISON at 1 the ratio
		// and both gains are exactly 1.f and no copy runs, so the output is
		// bit-identical to the single pair it replaces.
		StereoSample computeOscPair() {
			float frequency = sampleParameters.frequency;
			StereoSample pair = computePair(osc1, osc2, frequency * mainRatio);
			StereoSample out{ pair.left * mainGain.left, pair.right * mainGain.right };
			for (int i = 0; i < activeExtras; ++i) {
				UnisonCopy &copy = extras[i];
				pair = computePair(copy.osc1, copy.osc2, frequency * copy.ratio);
				out.left += pair.left * copy.gain.left;
				out.right += pair.right * copy.gain.right;
			}
			return out;
		}

		StereoSample computePair(Oscillator::Kernel &osc1, Oscillator::Kernel &osc2, float frequency) {
			float osc1Sample = osc1.nextSample(frequency);
			float osc2Sample = 0.f;

			switch (routing) {
				case OscRouting::MIX:
					osc2Sample = osc2.nextSample(frequency);
					break;
				case OscRouting::RING:
					// x2 compensates for the product of two half-scale oscillators.
					osc2Sample = 2.f * osc1Sample * osc2.nextSample(frequency);
					break;
				case OscRouting::SYNC:
					osc2Sample = osc2.nextSample(frequency) + osc2.takeSyncTail();
					if (osc1.didWrap()) {
						osc2Sample += osc2.hardSync(osc1.wrapFraction());
					}
					break;
				case OscRouting::FM:
					osc2Sample = osc2.nextSample(frequency, osc1Sample * fmIndex);
					break;
			}

			// mix 0 is always the routing's primary output. For MIX, RING and
			// SYNC that is osc1. For FM it is the carrier: the raw modulator is
			// not a useful sound on its own, so the roles swap and mix blends
			// the modulator back in rather than out.
			float primary = osc1Sample;
			float secondary = osc2Sample;
			if (routing == OscRouting::FM) {
				primary = osc2Sample;
				secondary = osc1Sample;
			}

			float a = primary * sampleParameters.osc1Amplitude;
			float b = secondary * sampleParameters.osc2Gain;

			// Opposing pan positions on the two oscillators: combined with the
			// osc2 cent detune this buys real stereo width without a second
			// oscillator pair. At width 0 both gains are 1 and this collapses
			// back to the original mono sum.
			return StereoSample{
				a * osc1Pan.left + b * osc2Pan.left,
				a * osc1Pan.right + b * osc2Pan.right,
			};
		}

		// Where copy `slot` of `count` sits, -1..1. Slots run from the
		// centre outwards (0 is the main pair), so raising the count fades
		// new copies in at the edges and never moves the one on pitch.
		// Odd counts keep a copy dead centre; even counts straddle it.
		static float unisonPosition(int slot, int count) {
			if (count < 2) return 0.f;
			float span = static_cast<float>(count - 1);
			if (count & 1) {
				if (slot == 0) return 0.f;
				float magnitude = static_cast<float>((slot + 1) / 2) * 2.f / span;
				return (slot & 1) ? -magnitude : magnitude;
			}
			float magnitude = static_cast<float>(2 * (slot / 2) + 1) / span;
			return (slot & 1) ? magnitude : -magnitude;
		}

		// Per block: every copy's detune ratio and stereo gain targets.
		//   detune  the copies bunch towards the centre (|position|^shape)
		//           and the sharp side sits a hair short of the flat one.
		//           Evenly spaced, mirrored detunes all drift back into
		//           phase together and the whole stack swells and collapses
		//           on a fixed cycle; uneven spacing never realigns.
		//   pan     by distance from the centre, sides alternating with each
		//           pair outwards, so both channels carry flat AND sharp
		//           copies (flat-left / sharp-right pulls the image
		//           sideways as the detune opens).
		//   level   1/sqrt(count): detuned copies are uncorrelated, so the
		//           stack holds the power of the one oscillator it replaces
		//           — UNISON thickens and widens, the level stays put.
		void layoutUnison(int count, float cents, float spread) {
			count = std::max(1, std::min(count, PolyticksConstants::unisonMaxVoices));
			float level = 1.f / std::sqrt(static_cast<float>(count));
			int rendered = 0;
			for (int slot = 0; slot < PolyticksConstants::unisonMaxVoices; ++slot) {
				float &ratio = (slot == 0) ? mainRatio : extras[slot - 1].ratio;
				PanGains &target = (slot == 0) ? mainTarget : extras[slot - 1].target;
				const PanGains &gain = (slot == 0) ? mainGain : extras[slot - 1].gain;
				PanGains next{ 0.f, 0.f };
				if (count == 1) {
					// Exactly the single pair: unit ratio, unit gains.
					if (slot == 0) {
						ratio = 1.f;
						next = PanGains{ 1.f, 1.f };
					}
				} else if (slot < count) {
					float position = unisonPosition(slot, count);
					float magnitude = std::fabs(position);
					float detune = std::pow(magnitude, PolyticksConstants::unisonDetuneShape);
					detune = (position < 0.f) ? -detune : detune * PolyticksConstants::unisonAsymmetry;
					ratio = (detune == 0.f) ? 1.f : std::exp2(cents * detune * (1.f / 1200.f));
					// Pair index from the centre; odd pairs swap sides.
					int pair = (count & 1) ? (slot + 1) / 2 : slot / 2;
					float side = (pair & 1) ? -position : position;
					PanGains pan = computePanGains(side * spread);
					next = PanGains{ level * pan.left, level * pan.right };
				}
				if (next.left != target.left || next.right != target.right) {
					target = next;
					unisonMoving = true;
				}
				if (slot > 0 && (target.left != 0.f || target.right != 0.f
				                 || gain.left != 0.f || gain.right != 0.f)) {
					rendered = slot;
				}
			}
			activeExtras = rendered;
		}

		// Per sample: gains glide to their targets (~5 ms), so stepping the
		// count or sweeping the spread mid-note never clicks. A fresh voice
		// is born on its targets. Costs nothing once settled.
		void advanceUnisonGains() {
			if (unisonSnap) {
				mainGain = mainTarget;
				for (auto &copy : extras) copy.gain = copy.target;
				unisonSnap = false;
				unisonMoving = false;
				return;
			}
			if (!unisonMoving) return;
			bool moving = glideGain(mainGain, mainTarget, unisonAlpha);
			for (auto &copy : extras) {
				moving = glideGain(copy.gain, copy.target, unisonAlpha) || moving;
			}
			unisonMoving = moving;
		}

		// Per sample: what a note brings to a voice that is already sounding
		// (a pitch struck again in its release, any mono note) glides in over
		// ~10 ms. In one sample it stepped by up to 0.24. A voice that starts
		// from a full reset is born on both, so its attack stays percussive.
		void advanceNote() {
			glideGain(velocity, velocityTarget, noteAlpha);
			glideGain(voicePan, voicePanTarget, noteAlpha);
		}

		bool glideGain(PanGains &gain, const PanGains &target, float alpha) const {
			bool left = glideGain(gain.left, target.left, alpha);
			bool right = glideGain(gain.right, target.right, alpha);
			return left || right;
		}

		// Lands exactly on the target (a one-pole alone never does), so a
		// settled gain of 1 or 0 is bit-exact.
		bool glideGain(float &gain, float target, float alpha) const {
			if (gain == target) return false;
			gain += alpha * (target - gain);
			if (std::fabs(target - gain) < 1e-5f) {
				gain = target;
				return false;
			}
			return true;
		}

		void applyModulations() {
			// Pitch drift: block-cached ratio (see process); exactly 1.f at
			// depth 0, so the multiply leaves old presets bit-identical.
			sampleParameters.frequency *= driftRatio;
			// Synced: the phase is forced from the master clock (advanced per
			// sample from the block-start seed), so every voice of a chord
			// wobbles together on the shared downbeat and PHASE_DRIFT's
			// randomised LFO start phases are naturally inert.
			float lfo1Raw;
			if (lfo1Synced) {
				lfo1Raw = lfo1.nextSampleAt(lfo1SyncPhase, lfo1SyncHz);
				lfo1SyncPhase += lfo1SyncInc;
				if (lfo1SyncPhase >= 1.f) lfo1SyncPhase -= 1.f;
			} else {
				lfo1Raw = lfo1.nextSample(sampleParameters.lfo1Frequency);
			}
			float lfo2Raw;
			if (lfo2Synced) {
				lfo2Raw = lfo2.nextSampleAt(lfo2SyncPhase, lfo2SyncHz);
				lfo2SyncPhase += lfo2SyncInc;
				if (lfo2SyncPhase >= 1.f) lfo2SyncPhase -= 1.f;
			} else {
				lfo2Raw = lfo2.nextSample(sampleParameters.lfo2Frequency);
			}
			float lfo1Mod = sampleParameters.lfo1ModAmount * lfo1Raw;
			float lfo2Mod = sampleParameters.lfo2ModAmount * lfo2Raw;
			// CUT VEL scales the envelope's depth by velocity rather than
			// adding a constant offset — a static filter opening is not
			// velocity sensitivity.
			float velAmount = sampleParameters.cutoffEnvelopeVelocity;
			float cutoffMod = sampleParameters.cutoffEnvelopeAmount
				* (1.f - velAmount + velAmount * velocity)
				* cutoffEnvelope.nextLevel();
			applyLFO(lfo1Destination, lfo1Mod);
			applyLFO(lfo2Destination, lfo2Mod);
			sampleParameters.cutoff = cutoffRange.clamp(sampleParameters.cutoff + cutoffMod);
			// Derive the crossfade AFTER modulation: an LFO on the mix
			// otherwise amplitude-modulates osc2 over a stale osc1 instead of
			// crossfading, and the total level pumps.
			// Equal-power (cos/sin), not linear: two detuned oscillators are
			// uncorrelated, so a linear 50/50 blend summed to half the power
			// of either alone (measured -4 dB) — detuning, the fat move, was
			// the quiet setting. Both ends are exact (1/0 and 0/1), so a
			// patch with the mix at either end is untouched.
			float mixAngle = sampleParameters.osc2Amplitude * Constants::halfPi;
			sampleParameters.osc1Amplitude = Oscillator::SineTable::lookup(mixAngle + Constants::halfPi);
			sampleParameters.osc2Gain = Oscillator::SineTable::lookup(mixAngle);
		}

		void applyLFO(LfoDestination destination, float mod) {
			switch (destination) {
				case LfoDestination::FREQUENCY:
					// Exponential (semitone) pitch modulation: the old linear
					// form swung -12/+7 semitones from the same excursion and
					// could reach 0 Hz. +/-7 semitones at full depth.
					sampleParameters.frequency *= std::exp2(mod * (7.f / 12.f));
					break;
				case LfoDestination::CUTOFF:
					sampleParameters.cutoff = cutoffRange.clamp(sampleParameters.cutoff + mod);
					break;
				case LfoDestination::RESONANCE:
					sampleParameters.resonance = resonanceRange.clamp(sampleParameters.resonance + mod);
					break;
				case LfoDestination::OSCILLATOR_MIX:
					sampleParameters.osc2Amplitude = zeroOneRange.clamp(sampleParameters.osc2Amplitude + mod);
					break;
				case LfoDestination::OSC1_CYCLE:
					sampleParameters.osc1Cycle = pulseWidthSafeRange.clamp(sampleParameters.osc1Cycle + mod);
					break;
				case LfoDestination::OSC2_CYCLE:
					sampleParameters.osc2Cycle = pulseWidthSafeRange.clamp(sampleParameters.osc2Cycle + mod);
					break;
			}
		}

		void startIfNecessary() {
			if (state == State::DISPOSED) {
				amplitudeEnvelope.enterAttackStage();
				cutoffEnvelope.enterAttackStage();
				state = State::STARTED;
			}
		}

		void stopIfNecessary() {
			if (state == State::STOPPING && amplitudeEnvelope.isDone()) {
				state = State::STOPPED;
			}
			// A held note whose envelope has decayed to effective silence
			// (sustain ~0) otherwise renders at full cost forever. 50 ms of
			// sustained silence retires the voice; the engine's normal
			// allocation paths take over from there.
			if (state == State::STARTED && lastEnvLevel < 1e-5f) {
				if (++silentSamples > static_cast<int>(sampleRate * 0.05f)) {
					state = State::STOPPED;
				}
			} else {
				silentSamples = 0;
			}
		}

		Oscillator::Kernel osc1;
		Oscillator::Kernel osc2;

		// Unison: the main pair above is slot 0; these are slots 1..max-1.
		struct UnisonCopy {
			Oscillator::Kernel osc1;
			Oscillator::Kernel osc2;
			float ratio = 1.f;
			PanGains target{ 0.f, 0.f };
			PanGains gain{ 0.f, 0.f };

			explicit UnisonCopy(float sampleRate) :
				osc1(Oscillator::Kernel{ sampleRate }),
				osc2(Oscillator::Kernel{ sampleRate }) {}
		};
		std::vector<UnisonCopy> extras;
		// Copies to render this block: those in the stack or still fading out.
		int activeExtras = 0;
		float mainRatio = 1.f;
		PanGains mainTarget;
		PanGains mainGain;
		float unisonAlpha;
		bool unisonSnap = true;
		bool unisonMoving = false;

		Oscillator::NoiseKernel noise;
		SubOsc subOsc;

		LFOKernel lfo1;
		LfoDestination lfo1Destination = LfoDestination::FREQUENCY;
		bool lfo1Synced = false;
		float lfo1SyncPhase = 0.f;
		float lfo1SyncInc = 0.f;
		float lfo1SyncHz = 1.f;

		LFOKernel lfo2;
		LfoDestination lfo2Destination = LfoDestination::FREQUENCY;
		bool lfo2Synced = false;
		float lfo2SyncPhase = 0.f;
		float lfo2SyncInc = 0.f;
		float lfo2SyncHz = 1.f;

		// Continuous pitch drift (dsp/drift.h), one kernel per voice.
		DriftKernel drift;
		float driftCents = 0.f;
		float driftRatio = 1.f;

		Envelope::Kernel amplitudeEnvelope;

		Filter::SVFStereoKernel filter;
		DCBlocker dcBlockerLeft;
		DCBlocker dcBlockerRight;

		HalfBandDecimator decimatorLeft;
		HalfBandDecimator decimatorRight;

		// Sub and noise, held back to meet the decimated pair (computeRawSample).
		static constexpr int CENTRE_LINE = HalfBand::DECIMATOR_DELAY + 1;
		std::array<float, CENTRE_LINE> centreLine{};
		int centreIndex = 0;

		// Pre-filter drive (applyDrive).
		Oversampler2x driveLeft;
		Oversampler2x driveRight;
		OversamplerFade driveFade;
		// Post-filter soft-limit ceiling for this sample; 0 = off.
		float driveLimit = 0.f;

		Envelope::Kernel cutoffEnvelope;

		State state;
		float lastEnvLevel = 1.f;
		int silentSamples = 0;

		SampleParameters sampleParameters;

		OscRouting routing = OscRouting::MIX;
		float fmIndex = 0.f;
		float subLevel = PolyticksConstants::subOscPresence;
		PanGains osc1Pan;
		PanGains osc2Pan;

		// The note's velocity and place in the field: where they are now and
		// where the note wants them (advanceNote).
		float noteAlpha;
		bool noteSnap = true;
		float velocity = 1.f;
		float velocityTarget = 1.f;
		PanGains voicePan;
		PanGains voicePanTarget;

		float sampleRate;
		unsigned renderFrames;
	};

} // namespace Voice
} // namespace wasm_audio
