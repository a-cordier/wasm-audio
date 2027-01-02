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

#include "voice-kernel.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <utility>
#include <vector>

namespace wasm_audio {

enum class ParamId : int {
	OSC1_MODE = 0,
	OSC2_MODE,
	FILTER_MODE,
	LFO1_MODE,
	LFO1_DESTINATION,
	LFO2_MODE,
	LFO2_DESTINATION,
	AMPLITUDE_ATTACK,
	AMPLITUDE_DECAY,
	AMPLITUDE_SUSTAIN,
	AMPLITUDE_RELEASE,
	OSC1_SEMI_SHIFT,
	OSC1_CENT_SHIFT,
	OSC1_CYCLE,
	OSC2_SEMI_SHIFT,
	OSC2_CENT_SHIFT,
	OSC2_CYCLE,
	OSC2_AMPLITUDE,
	NOISE_LEVEL,
	CUTOFF,
	RESONANCE,
	DRIVE,
	CUTOFF_ENV_AMOUNT,
	CUTOFF_ENV_VELOCITY,
	CUTOFF_ENV_ATTACK,
	CUTOFF_ENV_DECAY,
	LFO1_FREQUENCY,
	LFO1_MOD_AMOUNT,
	LFO2_FREQUENCY,
	LFO2_MOD_AMOUNT,
	VOICE_MODE,
	GLIDE_TIME,
	RETRIGGER,
	OSC_ROUTING,
	FM_INDEX,
	SUB_LEVEL,
	STEREO_SPREAD,
	STEREO_WIDTH,
	PHASE_DRIFT,
	LFO1_SYNC,
	LFO1_DIV,
	LFO2_SYNC,
	LFO2_DIV,
	PITCH_DRIFT,
	UNISON_VOICES, // discrete: copies of the oscillator pair per note, 1..7
	UNISON_DETUNE,
	UNISON_SPREAD,
	// Explicit value so the check:conventions regex sees this layer too
	// (an implicit trailing member is invisible to it). Append-only.
	PARAM_COUNT = 47,
};

class SynthEngine {
	static constexpr int MAX_VOICES = 16;
	static constexpr unsigned MAX_FRAMES = 128;
	static constexpr int NUM_PARAMS = static_cast<int>(ParamId::PARAM_COUNT);

	struct VoiceSlot {
		Voice::Kernel *kernel;
		int midiNote = -1;
		bool active = false;
		bool releasing = false;
		float frequency = 440.f;
		float velocity = 127.f;
		uint64_t age = 0;
		float frequencyBuf[MAX_FRAMES] = {};
		// Polyphony compensation, per voice (see compAlpha below).
		float compGain = 1.f;
		bool compSnap = true;
		// Whether the note has been heard: one stolen before its first block
		// leaves nothing to fade.
		bool sounded = false;

		// The second kernel, for steals (handOver): the stolen note renders
		// one more block on it, fading to zero under the new one. A slot can
		// lose only one heard note per block, so one spare each is enough
		// whatever a chord steals at once. Idle, it costs nothing.
		Voice::Kernel *spare;
		bool fading = false;
		int fadeNote = -1;
		float fadeFrequency = 440.f;
		float fadeVelocity = 127.f;
		float fadeCompGain = 1.f;

		VoiceSlot(Voice::Kernel *kernel, Voice::Kernel *spare)
			: kernel(kernel), spare(spare) {}
	};

	// One per voice, then the spares. A spare is a COPY of its slot's kernel: a
	// constructor draws noise, phase and drift seeds from counters the whole
	// instance shares, so 16 more of them would move every note's noise.
	std::vector<Voice::Kernel> kernels;
	std::vector<VoiceSlot> voices;
	float params[NUM_PARAMS] = {};

	float osc2AmplitudeBuf[MAX_FRAMES] = {};
	float noiseLevelBuf[MAX_FRAMES] = {};
	float cutoffBuf[MAX_FRAMES] = {};
	float resonanceBuf[MAX_FRAMES] = {};
	float driveBuf[MAX_FRAMES] = {};
	float lfo1FrequencyBuf[MAX_FRAMES] = {};
	float lfo1ModAmountBuf[MAX_FRAMES] = {};
	float lfo2FrequencyBuf[MAX_FRAMES] = {};
	float lfo2ModAmountBuf[MAX_FRAMES] = {};

