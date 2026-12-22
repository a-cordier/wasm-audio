import {
  ChannelStripState,
  MAX_CHANNELS,
  createDefaultStripState,
  EQ_GAIN_DB,
  EQ_LOW_SHELF_HZ,
  EQ_HIGH_SHELF_HZ,
  EQ_MID_FREQ_MIN,
  EQ_MID_FREQ_MAX,
  EQ_MID_Q,
} from "./types";
import { MAX_FADER_GAIN } from "./fader-law";
import { captureBus } from "../core/capture-bus";
import { getParamDirectory } from "../control/param-directory";
import { StripAutomationTarget, stripTargetId } from "./strip-automation";
import { FFT_SIZE, SMOOTHING, RAMP_TC, REMOVE_RAMP_MS, PeakMeter } from "./constants";
import { RoutingService, SendBus, getRoutingService } from "./routing-graph";

export type EqBand = "low" | "mid" | "midFreq" | "high";

/** A send-tap channel id's owner device ("slot-3:kick" → "slot-3"). */
const ownerOf = (channelId: string) => channelId.split(":")[0];

interface ChannelNodes {
  input: GainNode;
  /** The per-channel insert chain, in order, between input and fader.
   * Residents today: the 3-band EQ. Item 8's effects slot in here. */
  inserts: AudioNode[];
  eq: { low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode };
  gain: GainNode;
  pan: StereoPannerNode;
  /** Post-fader send taps (pan output → send gain → bus), keyed by effect slot id. */
  sends: Map<string, GainNode>;
  analyser: AnalyserNode;
}

/**
 * One live mixer channel — created when a device mounts, removed when it
 * unmounts. The slot id IS the channel identity; there are no fixed indices.
 */
export interface MixerChannel {
  readonly slotId: string;
  label: string;
  /** Device accent (CSS color or var()) for the strip nameplate. */
  accent?: string;
  readonly strip: ChannelStripState;
  /** Live audio nodes — engine-internal; the board never touches these. */
  readonly nodes: ChannelNodes;
}

/**
 * The mixer's channel fabric (item 29's routing island): dynamic channels
 * (one per feeding device, keyed by slot id), EQ/pan/mute/solo, strip
 * automation addresses, capture taps and meters — one instance per mounted
 * mixer DEVICE (stage 2), solo scope and the 16-channel cap per core. The
 * whole fabric sums into ONE handoff node (`output`), which the shell
 * routes like any device output (a strip on a parent console, or straight
 * to the OutputStage). SEND BUSES ARE GLOBAL (the RoutingService owns the
 * list and the DAG); this core only owns its strips' taps into them.
 * MASTER and CLICK live on the OutputStage, not here. Dispatches
 * "channels-changed" whenever the strip list the board renders moves
 * (add/remove/relabel) — value changes flow through the board's own
 * handlers.
 */
export class MixerCore extends EventTarget {
  /** Ordered strip list — the board renders exactly this. */
  readonly channels: MixerChannel[] = [];
  /** The single handoff node: every strip's post-meter output sums here,
   * and this is all the downstream stage ever sees of the core. */
  readonly output: GainNode;

  private readonly ctx: AudioContext;
  private readonly graph: RoutingService;
  private byId = new Map<string, MixerChannel>();
  /** The global bus list as last reconciled — the diff basis when the
   * RoutingService announces "buses-changed". */
  private knownBusIds = new Set<string>();
  private soloActive = false;
  /** The routed source node per channel slot (disconnected on remove/swap). */
  private sources = new Map<string, AudioNode>();
  /** Strip automation adapters (ParamDirectory entries), keyed by channel id.
   * Registered in addChannel, withdrawn in removeChannel: strip addresses
   * live and die with ROUTING, not with plugin mounts (aux strips included).
   * The fixed buses (MASTER/CLICK) stay out. */
  private stripTargets = new Map<string, StripAutomationTarget>();
  private readonly meter = new PeakMeter();

