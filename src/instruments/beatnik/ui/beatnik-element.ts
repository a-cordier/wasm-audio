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

import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import type { Plugin } from "../../../core/types";
import { ControlID } from "../../../control/types";
import { BeatnikController } from "../beatnik-controller";
import { BeatnikState, SampleRef, createBeatnikState, sampleFields } from "../types/beatnik-state";
import { BeatnikEvent, BeatnikSamplesDetail } from "../types/beatnik-event";
import { DrumVoice } from "../types/beatnik-notes";
import { pressableStyles } from "../../../components/common/controls/pressable-styles";

import "../../../components/common/controls/knob-element";
import "../../../components/common/controls/control-learn-wrapper";
import "../../../components/common/lcd/lcd-element";

const FLASH_MS = 110;

// Note names in the C4 = 60 convention — matches sequels' step grid LCDs.
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (midi: number) => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

// A sample's TUNE in semitones — by hand from SMP_RAW_PER_ST and SMP_ST_MAX in
// beatnik-processor.js.
const RAW_PER_ST = 5;
const MAX_ST = 12;
const formatTune = (raw: number) => {
  const st = Math.round(Math.max(-MAX_ST, Math.min(MAX_ST, (raw - 64) / RAW_PER_ST)) * 10) / 10;
  return `${st > 0 ? "+" : ""}${(st || 0).toFixed(1)} ST`;
};
const parseTune = (text: string) => {
  const st = Number.parseFloat(text.replace(",", "."));
  return Number.isNaN(st) ? null : 64 + Math.max(-MAX_ST, Math.min(MAX_ST, st)) * RAW_PER_ST;
};

const sampleName = (name: string) => (name.replace(/\.[a-z0-9]{2,4}$/i, "") || name).toUpperCase();

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

/**
 * BEATNIK panel: one zone per voice (the camaïeu follows function = voice),
 * each headed by its trigger pad — the pad is the zone label AND the mouse
 * audition path, flashing on every trigger from any source.
 */
// Control defaults (U7: double-click resets to them) come from the
// device's default state — the no-arg factory IS the default patch.
const DEFAULTS = createBeatnikState();

@customElement("beatnik-element")
export class BeatnikElement extends LitElement {
  @property({ attribute: false })
  plugin?: Plugin;

  @property({ attribute: false })
  audioContext!: AudioContext;

  @state() private kick: BeatnikState["kick"] | null = null;
  @state() private snare: BeatnikState["snare"] | null = null;
  @state() private clap: BeatnikState["clap"] | null = null;
  @state() private hats: BeatnikState["hats"] | null = null;
  @state() private tom: BeatnikState["tom"] | null = null;
  @state() private rim: BeatnikState["rim"] | null = null;
  @state() private ride: BeatnikState["ride"] | null = null;
  @state() private crash: BeatnikState["crash"] | null = null;
  @state() private out: BeatnikState["out"] | null = null;
  @state() private samples: BeatnikSamplesDetail | null = null;
  @state() private flashing = new Set<DrumVoice>();
  /** The voice a file is being dragged over. */
  @state() private dropVoice: DrumVoice | null = null;

  @query(".file-input")
  private fileInput?: HTMLInputElement;
  /** The voice whose LOAD opened the file picker. */
  private loadingVoice: DrumVoice = "kick";

  private get controller(): BeatnikController {
    return this.plugin as BeatnikController;
  }

  // Stable handler identities so add/removeEventListener stay symmetric.
  private onKick = (e: Event) => { this.kick = { ...(e as CustomEvent).detail }; };
  private onSnare = (e: Event) => { this.snare = { ...(e as CustomEvent).detail }; };
  private onClap = (e: Event) => { this.clap = { ...(e as CustomEvent).detail }; };
  private onHats = (e: Event) => { this.hats = { ...(e as CustomEvent).detail }; };
  private onTom = (e: Event) => { this.tom = { ...(e as CustomEvent).detail }; };
  private onRim = (e: Event) => { this.rim = { ...(e as CustomEvent).detail }; };
  private onRide = (e: Event) => { this.ride = { ...(e as CustomEvent).detail }; };
  private onCrash = (e: Event) => { this.crash = { ...(e as CustomEvent).detail }; };
  private onOut = (e: Event) => { this.out = { ...(e as CustomEvent).detail }; };
  private onSamples = (e: Event) => { this.samples = (e as CustomEvent<BeatnikSamplesDetail>).detail; };
  private onTrigger = (e: Event) => {
    const voice = (e as CustomEvent).detail.voice as DrumVoice;
    const next = new Set(this.flashing);
    next.add(voice);
    this.flashing = next;
    setTimeout(() => {
      const after = new Set(this.flashing);
      after.delete(voice);
      this.flashing = after;
    }, FLASH_MS);
  };