	// Two planar channels, laid out exactly as Voice::Kernel::process writes them.
	float voiceOutputBuf[2 * MAX_FRAMES] = {};

	unsigned renderFrames;
	float sampleRate;
	uint64_t noteCounter = 0;

	// Previous-block values for the ramped parameter buffers, raw 0-127.
	float lastOsc2Amplitude = 0.f;
	float lastNoiseLevel = 0.f;
	float lastCutoff = 0.f;
	float lastResonance = 0.f;
	float lastDrive = 0.f;
	float lastLfo1Frequency = 0.f;
	float lastLfo1ModAmount = 0.f;
	float lastLfo2Frequency = 0.f;
	float lastLfo2ModAmount = 0.f;
	float smoothedSpread = 0.f;
	float smoothedWidth = 0.f;
	float smoothedUnisonDetune = 0.f;
	float smoothedUnisonSpread = 0.f;

	// Polyphony compensation: the voice sum is scaled by 1/sqrt(N), so
	// chords grow roughly equal-power (+~4 dB for six notes) instead of
	// linearly (+13 dB measured) and stop towering over the mono
	// instruments. N is the number of voices that MATTER, not a head-count
	// (see process): a dying release tail no longer ducks the note played
	// over it.
	// The gain is held PER VOICE. A sounding voice glides to the new target
	// (one-pole, ~20 ms), so notes joining or leaving never step its level;
	// a voice starting from silence is BORN at the target (VoiceSlot
	// compSnap), because it has no level to step. With one shared, smoothed
	// gain a chord struck in one block played its first milliseconds
	// uncompensated: six phase-locked saws peaked at +11.3 dBFS (measured)
	// before the gain came down.
	float compAlpha = 0.001f;
	float compBuf[MAX_FRAMES] = {};

	// A stolen note's way out: half a cosine over one block (2.7 ms at 48 kHz).
	float fadeOut[MAX_FRAMES] = {};

	static constexpr int NOTE_STACK_SIZE = 16;
	int noteStack[NOTE_STACK_SIZE] = {};
	float noteStackFreq[NOTE_STACK_SIZE] = {};
	int noteStackTop = -1;
	float glideFrom = 440.f;
	float glideTo = 440.f;
	float glidePhase = 1.f;

	// Master-clock feed (setClock): beats at block start + tempo. The 120
	// default keeps a synced LFO musical before the first clock message.
	double clockBeats = 0.0;
	double clockBpm = 120.0;

public:
	SynthEngine(float sr, float rf)
		: renderFrames(std::min(static_cast<unsigned>(rf), MAX_FRAMES)), sampleRate(sr) {
		compAlpha = 1.f - std::exp(-1.f / (0.020f * sr));
		for (unsigned s = 0; s < renderFrames; ++s) {
			fadeOut[s] = 0.5f + 0.5f * std::cos(Constants::pi * (s + 1) / renderFrames);
		}
		kernels.reserve(2 * MAX_VOICES); // the slots point into it
		for (int i = 0; i < MAX_VOICES; ++i) {
			// Must be the clamped count: the voice writes its stereo pair at a
			// stride of renderFrames into voiceOutputBuf, which is sized for
			// MAX_FRAMES per channel.
			kernels.emplace_back(sr, static_cast<float>(renderFrames));
		}
		for (int i = 0; i < MAX_VOICES; ++i) {
			kernels.push_back(Voice::Kernel(kernels[i]));
		}
		voices.reserve(MAX_VOICES);
		for (int i = 0; i < MAX_VOICES; ++i) {
			voices.emplace_back(&kernels[i], &kernels[MAX_VOICES + i]);
		}
	}

	void noteOn(int midi, float frequency, float velocity) {
		if (isMono()) {
			monoNoteOn(midi, frequency, velocity);
		} else {
			polyNoteOn(midi, frequency, velocity);
		}
	}

	void noteOff(int midi) {
		if (isMono()) {
			monoNoteOff(midi);
		} else {
			polyNoteOff(midi);
		}
	}