  /**
   * `destination` is optional: a device-owned core leaves it out — its
   * `output` is the device's output node and the SHELL routes it (onto a
   * parent console's strip, or straight to the OutputStage).
   */
  constructor(ctx: AudioContext, destination?: AudioNode) {
    super();
    this.ctx = ctx;
    this.graph = getRoutingService();
    this.output = new GainNode(ctx, { gain: 1 });
    if (destination) this.output.connect(destination);
    for (const bus of this.graph.buses) this.knownBusIds.add(bus.effectSlotId);
    this.graph.addEventListener("buses-changed", this.onBusesChanged);
  }

  /** The global effect-loop list — strips grow one SEND knob per entry. */
  get sends(): SendBus[] {
    return this.graph.buses;
  }

  // --- Global bus reconciliation (the RoutingService owns the list) ---

  private onBusesChanged = () => {
    const current = new Set(this.graph.buses.map((b) => b.effectSlotId));
    for (const id of [...this.knownBusIds]) {
      if (!current.has(id)) this.handleBusRemoved(id);
    }
    for (const bus of this.graph.buses) {
      if (!this.knownBusIds.has(bus.effectSlotId)) this.handleBusAdded(bus);
    }
  };

  /** Mount guard: whether another device can still take a strip. */
  hasFreeChannel(): boolean {
    return this.channels.length < MAX_CHANNELS;
  }

  getChannel(slotId: string): MixerChannel | undefined {
    return this.byId.get(slotId);
  }

  /**
   * Create the channel for a mounting device. Idempotent per slot id;
   * returns null when the soft cap is hit (callers warn and abort the mount).
   */
  addChannel(
    slotId: string,
    label: string,
    restored?: ChannelStripState,
    accent?: string
  ): MixerChannel | null {
    const existing = this.byId.get(slotId);
    if (existing) return existing;
    if (this.channels.length >= MAX_CHANNELS) return null;

    const strip = restored ? { ...restored, eq: { ...restored.eq } } : createDefaultStripState();
    const input = new GainNode(this.ctx, { gain: 1 });
    // 3-band EQ (native biquads): flat gains are identity, so there is no
    // bypass — zeroed knobs ARE the bypass.
    const eq = {
      low: new BiquadFilterNode(this.ctx, { type: "lowshelf", frequency: EQ_LOW_SHELF_HZ, gain: strip.eq.low }),
      mid: new BiquadFilterNode(this.ctx, { type: "peaking", frequency: strip.eq.midFreq, Q: EQ_MID_Q, gain: strip.eq.mid }),
      high: new BiquadFilterNode(this.ctx, { type: "highshelf", frequency: EQ_HIGH_SHELF_HZ, gain: strip.eq.high }),
    };
    const gain = new GainNode(this.ctx, { gain: strip.mute ? 0 : strip.gain });
    const pan = new StereoPannerNode(this.ctx, { pan: strip.pan });
    const analyser = new AnalyserNode(this.ctx, { fftSize: FFT_SIZE, smoothingTimeConstant: SMOOTHING });

    // input → [inserts…] → fader → pan → meter → the core's summed output.
    const inserts: AudioNode[] = [eq.low, eq.mid, eq.high];
    let previous: AudioNode = input;
    for (const insert of inserts) {
      previous.connect(insert);
      previous = insert;
    }
    previous.connect(gain);
    gain.connect(pan);
    pan.connect(analyser);
    analyser.connect(this.output);

    const channel: MixerChannel = {
      slotId,
      label,
      accent,
      strip,
      nodes: { input, inserts, eq, gain, pan, sends: new Map(), analyser },
    };
    this.channels.push(channel);
    this.byId.set(slotId, channel);

    // Advertise the strip as a capture source (RESAMPLE): post-pan, the
    // same point the send taps hang from — the strip as heard, minus its
    // sends' returns. Listeners make their own targeted edges.
    captureBus.publish(`chan:${slotId}`, label, pan);

    // Hook this strip into every existing effect loop (restored send levels
    // apply; the loop's own return channel never sends to itself).
    for (const bus of this.sends) this.createChannelSend(channel, bus);

    // A restored solo (or joining a soloed board) must gate everyone.
    this.soloActive = this.channels.some((c) => c.strip.solo);
    this.applyAllChannelGains();

    // The strip enters the automation address book: MOTION can ride it and
    // MIDI-learn can land on it the moment the channel exists.
    this.registerStrip(channel);

    this.dispatchEvent(new Event("channels-changed"));
    return channel;
  }