  connectedCallback() {
    super.connectedCallback();
    if (!this.plugin) return;
    const s = this.controller.getState();
    this.kick = s.kick;
    this.snare = s.snare;
    this.clap = s.clap;
    this.hats = s.hats;
    this.tom = s.tom;
    this.rim = s.rim;
    this.ride = s.ride;
    this.crash = s.crash;
    this.out = s.out;
    this.samples = this.controller.getSamples();
    const c = this.controller;
    c.addEventListener(BeatnikEvent.KICK, this.onKick);
    c.addEventListener(BeatnikEvent.SNARE, this.onSnare);
    c.addEventListener(BeatnikEvent.CLAP, this.onClap);
    c.addEventListener(BeatnikEvent.HATS, this.onHats);
    c.addEventListener(BeatnikEvent.TOM, this.onTom);
    c.addEventListener(BeatnikEvent.RIM, this.onRim);
    c.addEventListener(BeatnikEvent.RIDE, this.onRide);
    c.addEventListener(BeatnikEvent.CRASH, this.onCrash);
    c.addEventListener(BeatnikEvent.OUT, this.onOut);
    c.addEventListener(BeatnikEvent.SAMPLES, this.onSamples);
    c.addEventListener(BeatnikEvent.TRIGGER, this.onTrigger);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (!this.plugin) return;
    const c = this.controller;
    c.removeEventListener(BeatnikEvent.KICK, this.onKick);
    c.removeEventListener(BeatnikEvent.SNARE, this.onSnare);
    c.removeEventListener(BeatnikEvent.CLAP, this.onClap);
    c.removeEventListener(BeatnikEvent.HATS, this.onHats);
    c.removeEventListener(BeatnikEvent.TOM, this.onTom);
    c.removeEventListener(BeatnikEvent.RIM, this.onRim);
    c.removeEventListener(BeatnikEvent.RIDE, this.onRide);
    c.removeEventListener(BeatnikEvent.CRASH, this.onCrash);
    c.removeEventListener(BeatnikEvent.OUT, this.onOut);
    c.removeEventListener(BeatnikEvent.SAMPLES, this.onSamples);
    c.removeEventListener(BeatnikEvent.TRIGGER, this.onTrigger);
  }