	void setParam(int paramId, float value) {
		if (paramId < 0 || paramId >= NUM_PARAMS) return;

		float prev = params[paramId];
		// The wire contract is raw 0-127 (GLIDE_TIME's 0-1 sits inside it);
		// clamping keeps a misrouted CC or corrupt preset out of the mappings.
		params[paramId] = std::clamp(value, 0.f, 127.f);

		if (paramId == pi(ParamId::VOICE_MODE) && prev != params[paramId]) {
			onVoiceModeChanged();
		}
	}

	// Master-clock feed, called once per block by the processor: beats
	// elapsed since the shared anchor at THIS block's start plus the master
	// tempo. Synced LFO phase is an absolute readout of it (monolog's rule).
	void setClock(double beats, double bpm) {
		clockBeats = beats;
		clockBpm = bpm;
	}

	void process(uintptr_t outputPtr, unsigned channelCount) {
		float *output = reinterpret_cast<float *>(outputPtr);

		// The voice renders a stereo pair; anything beyond that is filled by
		// copying at the end.
		unsigned stereoChannels = std::min(channelCount, 2u);
		std::fill(output, output + renderFrames * stereoChannels, 0.f);

		// Ramped, not constant-filled: a knob/CC step spreads over the block
		// (~2.7 ms) instead of landing as a discontinuity at the boundary —
		// one integer cutoff step is otherwise a ~semitone jump ("zipper").
		rampBuf(osc2AmplitudeBuf, lastOsc2Amplitude, params[pi(ParamId::OSC2_AMPLITUDE)]);
		rampBuf(noiseLevelBuf, lastNoiseLevel, params[pi(ParamId::NOISE_LEVEL)]);
		rampBuf(cutoffBuf, lastCutoff, params[pi(ParamId::CUTOFF)]);
		rampBuf(resonanceBuf, lastResonance, params[pi(ParamId::RESONANCE)]);
		rampBuf(driveBuf, lastDrive, params[pi(ParamId::DRIVE)]);
		rampBuf(lfo1FrequencyBuf, lastLfo1Frequency, params[pi(ParamId::LFO1_FREQUENCY)]);
		rampBuf(lfo1ModAmountBuf, lastLfo1ModAmount, params[pi(ParamId::LFO1_MOD_AMOUNT)]);
		rampBuf(lfo2FrequencyBuf, lastLfo2Frequency, params[pi(ParamId::LFO2_FREQUENCY)]);
		rampBuf(lfo2ModAmountBuf, lastLfo2ModAmount, params[pi(ParamId::LFO2_MOD_AMOUNT)]);

		// The stereo field moves at block rate (its trig stays per block), but
		// through a one-pole so width/spread knob steps glide over ~10 ms
		// instead of snapping the pan gains.
		smoothedSpread += 0.3f * (params[pi(ParamId::STEREO_SPREAD)] - smoothedSpread);
		smoothedWidth += 0.3f * (params[pi(ParamId::STEREO_WIDTH)] - smoothedWidth);
		smoothedUnisonDetune += 0.3f * (params[pi(ParamId::UNISON_DETUNE)] - smoothedUnisonDetune);
		smoothedUnisonSpread += 0.3f * (params[pi(ParamId::UNISON_SPREAD)] - smoothedUnisonSpread);
		// A raw 0 (an engine that has not been sent the param yet) reads
		// as 1: unison off.
		uint32_t unisonVoices = static_cast<uint32_t>(std::clamp(
			std::lround(params[pi(ParamId::UNISON_VOICES)]), 1L,
			static_cast<long>(PolyticksConstants::unisonMaxVoices)));

		// Effective voice count = total envelope power over the loudest
		// voice's power (a participation ratio). Voices at the same level
		// count one each, so a chord is compensated exactly as before and —
		// because the ratio ignores a common scale — its own decay is never
		// "compensated" back up. A tail at a tenth of the level counts a
		// hundredth of a voice: counting heads, a 16th-note line with any
		// release played every note 2-4 dB under the first (measured).
		// A stolen note on its way out is not counted: it is gone within the
		// block, and the note that replaces it is born on the level it keeps.
		float envPower = 0.f;
		float loudestPower = 0.f;
		for (auto &slot : voices) {
			if (!slot.active) continue;
			float level = slot.kernel->envelopeLevel();
			float power = level * level;
			envPower += power;
			loudestPower = std::max(loudestPower, power);
		}
		float effectiveVoices = (loudestPower > 1e-10f) ? envPower / loudestPower : 1.f;
		float compTarget = 1.f / std::sqrt(std::max(1.f, effectiveVoices));

		// Tempo sync, once per block and shared by every voice: each synced
		// LFO's absolute clock phase at block start + per-sample increment.
		SyncState lfo1Sync = computeSync(ParamId::LFO1_SYNC, ParamId::LFO1_DIV);
		SyncState lfo2Sync = computeSync(ParamId::LFO2_SYNC, ParamId::LFO2_DIV);

		// Everything a voice reads that does not depend on its note.
		Voice::ParameterBlock block;
		block.osc1Mode = pui(ParamId::OSC1_MODE);
		block.osc2Mode = pui(ParamId::OSC2_MODE);
		block.filterMode = pui(ParamId::FILTER_MODE);
		block.lfo1Mode = pui(ParamId::LFO1_MODE);
		block.lfo1Destination = pui(ParamId::LFO1_DESTINATION);
		block.lfo2Mode = pui(ParamId::LFO2_MODE);
		block.lfo2Destination = pui(ParamId::LFO2_DESTINATION);
		block.amplitudeAttack = params[pi(ParamId::AMPLITUDE_ATTACK)];
		block.amplitudeDecay = params[pi(ParamId::AMPLITUDE_DECAY)];
		block.amplitudeSustain = params[pi(ParamId::AMPLITUDE_SUSTAIN)];
		block.amplitudeRelease = params[pi(ParamId::AMPLITUDE_RELEASE)];
		block.osc1SemiShift = params[pi(ParamId::OSC1_SEMI_SHIFT)];
		block.osc1CentShift = params[pi(ParamId::OSC1_CENT_SHIFT)];
		block.osc1Cycle = params[pi(ParamId::OSC1_CYCLE)];
		block.osc2SemiShift = params[pi(ParamId::OSC2_SEMI_SHIFT)];
		block.osc2CentShift = params[pi(ParamId::OSC2_CENT_SHIFT)];
		block.osc2Cycle = params[pi(ParamId::OSC2_CYCLE)];
		block.osc2AmplitudePtr = reinterpret_cast<uintptr_t>(osc2AmplitudeBuf);
		block.noiseLevelPtr = reinterpret_cast<uintptr_t>(noiseLevelBuf);
		block.cutoffPtr = reinterpret_cast<uintptr_t>(cutoffBuf);
		block.resonancePtr = reinterpret_cast<uintptr_t>(resonanceBuf);
		block.drivePtr = reinterpret_cast<uintptr_t>(driveBuf);
		block.cutoffEnvelopeAmount = params[pi(ParamId::CUTOFF_ENV_AMOUNT)];
		block.cutoffEnvelopeVelocity = params[pi(ParamId::CUTOFF_ENV_VELOCITY)];
		block.cutoffEnvelopeAttack = params[pi(ParamId::CUTOFF_ENV_ATTACK)];
		block.cutoffEnvelopeDecay = params[pi(ParamId::CUTOFF_ENV_DECAY)];
		block.lfo1FrequencyPtr = reinterpret_cast<uintptr_t>(lfo1FrequencyBuf);
		block.lfo1ModAmountPtr = reinterpret_cast<uintptr_t>(lfo1ModAmountBuf);
		block.lfo2FrequencyPtr = reinterpret_cast<uintptr_t>(lfo2FrequencyBuf);
		block.lfo2ModAmountPtr = reinterpret_cast<uintptr_t>(lfo2ModAmountBuf);
		block.oscRouting = pui(ParamId::OSC_ROUTING);
		block.fmIndex = params[pi(ParamId::FM_INDEX)];
		block.subLevel = params[pi(ParamId::SUB_LEVEL)];
		block.stereoWidth = smoothedWidth;
		block.lfo1Synced = lfo1Sync.on ? 1u : 0u;
		block.lfo1SyncPhase01 = lfo1Sync.phase01;
		block.lfo1SyncInc = lfo1Sync.incPerSample;
		block.lfo1SyncHz = lfo1Sync.hz;
		block.lfo2Synced = lfo2Sync.on ? 1u : 0u;
		block.lfo2SyncPhase01 = lfo2Sync.phase01;
		block.lfo2SyncInc = lfo2Sync.incPerSample;
		block.lfo2SyncHz = lfo2Sync.hz;
		block.pitchDrift = params[pi(ParamId::PITCH_DRIFT)];
		block.unisonVoices = unisonVoices;
		block.unisonDetune = smoothedUnisonDetune;
		block.unisonSpread = smoothedUnisonSpread;

		for (auto &slot : voices) {
			if (slot.fading) {
				renderFade(slot, block, output, stereoChannels);
				slot.fading = false;
			}
			if (!slot.active) continue;

			if (isMono() && &slot == &voices[0]) {
				updateMonoGlide();
			} else {
				fillBuf(slot.frequencyBuf, slot.frequency);
			}

			renderVoice(*slot.kernel, block, slot.midiNote, slot.velocity, slot.frequencyBuf, stereoChannels);
			slot.sounded = true;

			if (slot.compSnap) {
				slot.compGain = compTarget;
				slot.compSnap = false;
			}
			float gain = slot.compGain;
			for (unsigned s = 0; s < renderFrames; ++s) {
				gain += compAlpha * (compTarget - gain);
				compBuf[s] = gain;
			}
			slot.compGain = gain;

			addVoice(output, compBuf, stereoChannels);

			if (slot.kernel->isStopped()) {
				slot.active = false;
				slot.releasing = false;
				slot.midiNote = -1;
			}
		}

		for (unsigned ch = stereoChannels; ch < channelCount; ++ch) {
			unsigned sourceChannel = (stereoChannels > 1) ? (ch & 1u) : 0u;
			const float *source = output + sourceChannel * renderFrames;
			std::copy(source, source + renderFrames, output + ch * renderFrames);
		}
	}

private:
	static int pi(ParamId id) { return static_cast<int>(id); }
	uint32_t pui(ParamId id) { return static_cast<uint32_t>(params[pi(id)]); }