  /** (Re-)register a strip's directory entry — on birth, on relabel, and
   * whenever the send-bus list moves (the SEND param set follows it). */
  private registerStrip(channel: MixerChannel): void {
    let target = this.stripTargets.get(channel.slotId);
    if (!target) {
      target = new StripAutomationTarget(this, channel, () =>
        // A directory write moved strip state behind the board's back; the
        // board listens and re-renders so panels follow the sweep. This is
        // deliberately an engine event, not the BindingManager bus — a
        // control-rate tick stream must not fan out through slot listeners
        // or trigger session saves.
        this.dispatchEvent(new Event("strip-values-changed"))
      );
      this.stripTargets.set(channel.slotId, target);
    }
    getParamDirectory().register(stripTargetId(channel.slotId), `${channel.label} MIX`, target);
  }

  private unregisterStrip(channelId: string): void {
    if (!this.stripTargets.delete(channelId)) return;
    getParamDirectory().unregister(stripTargetId(channelId));
  }

  /**
   * Tear the channel down: ramp its fader silent, wait the ramp out, then
   * disconnect and drop the strip — an eject never clicks.
   */
  async removeChannel(slotId: string): Promise<void> {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    this.byId.delete(slotId);

    // Out of the automation address book FIRST (the unmountSlot rule): no
    // tick may dispatch into a strip that is ramping down — and its holds
    // die with it, so the address is fully released on eject.
    this.unregisterStrip(slotId);

    // Withdraw the capture tap BEFORE any disconnect, so capture listeners
    // let go of the pan node first (the capture-bus law).
    captureBus.unpublish(`chan:${slotId}`, channel.nodes.pan);

    channel.nodes.gain.gain.setTargetAtTime(0, this.ctx.currentTime, RAMP_TC);
    await new Promise((resolve) => setTimeout(resolve, REMOVE_RAMP_MS));

    const source = this.sources.get(slotId);
    if (source) {
      try { source.disconnect(channel.nodes.input); } catch { /* already disconnected */ }
      this.sources.delete(slotId);
    }
    channel.nodes.input.disconnect();
    for (const insert of channel.nodes.inserts) insert.disconnect();
    channel.nodes.gain.disconnect();
    channel.nodes.pan.disconnect();
    for (const [busId, send] of channel.nodes.sends) {
      send.disconnect();
      this.graph.dropSendTap(slotId, busId);
    }
    channel.nodes.sends.clear();
    channel.nodes.analyser.disconnect();

    const index = this.channels.indexOf(channel);
    if (index >= 0) this.channels.splice(index, 1);

    // Removing the last soloed strip releases everyone else.
    this.soloActive = this.channels.some((c) => c.strip.solo);
    this.applyAllChannelGains();

    this.dispatchEvent(new Event("channels-changed"));
  }