  render() {
    if (!this.kick || !this.snare || !this.clap || !this.hats || !this.tom || !this.out) return html``;
    if (!this.rim || !this.ride || !this.crash || !this.samples) return html``;
    return html`
      <div class="synth" @dragover=${this.onStrayFile}>
        <input class="file-input" type="file" accept="audio/*" @change=${this.onFilePick} />
        <div class="row top">
        <div
          class=${this.zoneClass("kick", "zone kick")}
          data-voice="kick"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("KICK", "kick")}
          ${this.noteSel("kick", this.kick.note.value)}
          ${this.sourceSel("kick")}
          <div class="knobs">
            ${this.sampleKnob("kick", "tune", "TUN", ControlID.DRM_KICK_TUNE, this.kick.tune.value, DEFAULTS.kick.tune.value)}
            ${this.synthKnob("kick", "PCH", ControlID.DRM_KICK_PUNCH, this.kick.punch.value, DEFAULTS.kick.punch.value, "pitch sweep + click")}
            ${this.sampleKnob("kick", "decay", "DEC", ControlID.DRM_KICK_DECAY, this.kick.decay.value, DEFAULTS.kick.decay.value)}
            ${this.sampleKnob("kick", "level", "LVL", ControlID.DRM_KICK_LEVEL, this.kick.level.value, DEFAULTS.kick.level.value)}
            ${this.synthKnob("kick", "DRV", ControlID.DRM_KICK_DRIVE, this.kick.drive.value, DEFAULTS.kick.drive.value, "body saturation")}
          </div>
          ${this.voiceButtons("kick", this.kick.route.value)}
        </div>

        <div
          class=${this.zoneClass("snare", "zone snare")}
          data-voice="snare"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("SNARE", "snare")}
          ${this.noteSel("snare", this.snare.note.value)}
          ${this.sourceSel("snare")}
          <div class="knobs">
            ${this.sampleKnob("snare", "tune", "TUN", ControlID.DRM_SNARE_TUNE, this.snare.tune.value, DEFAULTS.snare.tune.value)}
            ${this.synthKnob("snare", "SNP", ControlID.DRM_SNARE_SNAP, this.snare.snap.value, DEFAULTS.snare.snap.value, "noise / tone balance")}
            ${this.sampleKnob("snare", "decay", "DEC", ControlID.DRM_SNARE_DECAY, this.snare.decay.value, DEFAULTS.snare.decay.value)}
            ${this.sampleKnob("snare", "level", "LVL", ControlID.DRM_SNARE_LEVEL, this.snare.level.value, DEFAULTS.snare.level.value)}
          </div>
          ${this.voiceButtons("snare", this.snare.route.value)}
        </div>

        <div
          class=${this.zoneClass("clap", "zone clap")}
          data-voice="clap"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("CLAP", "clap")}
          ${this.noteSel("clap", this.clap.note.value)}
          ${this.sourceSel("clap")}
          <div class="knobs">
            ${this.sampleKnob("clap", "tune", "TON", ControlID.DRM_CLAP_TONE, this.clap.tone.value, DEFAULTS.clap.tone.value)}
            ${this.sampleKnob("clap", "decay", "DEC", ControlID.DRM_CLAP_DECAY, this.clap.decay.value, DEFAULTS.clap.decay.value)}
            ${this.sampleKnob("clap", "level", "LVL", ControlID.DRM_CLAP_LEVEL, this.clap.level.value, DEFAULTS.clap.level.value)}
          </div>
          ${this.voiceButtons("clap", this.clap.route.value)}
        </div>

        <div class="zone hats">
          <div class="hat-cols">
            <div
              class=${this.zoneClass("ch", "hat-col")}
              data-voice="ch"
              @dragover=${this.onFileOver}
              @dragleave=${this.onFileLeave}
              @drop=${this.onFileDrop}
            >
              ${this.pad("CH", "ch")}
              ${this.noteSel("ch", this.hats.chNote.value)}
              ${this.sourceSel("ch")}
              <div class="knobs">
                ${this.sampleKnob("ch", "tune", "TON", ControlID.DRM_CH_TONE, this.hats.tone.value, DEFAULTS.hats.tone.value, "metal bank tuning")}
                ${this.sampleKnob("ch", "decay", "DEC", ControlID.DRM_CH_DECAY, this.hats.chDecay.value, DEFAULTS.hats.chDecay.value)}
                ${this.sampleKnob("ch", "level", "LVL", ControlID.DRM_CH_LEVEL, this.hats.chLevel.value, DEFAULTS.hats.chLevel.value)}
              </div>
              ${this.voiceButtons("ch", this.hats.chRoute.value)}
            </div>
            <div
              class=${this.zoneClass("oh", "hat-col")}
              data-voice="oh"
              @dragover=${this.onFileOver}
              @dragleave=${this.onFileLeave}
              @drop=${this.onFileDrop}
            >
              ${this.pad("OH", "oh")}
              ${this.noteSel("oh", this.hats.ohNote.value)}
              ${this.sourceSel("oh")}
              <div class="knobs">
                ${this.sampleKnob("oh", "tune", "TON", ControlID.DRM_OH_TONE, this.hats.ohTone.value, DEFAULTS.hats.ohTone.value, "metal bank tuning")}
                ${this.sampleKnob("oh", "decay", "DEC", ControlID.DRM_OH_DECAY, this.hats.ohDecay.value, DEFAULTS.hats.ohDecay.value)}
                ${this.sampleKnob("oh", "level", "LVL", ControlID.DRM_OH_LEVEL, this.hats.ohLevel.value, DEFAULTS.hats.ohLevel.value)}
              </div>
              ${this.voiceButtons("oh", this.hats.ohRoute.value)}
            </div>
          </div>
        </div>
        </div>

        <div class="row bottom">
        <div
          class=${this.zoneClass("tom", "zone tom")}
          data-voice="tom"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("TOM", "tom")}
          ${this.noteSel("tom", this.tom.note.value, "receive note — ±2 play low / high")}
          ${this.sourceSel("tom")}
          <div class="knobs">
            ${this.sampleKnob("tom", "tune", "TUN", ControlID.DRM_TOM_TUNE, this.tom.tune.value, DEFAULTS.tom.tune.value)}
            ${this.sampleKnob("tom", "decay", "DEC", ControlID.DRM_TOM_DECAY, this.tom.decay.value, DEFAULTS.tom.decay.value)}
            ${this.sampleKnob("tom", "level", "LVL", ControlID.DRM_TOM_LEVEL, this.tom.level.value, DEFAULTS.tom.level.value)}
          </div>
          ${this.voiceButtons("tom", this.tom.route.value)}
        </div>

        <div
          class=${this.zoneClass("rim", "zone rim")}
          data-voice="rim"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("RIM", "rim")}
          ${this.noteSel("rim", this.rim.note.value)}
          ${this.sourceSel("rim")}
          <div class="knobs">
            ${this.sampleKnob("rim", "tune", "TUN", ControlID.DRM_RIM_TUNE, this.rim.tune.value, DEFAULTS.rim.tune.value)}
            ${this.sampleKnob("rim", "decay", "DEC", ControlID.DRM_RIM_DECAY, this.rim.decay.value, DEFAULTS.rim.decay.value)}
            ${this.sampleKnob("rim", "level", "LVL", ControlID.DRM_RIM_LEVEL, this.rim.level.value, DEFAULTS.rim.level.value)}
          </div>
          ${this.voiceButtons("rim", this.rim.route.value)}
        </div>

        <div
          class=${this.zoneClass("ride", "zone ride")}
          data-voice="ride"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("RIDE", "ride")}
          ${this.noteSel("ride", this.ride.note.value)}
          ${this.sourceSel("ride")}
          <div class="knobs">
            ${this.sampleKnob("ride", "tune", "TON", ControlID.DRM_RIDE_TONE, this.ride.tone.value, DEFAULTS.ride.tone.value)}
            ${this.sampleKnob("ride", "decay", "DEC", ControlID.DRM_RIDE_DECAY, this.ride.decay.value, DEFAULTS.ride.decay.value)}
            ${this.sampleKnob("ride", "level", "LVL", ControlID.DRM_RIDE_LEVEL, this.ride.level.value, DEFAULTS.ride.level.value)}
          </div>
          ${this.voiceButtons("ride", this.ride.route.value)}
        </div>

        <div
          class=${this.zoneClass("crash", "zone crash")}
          data-voice="crash"
          @dragover=${this.onFileOver}
          @dragleave=${this.onFileLeave}
          @drop=${this.onFileDrop}
        >
          ${this.pad("CRASH", "crash")}
          ${this.noteSel("crash", this.crash.note.value)}
          ${this.sourceSel("crash")}
          <div class="knobs">
            ${this.sampleKnob("crash", "tune", "TON", ControlID.DRM_CRASH_TONE, this.crash.tone.value, DEFAULTS.crash.tone.value)}
            ${this.sampleKnob("crash", "decay", "DEC", ControlID.DRM_CRASH_DECAY, this.crash.decay.value, DEFAULTS.crash.decay.value)}
            ${this.sampleKnob("crash", "level", "LVL", ControlID.DRM_CRASH_LEVEL, this.crash.level.value, DEFAULTS.crash.level.value)}
          </div>
          ${this.voiceButtons("crash", this.crash.route.value)}
        </div>

        <div class="zone out">
          <label class="zone-label">OUT</label>
          <div class="knobs">
            ${this.knob("ACC", ControlID.DRM_ACCENT, this.out.accent.value, DEFAULTS.out.accent.value, "velocity sensitivity")}
          </div>
        </div>
        </div>
      </div>
    `;
  }