	// One block of one kernel into voiceOutputBuf.
	void renderVoice(Voice::Kernel &kernel, Voice::ParameterBlock &block, int midiNote, float velocity,
	                 float *frequencyBuf, unsigned stereoChannels) {
		block.velocity = velocity;
		block.frequencyPtr = reinterpret_cast<uintptr_t>(frequencyBuf);
		block.pan = voicePan(midiNote);
		kernel.setParameters(reinterpret_cast<uintptr_t>(&block));
		kernel.process(reinterpret_cast<uintptr_t>(voiceOutputBuf), stereoChannels);
	}

	// voiceOutputBuf onto the output, under a per-sample gain.
	void addVoice(float *output, const float *gains, unsigned stereoChannels) {
		for (unsigned ch = 0; ch < stereoChannels; ++ch) {
			const float *voiceChannel = voiceOutputBuf + ch * renderFrames;
			float *outputChannel = output + ch * renderFrames;
			for (unsigned s = 0; s < renderFrames; ++s) {
				outputChannel[s] += voiceChannel[s] * gains[s];
			}
		}
	}

	// The last block of a stolen note: its own pitch, velocity, place in the
	// field and level, under the fade.
	void renderFade(VoiceSlot &slot, Voice::ParameterBlock &block, float *output, unsigned stereoChannels) {
		fillBuf(slot.frequencyBuf, slot.fadeFrequency);
		renderVoice(*slot.spare, block, slot.fadeNote, slot.fadeVelocity, slot.frequencyBuf, stereoChannels);
		for (unsigned s = 0; s < renderFrames; ++s) {
			compBuf[s] = slot.fadeCompGain * fadeOut[s];
		}
		addVoice(output, compBuf, stereoChannels);
	}