  /** Connect a device's output to its channel (replacing any previous source). */
  setRouting(slotId: string, node: AudioNode): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    const previous = this.sources.get(slotId);
    if (previous === node) return;
    if (previous) {
      try { previous.disconnect(channel.nodes.input); } catch { /* already disconnected */ }
    }
    node.connect(channel.nodes.input);
    this.sources.set(slotId, node);
  }

  /** Unplug a slot's source (the channel stays). CLICK-bus routes live on
   * the OutputStage — ejects clear those through clearClickRouting there. */
  clearRouting(slotId: string): void {
    const channel = this.byId.get(slotId);
    const source = this.sources.get(slotId);
    if (channel && source) {
      try { source.disconnect(channel.nodes.input); } catch { /* already disconnected */ }
    }
    this.sources.delete(slotId);
  }

  // --- Effect loops (global send buses — the RoutingService owns them) ---

  /** A bus opened: grow this core's taps. The effect's own channel — if it
   * lives here — predates its bus (routeSlot orders channel → routing →
   * bus): it mounted as a plain channel and may hold eager taps from
   * restored levels. It is a RETURN now — re-validate each tap under the
   * DAG rule, dropping refused edges and zeroing their stale levels. */
  private handleBusAdded(bus: SendBus): void {
    this.knownBusIds.add(bus.effectSlotId);
    const own = this.byId.get(bus.effectSlotId);
    if (own) {
      for (const [busId, tap] of [...own.nodes.sends]) {
        const level = own.strip.sends[busId] ?? 0;
        if (level > 0 && this.graph.canRoute(bus.effectSlotId, busId)) continue;
        tap.disconnect();
        own.nodes.sends.delete(busId);
        this.graph.dropSendTap(own.slotId, busId);
        own.strip.sends[busId] = 0;
      }
    }
    for (const channel of this.channels) this.createChannelSend(channel, bus);
    // A channel that just became a return may have been solo-gated — the
    // solo exemption (returns stay audible) must take effect now.
    this.applyAllChannelGains();
    // Every strip grew a SEND address — refresh the directory entries.
    for (const channel of this.channels) this.registerStrip(channel);
    this.dispatchEvent(new Event("channels-changed"));
  }

  /** A bus closed (the effect is unmounting): unplug this core's taps.
   * Runs during the RoutingService's synchronous dispatch, BEFORE the bus
   * input itself is disconnected. */
  private handleBusRemoved(effectSlotId: string): void {
    this.knownBusIds.delete(effectSlotId);
    for (const channel of this.channels) {
      const send = channel.nodes.sends.get(effectSlotId);
      if (send) {
        send.disconnect();
        channel.nodes.sends.delete(effectSlotId);
        this.graph.dropSendTap(channel.slotId, effectSlotId);
      }
    }
    // Its channel (if it outlives the bus) is a plain strip again — plain
    // strips take the normal solo gate.
    this.applyAllChannelGains();
    // The SEND address left every strip — refresh the directory entries.
    for (const channel of this.channels) this.registerStrip(channel);
    this.dispatchEvent(new Event("channels-changed"));
  }

  /**
   * Whether this strip may open a send into the given loop. Source strips
   * (instruments, inputs) always may — nothing can feed them, so no cycle
   * is possible; a cycle-capable owner (a return, a mixer) may iff the edge
   * keeps the unified graph acyclic. The board ghosts the knob when this
   * says no.
   */
  canSend(channelSlotId: string, effectSlotId: string): boolean {
    if (channelSlotId === effectSlotId) return false;
    if (!this.byId.has(channelSlotId)) return false; // MASTER/CLICK/unknown
    if (!this.graph.hasBus(effectSlotId)) return false; // no such loop
    const channel = this.byId.get(channelSlotId)!;
    if (channel.nodes.sends.has(effectSlotId)) return true; // edge already open
    const owner = ownerOf(channelSlotId);
    if (!this.graph.isCycleNode(owner)) return true; // source strip
    return this.graph.canRoute(owner, effectSlotId);
  }

  setSend(channelSlotId: string, effectSlotId: string, value: number): void {
    const channel = this.byId.get(channelSlotId);
    if (!channel) return;
    const level = Math.max(0, Math.min(1, value));
    const existing = channel.nodes.sends.get(effectSlotId);
    const lazyOwner = this.graph.isCycleNode(ownerOf(channelSlotId));

    if (!existing) {
      // No tap: a cycle-capable edge being opened (source strips keep eager
      // taps while their bus lives). Build it only if the DAG stays acyclic.
      const bus = this.graph.getBus(effectSlotId);
      if (!bus || level <= 0) return;
      if (lazyOwner && !this.canSend(channelSlotId, effectSlotId)) return;
      const send = new GainNode(this.ctx, { gain: 0 });
      channel.nodes.pan.connect(send);
      send.connect(bus.input);
      channel.nodes.sends.set(effectSlotId, send);
      this.graph.noteSendTap(channelSlotId, effectSlotId);
      channel.strip.sends[effectSlotId] = level;
      send.gain.setTargetAtTime(level, this.ctx.currentTime, RAMP_TC);
      this.dispatchEvent(new Event("send-edges-changed"));
      return;
    }

    channel.strip.sends[effectSlotId] = level;
    existing.gain.setTargetAtTime(level, this.ctx.currentTime, RAMP_TC);
    if (lazyOwner && level <= 0) {
      // Zeroing a cycle-capable send frees the edge: ramp out, then drop the
      // tap (node existence = edge), so the reverse direction is legal again.
      setTimeout(() => {
        if ((channel.strip.sends[effectSlotId] ?? 0) > 0) return; // reopened
        const tap = channel.nodes.sends.get(effectSlotId);
        if (!tap) return;
        tap.disconnect();
        channel.nodes.sends.delete(effectSlotId);
        this.graph.dropSendTap(channelSlotId, effectSlotId);
        this.dispatchEvent(new Event("send-edges-changed"));
      }, REMOVE_RAMP_MS);
    }
  }

  /** Drop send entries whose effect loop is gone — called at save time. */
  pruneSends(sends: Record<string, number>): Record<string, number> {
    return Object.fromEntries(Object.entries(sends).filter(([id]) => this.graph.hasBus(id)));
  }

  private createChannelSend(channel: MixerChannel, bus: SendBus): void {
    // Feedback guard, cycle-aware (item 8, unified in item 29): a send tap
    // on a cycle-capable strip (a return, a mixer) exists ⇔ that edge is in
    // the DAG. Self-sends stay forbidden; source strips keep eager taps
    // (they can never cycle). A cycle-capable tap is built lazily — here
    // only when a persisted level says so AND the edge keeps the graph
    // acyclic; a refused edge zeroes the stale level so a saved session
    // can't smuggle a cycle back in. Mount order makes the winner
    // deterministic.
    if (channel.slotId === bus.effectSlotId) return;
    if (channel.nodes.sends.has(bus.effectSlotId)) return;
    const level = channel.strip.sends[bus.effectSlotId] ?? 0;
    const owner = ownerOf(channel.slotId);
    if (this.graph.isCycleNode(owner)) {
      if (level <= 0 || !this.graph.canRoute(owner, bus.effectSlotId)) {
        channel.strip.sends[bus.effectSlotId] = 0;
        return;
      }
    }
    channel.strip.sends[bus.effectSlotId] = level;
    const send = new GainNode(this.ctx, { gain: level });
    channel.nodes.pan.connect(send);
    send.connect(bus.input);
    channel.nodes.sends.set(bus.effectSlotId, send);
    this.graph.noteSendTap(channel.slotId, bus.effectSlotId);
  }

  setGain(slotId: string, value: number): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    channel.strip.gain = Math.max(0, Math.min(MAX_FADER_GAIN, value));
    this.applyChannelGain(channel);
  }

  setPan(slotId: string, value: number): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    channel.strip.pan = Math.max(-1, Math.min(1, value));
    // setTargetAtTime, not setValueAtTime: an instant step under signal is a
    // click, and dragging emits one step per pointer event (zipper).
    channel.nodes.pan.pan.setTargetAtTime(channel.strip.pan, this.ctx.currentTime, RAMP_TC);
  }

  setMute(slotId: string, mute: boolean): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    channel.strip.mute = mute;
    this.applyChannelGain(channel);
  }

  setSolo(slotId: string, solo: boolean): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    channel.strip.solo = solo;
    this.soloActive = this.channels.some((c) => c.strip.solo);
    this.applyAllChannelGains();
  }

  setEq(slotId: string, band: EqBand, value: number): void {
    const channel = this.byId.get(slotId);
    if (!channel) return;
    const now = this.ctx.currentTime;
    switch (band) {
      case "low":
        channel.strip.eq.low = Math.max(-EQ_GAIN_DB, Math.min(EQ_GAIN_DB, value));
        channel.nodes.eq.low.gain.setTargetAtTime(channel.strip.eq.low, now, RAMP_TC);
        break;
      case "mid":
        channel.strip.eq.mid = Math.max(-EQ_GAIN_DB, Math.min(EQ_GAIN_DB, value));
        channel.nodes.eq.mid.gain.setTargetAtTime(channel.strip.eq.mid, now, RAMP_TC);
        break;
      case "midFreq":
        channel.strip.eq.midFreq = Math.max(EQ_MID_FREQ_MIN, Math.min(EQ_MID_FREQ_MAX, value));
        channel.nodes.eq.mid.frequency.setTargetAtTime(channel.strip.eq.midFreq, now, RAMP_TC);
        break;
      case "high":
        channel.strip.eq.high = Math.max(-EQ_GAIN_DB, Math.min(EQ_GAIN_DB, value));
        channel.nodes.eq.high.gain.setTargetAtTime(channel.strip.eq.high, now, RAMP_TC);
        break;
    }
  }

  setLabel(slotId: string, label: string): void {
    const channel = this.byId.get(slotId);
    if (!channel || channel.label === label) return;
    channel.label = label;
    // The directory entry's name is the strip's — renames flow everywhere.
    this.registerStrip(channel);
    this.dispatchEvent(new Event("channels-changed"));
  }

  getMeterLevel(slotId: string): [number, number] {
    const channel = this.byId.get(slotId);
    return channel ? this.meter.read(channel.nodes.analyser) : [0, 0];
  }

  /** Strip ORDER on a mixer = the feeders' desk order (item 29). Channels
   * land in gesture order (mounts, retargets, the restore settling pass),
   * so the SHELL re-ranks them after anything that can move a feeder. A
   * stable sort on the OWNER's rank keeps main-before-aux within a device;
   * order is cosmetic (boards, stepping) — the audio graph never moves. */
  reorder(rankOf: (ownerSlotId: string) => number): void {
    const ranked = this.channels
      .map((channel, index) => ({ channel, index, rank: rankOf(channel.slotId.split(":")[0]) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index);
    if (ranked.every((r, i) => r.channel === this.channels[i])) return;
    this.channels.splice(0, this.channels.length, ...ranked.map((r) => r.channel));
    this.dispatchEvent(new Event("channels-changed"));
  }

  private applyAllChannelGains(): void {
    for (const channel of this.channels) this.applyChannelGain(channel);
  }

  private applyChannelGain(channel: MixerChannel): void {
    const s = channel.strip;
    let effectiveGain = s.gain;
    if (s.mute) {
      effectiveGain = 0;
    } else if (this.soloActive && !s.solo && !this.graph.hasBus(channel.slotId)) {
      // Solo-safe returns (item 7's open flag): soloing a synth must keep
      // its effect tails audible, so returns are exempt from the solo gate.
      // Mute stays explicit — muting a return silences it as ever, and
      // soloing a return itself behaves like any strip.
      effectiveGain = 0;
    }

    // 10 ms ramp: fader zipper and hard mute/solo clicks both come from
    // stepping this value instantly under a sustaining signal.
    channel.nodes.gain.gain.setTargetAtTime(effectiveGain, this.ctx.currentTime, RAMP_TC);
  }

  dispose(): void {
    this.graph.removeEventListener("buses-changed", this.onBusesChanged);
    for (const channel of this.channels) this.unregisterStrip(channel.slotId);
    for (const channel of this.channels) {
      captureBus.unpublish(`chan:${channel.slotId}`, channel.nodes.pan);
      channel.nodes.input.disconnect();
      for (const insert of channel.nodes.inserts) insert.disconnect();
      channel.nodes.gain.disconnect();
      channel.nodes.pan.disconnect();
      for (const [busId, send] of channel.nodes.sends) {
        send.disconnect();
        this.graph.dropSendTap(channel.slotId, busId);
      }
      channel.nodes.analyser.disconnect();
    }
    // The buses are global — they outlive this core (their owner effects'
    // unmounts close them); only this core's taps and channels go.
    this.channels.length = 0;
    this.byId.clear();
    this.sources.clear();
    this.output.disconnect();
  }
}