  private pad(label: string, voice: DrumVoice) {
    return html`
      <button
        class=${classMap({ pad: true, lit: this.flashing.has(voice) })}
        title="trigger"
        @pointerdown=${() => this.controller.triggerVoice(voice)}
      >
        ${label}
      </button>
    `;
  }

  /** SOURCE stepper — SYNTH, the kit sounds, then the files loaded here. */
  private sourceSel(voice: DrumVoice) {
    const { text, title } = this.sourceDisplay(voice);
    const stuck = this.controller.sourcesFor(voice).length === 0;
    const step = (delta: number) => {
      this.controller.stepVoiceSource(voice, delta);
      this.notifyChange();
    };
    const button = (label: string, delta: number) => html`
      <button
        class="note-btn"
        ?disabled=${stuck}
        title=${stuck ? "no sample loaded on this device" : title}
        @click=${() => step(delta)}
      >${label}</button>
    `;
    return html`
      <div class=${classMap({ "note-sel": true, "source-sel": true, sampled: this.samples!.sampled[voice] })} title=${title}>
        ${button("-", -1)}
        <lcd-element .text=${text}></lcd-element>
        ${button("+", 1)}
      </div>
    `;
  }

  private sourceDisplay(voice: DrumVoice): { text: string; title: string } {
    const { status, voices, incoming } = this.samples!;
    const ref: SampleRef | undefined = voices[voice];
    switch (status[voice]) {
      case "too-big": return { text: "TOO BIG", title: "file over 16 MB" };
      case "error": return { text: "ERROR", title: "not a readable audio file" };
      case "missing": return { text: "MISSING", title: `${ref?.name}: not in this browser` };
    }
    const name = incoming[voice] ?? ref?.name;
    return name === undefined ? { text: "SYNTH", title: "sound source" } : { text: sampleName(name), title: name };
  }