	struct SyncState {
		bool on = false;
		float phase01 = 0.f;
		float incPerSample = 0.f;
		float hz = 1.f;
	};

	SyncState computeSync(ParamId syncId, ParamId divId) const {
		SyncState s;
		s.on = params[pi(syncId)] >= 0.5f;
		if (!s.on) return s;
		int divIdx = std::clamp(static_cast<int>(params[pi(divId)]), 0, kNumDivisions - 1);
		double divBeats = kDivBeats[divIdx];
		double cycles = clockBeats / divBeats;
		s.phase01 = static_cast<float>(cycles - std::floor(cycles));
		s.hz = static_cast<float>(clockBpm / (60.0 * divBeats));
		s.incPerSample = s.hz / sampleRate;
		return s;
	}

	bool isMono() const { return params[pi(ParamId::VOICE_MODE)] >= 0.5f; }
	bool isRetrigger() const { return params[pi(ParamId::RETRIGGER)] >= 0.5f; }

	float driftAmount() const {
		return zeroOneRange.map(params[pi(ParamId::PHASE_DRIFT)], midiRange);
	}

	// Voices are placed by pitch rather than by slot, so a given note always
	// lands in the same spot regardless of which voice happens to render it —
	// including after a steal. Two octaves either side of middle C reach the
	// edges of the field at full spread.
	float voicePan(int midiNote) const {
		if (midiNote < 0) return 0.f;
		float spread = zeroOneRange.map(smoothedSpread, midiRange);
		float offset = (static_cast<float>(midiNote) - 60.f) / 24.f;
		return std::max(-1.f, std::min(1.f, offset * spread));
	}

	float glideTimeSec() const {
		float t = params[pi(ParamId::GLIDE_TIME)];
		return t * t * 0.75f;
	}

	float currentGlideFreq() const {
		if (glidePhase >= 1.f) return glideTo;
		float logFrom = std::log(glideFrom);
		float logTo = std::log(glideTo);
		return std::exp(logFrom + (logTo - logFrom) * glidePhase);
	}

	void fillBuf(float *buf, float value) {
		std::fill(buf, buf + renderFrames, value);
	}

	// Linear per-block ramp from the previous block's value to the target.
	void rampBuf(float *buf, float &last, float target) {
		if (last == target) {
			std::fill(buf, buf + renderFrames, target);
			return;
		}
		float step = (target - last) / renderFrames;
		float v = last;
		for (unsigned s = 0; s < renderFrames; ++s) {
			v += step;
			buf[s] = v;
		}
		last = target;
	}

	void onVoiceModeChanged() {
		for (auto &slot : voices) {
			if (slot.active) {
				slot.kernel->enterReleaseStage();
				slot.releasing = true;
			}
		}
		noteStackTop = -1;
		glidePhase = 1.f;
	}

	// --- Poly voice allocation ---

	void polyNoteOn(int midi, float frequency, float velocity) {
		for (auto &slot : voices) {
			if (slot.active && slot.midiNote == midi) {
				if (slot.releasing) {
					// Still sounding: re-attack from the current level, no reset click.
					slot.kernel->retrigger();
					slot.releasing = false;
					slot.frequency = frequency;
					slot.velocity = velocity;
					slot.age = ++noteCounter;
				}
				return;
			}
		}

		// Free or stolen, the note starts on a silent kernel with the full
		// reset (repeatable phase-locked transients, its own attack).
		VoiceSlot *target = findFreeSlot();
		if (!target) {
			target = stealVoice();
			if (!target) return;
			handOver(*target);
		}
		target->kernel->reset(driftAmount());
		target->compSnap = true;
		target->sounded = false;
		target->midiNote = midi;
		target->active = true;
		target->releasing = false;
		target->frequency = frequency;
		target->velocity = velocity;
		target->age = ++noteCounter;
	}

	void polyNoteOff(int midi) {
		for (auto &slot : voices) {
			if (slot.active && slot.midiNote == midi && !slot.releasing) {
				slot.kernel->enterReleaseStage();
				slot.releasing = true;
				return;
			}
		}
	}

	// A steal: what sounds goes to the slot's spare kernel and fades there
	// (renderFade) while the new note starts at once on the other one. Taken
	// over in place, as it used to be, the voice jumped to the new note's
	// velocity and place in the field in one sample, and the note had no
	// attack of its own.
	void handOver(VoiceSlot &slot) {
		if (!slot.sounded) return;
		std::swap(slot.kernel, slot.spare);
		slot.fading = true;
		slot.fadeNote = slot.midiNote;
		slot.fadeFrequency = slot.frequency;
		slot.fadeVelocity = slot.velocity;
		slot.fadeCompGain = slot.compGain;
	}

	// --- Mono voice allocation (last-note priority) ---