  private voiceButtons(voice: DrumVoice, routed: number) {
    return html`
      <div class="voice-btns">
        <button class="route-btn" title="load an audio file" @click=${() => this.pickFile(voice)}>LOAD</button>
        ${this.routeBtn(voice, routed)}
      </div>
    `;
  }

  private pickFile(voice: DrumVoice) {
    this.loadingVoice = voice;
    this.fileInput?.click();
  }

  private onFilePick = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void this.loadFile(this.loadingVoice, file);
  };

  private async loadFile(voice: DrumVoice, file: File) {
    await this.controller.loadVoiceSample(voice, file);
    this.notifyChange();
  }

  /** Bubbling change: the shell debounces a session save on it. */
  private notifyChange() {
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  // --- Dropping a file on a voice. Only drags that carry files: a device
  // dragged from the rail passes through to the rack.

  private zoneClass(voice: DrumVoice, base: string) {
    return this.dropVoice === voice ? `${base} drop-target` : base;
  }

  private voiceUnder = (e: DragEvent) => (e.currentTarget as HTMLElement).dataset.voice as DrumVoice;

  private onFileOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = "copy";
    this.dropVoice = this.voiceUnder(e);
  };

  private onFileLeave = (e: DragEvent) => {
    // dragleave fires on every child transition: only leaving the zone counts.
    const to = e.relatedTarget as Node | null;
    if (to && (e.currentTarget as Node).contains(to)) return;
    if (this.dropVoice === this.voiceUnder(e)) this.dropVoice = null;
  };

  private onFileDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    this.dropVoice = null;
    const file = e.dataTransfer!.files[0];
    if (file) void this.loadFile(this.voiceUnder(e), file);
  };

  // Between two zones a file is refused: unhandled, the browser would open it
  // in place of the app.
  private onStrayFile = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  };

  /** Separate-out toggle: lit = the voice plays on its own mixer strip.
   * A full board refuses — the shell reverts the state and this unlights. */
  private routeBtn(voice: DrumVoice, routed: number) {
    return html`
      <button
        class=${classMap({ "route-btn": true, on: routed > 0 })}
        title="route to its own mixer strip"
        @click=${() => this.controller.setVoiceRouting(voice, !(routed > 0))}
      >
        STRIP
      </button>
    `;
  }

  /** Receive-note stepper — a discrete selector, so an LCD, not a knob. */
  private noteSel(voice: DrumVoice, value: number, title = "receive note") {
    return html`
      <div class="note-sel" title=${title}>
        <button class="note-btn" @click=${() => this.controller.setVoiceNote(voice, value - 1)}>-</button>
        <lcd-element .text=${noteName(value)}></lcd-element>
        <button class="note-btn" @click=${() => this.controller.setVoiceNote(voice, value + 1)}>+</button>
      </div>
    `;
  }

  /** A knob both sources have: it shows the value of the one playing. */
  private sampleKnob(
    voice: DrumVoice,
    key: "tune" | "decay" | "level",
    label: string,
    controlID: ControlID,
    value: number,
    defaultValue: number,
    title = "",
  ) {
    if (!this.samples!.sampled[voice]) return this.knob(label, controlID, value, defaultValue, title);
    const sections = {
      kick: this.kick!, snare: this.snare!, clap: this.clap!, hats: this.hats!,
      tom: this.tom!, rim: this.rim!, ride: this.ride!, crash: this.crash!,
    };
    const raw = sampleFields(sections, voice)[key].value;
    const reset = sampleFields(DEFAULTS, voice)[key].value;
    return key === "tune"
      ? this.knob(label, controlID, raw, reset, "sample pitch", { format: formatTune, parse: parseTune })
      : this.knob(label, controlID, raw, reset);
  }

  /** A knob only the synth has. */
  private synthKnob(
    voice: DrumVoice,
    label: string,
    controlID: ControlID,
    value: number,
    defaultValue: number,
    title: string,
  ) {
    const disabled = this.samples!.sampled[voice];
    return this.knob(label, controlID, value, defaultValue, disabled ? "synth only" : title, { disabled });
  }

  private knob(
    label: string,
    controlID: ControlID,
    value: number,
    defaultValue: number,
    title = "",
    options: { format?: (raw: number) => string; parse?: (text: string) => number | null; disabled?: boolean } = {},
  ) {
    return html`
      <control-learn-wrapper .controlID=${controlID} title=${title}>
        <knob-element
          .value=${value}
          .range=${{ min: 0, max: 127 }}
          .step=${1}
          .label=${label}
          .defaultValue=${defaultValue}
          .format=${options.format}
          .parse=${options.parse}
          ?disabled=${options.disabled ?? false}
          @change=${(e: CustomEvent) => this.controller.setControl(controlID, e.detail.value)}
        ></knob-element>
      </control-learn-wrapper>
    `;
  }

  static styles = [pressableStyles, css`
    :host {
      display: block;
      --control-cursor-color: var(--beatnik-accent);
      --control-label-color: var(--light-secondary);
    }

    /* Nine zones in a fixed-width slot: two rows, compact-first. */
    .synth {
      display: flex;
      flex-direction: column;
      gap: 0.5em;
      background: var(--main-panel-color);
      border-radius: 0 0 0.5rem 0.5rem;
      padding: 1em;
      box-sizing: border-box;
    }
    .row {
      display: grid;
      gap: 0.5em;
      min-width: 0;
    }
    /* The kick carries five knobs: its column is wide enough for three abreast,
       so the zone stays two knob rows tall like its neighbours. */
    .row.top { grid-template-columns: 1.25fr 1fr 0.95fr 1.85fr; }
    .row.bottom { grid-template-columns: 1fr 1fr 1fr 1fr 0.5fr; }

    /* Neutral charcoal zones, one tint per voice — the camaïeu. */
    .zone {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
      padding: 0.7em 0.5em;
      border-radius: 0.4rem;
    }
    .zone.kick { background: var(--beatnik-kick-panel-color); }
    .zone.snare { background: var(--beatnik-snare-panel-color); }
    .zone.clap { background: var(--beatnik-clap-panel-color); }
    .zone.hats { background: var(--beatnik-hats-panel-color); }
    .zone.tom { background: var(--beatnik-tom-panel-color); }
    .zone.rim { background: var(--beatnik-rim-panel-color); }
    .zone.ride { background: var(--beatnik-ride-panel-color); }
    .zone.crash { background: var(--beatnik-crash-panel-color); }
    .zone.out { background: var(--beatnik-out-panel-color); }

    .zone-label {
      font-size: 0.7em;
      font-weight: bold;
      letter-spacing: 0.08em;
      color: var(--light-secondary);
      padding: 0.35em 0;
      border: 1px solid transparent; /* same box as a pad: labels share the baseline */
    }

    /* The pad: full-width name button, zone label and trigger in one. */
    .pad {
      width: 100%;
      padding: 0.35em 0;
      border: 1px solid var(--light-secondary);
      border-radius: 3px;
      background: var(--dark-secondary);
      color: var(--lighter);
      font-size: 0.62em;
      font-weight: bold;
      letter-spacing: 0.06em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }
    .pad:hover { background: var(--medium); }
    .pad.lit {
      background: var(--beatnik-accent);
      border-color: var(--beatnik-accent);
      color: var(--darker);
      transition: none;
    }

    .knobs {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.6em 0.8em;
      --knob-size: 34px;
      --control-label-font-size: 0.62em;
    }

    .file-input { display: none; }

    /* A file dragged over a voice: this is where it would land. */
    .drop-target {
      outline: 1px solid var(--beatnik-accent);
      outline-offset: 1px;
      border-radius: 0.4rem;
    }

    .hat-cols {
      display: flex;
      width: 100%;
      gap: 0.5em;
    }
    .hat-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.6em;
    }
    /* Receive-note stepper: discrete choice → LCD, per the control idioms.
       The LCD's 120px default width would blow the zone's min-content — the
       token gives it the zone's width instead, at every SIZE (the LCD
       multiplies the token by --density). */
    .note-sel {
      display: flex;
      align-items: stretch;
      justify-content: center;
      gap: 2px;
      width: 100%;
      height: 18px;
      --lcd-screen-width: calc(100% / var(--density));
    }
    .note-sel lcd-element {
      flex: 1;
      min-width: 0;
    }
    .note-btn {
      width: calc(14px * var(--density)); /* shrinks with the glass, or a status word loses its last letter */
      border: none;
      border-radius: 2px;
      background: var(--dark-secondary);
      color: var(--light-secondary);
      font-size: 0.6em;
      padding: 0;
      cursor: pointer;
    }
    .note-btn:hover {
      background: var(--medium);
      color: var(--lighter);
    }

    .note-btn:disabled,
    .note-btn:disabled:hover {
      opacity: 0.35;
      cursor: default;
      background: var(--dark-secondary);
      color: var(--light-secondary);
    }
    /* A sample's name is as long as it likes: the glass takes the width the
       zone gives it, and cuts the name there. */
    .source-sel lcd-element { contain: inline-size; }
    /* Lit: this voice plays a sample. */
    .source-sel.sampled { --lcd-text-color: var(--beatnik-accent); }

    .voice-btns {
      display: flex;
      gap: 2px;
      width: 100%;
    }
    /* LOAD, and the separate-out toggle: lit = the voice sits on its own mixer
       strip. */
    .route-btn {
      flex: 1;
      min-width: 0;
      padding: 0.2em 0;
      border: 1px solid var(--dark-secondary);
      border-radius: 2px;
      background: transparent;
      color: var(--light-secondary);
      font-size: 0.55em;
      font-weight: bold;
      letter-spacing: 0.08em;
      cursor: pointer;
      transition: background var(--ui-transition-time);
    }
    .route-btn:hover { background: var(--dark-secondary); }
    .route-btn.on {
      background: var(--beatnik-accent);
      border-color: var(--beatnik-accent);
      color: var(--darker);
    }
  `];
}