	// One entry per pitch: a repeated note-on moves the held entry to the top.
	// A second entry would outlive the pitch's single note-off.
	void noteStackPush(int midi, float frequency) {
		noteStackRemove(midi);
		if (noteStackTop < NOTE_STACK_SIZE - 1) {
			++noteStackTop;
			noteStack[noteStackTop] = midi;
			noteStackFreq[noteStackTop] = frequency;
		}
	}

	void noteStackRemove(int midi) {
		for (int i = 0; i <= noteStackTop; ++i) {
			if (noteStack[i] == midi) {
				for (int j = i; j < noteStackTop; ++j) {
					noteStack[j] = noteStack[j + 1];
					noteStackFreq[j] = noteStackFreq[j + 1];
				}
				--noteStackTop;
				return;
			}
		}
	}

	VoiceSlot &monoSlot() { return voices[0]; }

	void monoNoteOn(int midi, float frequency, float velocity) {
		bool wasActive = monoSlot().active && !monoSlot().releasing;

		noteStackPush(midi, frequency);

		glideFrom = wasActive ? currentGlideFreq() : frequency;
		glideTo = frequency;
		glidePhase = (wasActive && glideTimeSec() > 0.f) ? 0.f : 1.f;

		bool wasSounding = monoSlot().active;

		monoSlot().midiNote = midi;
		monoSlot().active = true;
		monoSlot().releasing = false;
		monoSlot().velocity = velocity;
		monoSlot().age = ++noteCounter;

		if (!wasActive || isRetrigger()) {
			// Includes the release-tail case (active but releasing): the voice
			// is still audible, so re-attack instead of resetting to zero.
			if (wasSounding) {
				monoSlot().kernel->retrigger();
			} else {
				monoSlot().kernel->reset(driftAmount());
				monoSlot().compSnap = true;
				monoSlot().sounded = false;
			}
		}
	}

	void monoNoteOff(int midi) {
		noteStackRemove(midi);

		if (noteStackTop >= 0) {
			int prevMidi = noteStack[noteStackTop];
			float prevFreq = noteStackFreq[noteStackTop];

			glideFrom = currentGlideFreq();
			glideTo = prevFreq;
			glidePhase = (glideTimeSec() > 0.f) ? 0.f : 1.f;

			monoSlot().midiNote = prevMidi;

			if (isRetrigger()) {
				// The voice is sounding (we just fell back to a held note).
				monoSlot().kernel->retrigger();
			}
		} else {
			if (monoSlot().active && monoSlot().midiNote == midi && !monoSlot().releasing) {
				monoSlot().kernel->enterReleaseStage();
				monoSlot().releasing = true;
			}
		}
	}

	// --- Glide (exponential in pitch space) ---

	void updateMonoGlide() {
		if (glidePhase >= 1.f) {
			fillBuf(monoSlot().frequencyBuf, glideTo);
			monoSlot().frequency = glideTo;
			return;
		}

		float glideTime = glideTimeSec();
		float phaseIncPerSample = (glideTime > 0.f)
			? 1.f / (glideTime * sampleRate)
			: 1.f;

		float logFrom = std::log(glideFrom);
		float logTo = std::log(glideTo);

		for (unsigned s = 0; s < renderFrames; ++s) {
			glidePhase = std::min(glidePhase + phaseIncPerSample, 1.f);
			float logFreq = logFrom + (logTo - logFrom) * glidePhase;
			monoSlot().frequencyBuf[s] = std::exp(logFreq);
		}
		monoSlot().frequency = monoSlot().frequencyBuf[renderFrames - 1];
	}

	// --- Common ---

	VoiceSlot *findFreeSlot() {
		for (auto &slot : voices) {
			if (!slot.active) return &slot;
		}
		return nullptr;
	}

	VoiceSlot *stealVoice() {
		VoiceSlot *oldest = nullptr;
		for (auto &slot : voices) {
			if (slot.releasing && (!oldest || slot.age < oldest->age)) {
				oldest = &slot;
			}
		}
		if (oldest) return oldest;

		for (auto &slot : voices) {
			if (slot.active && (!oldest || slot.age < oldest->age)) {
				oldest = &slot;
			}
		}
		return oldest;
	}
};

} // namespace wasm_audio
