# Spike — the mixer becomes a device (ROADMAP item 29)

**The question**: how does the mixer stop being welded to the web-audio
output and become gear on the desk — placeable, duplicable, routable into
other mixers — without ever breaking *mount-and-it-sounds*?

Ground truth read from the code (2026-12-22): `MixerEngine` is two node
islands already. Island one: `master.gain → limiter → analyser → blackout
→ destination` plus the CLICK bus — the output stage. Island two: per-slot
channels (`input → EQ inserts → fader → pan → analyser`), send buses, the
solo gate, strip automation adapters, capture taps — the routing fabric.
They touch at exactly one edge (`analyser.connect(master.gain)`, line 198,
and the click return at line 141). The weld is one connect call, not an
architecture.

---

## Fork A — where the output stage ends

| Option | Verdict |
| --- | --- |
| A1. The mixer keeps master+limiter (mixer = final device) | ✗ ejecting it means silence; two mixers mean two limiters fighting over one ceiling |
| A2. **OUTPUT is permanent shell chrome; the mixer is channels+sends only** | ✓ |

**OUTPUT** (not a slot, never ejectable, like the transport): master gain,
limiter + GR, master analyser, blackout, `ctx.destination`, the CLICK bus
(sequencer metronomes keep `routeToClick` — they still never take a
strip), the `master` capture tap, and the persisted master/click levels
(session block, as today). Its UI is a slim fixed strip — master fader,
GR LED, click level — that may never scroll away: the access-safe rule's
heir. Where it docks is a U6 mock question, not a routing question.

A mixer device needs **no local master**: its level in the parent console
IS its strip there. Its `getOutputNode()` is the plain sum of its strips'
post-pan outputs and its returns.

## Fork B — the mixer device contract

| Option | Verdict |
| --- | --- |
| B1. Single summed input (the `AudioEffect` shape) | ✗ no per-feeder strips — that's an effect, not a mixer |
| B2. **`MixerDevice`: today's engine API becomes the device's API** | ✓ |
| B3. One global engine with per-mixer "views" | ✗ the views would re-invent instances badly |

`kind: "mixer"`, `type: "control"`-style registration (no MIDI channels),
and a contract in `core/types.ts`:

```ts
interface MixerDevice extends Plugin {
  addFeed(feederId: string, label: string, node: AudioNode,
          restored?: ChannelStripState, accent?: string): boolean; // false = full
  removeFeed(feederId: string): Promise<void>;   // ramped, as removeChannel today
  relabelFeed(feederId: string, label: string): void;
  getOutputNode(): AudioNode;
}
```

`MixerEngine` becomes `MixerCore`, instantiated per mixer slot — channels,
EQ, pan, mute/solo, meters, the 10 ms ramp discipline, all unchanged.
Channel ids stay **feeder slot ids** (globally unique), so three contracts
survive verbatim: capture taps (`chan:<id>`), strip automation addresses
(`mix:<id>` — MOTION holds and learned CCs keep working across the whole
refactor), and aux-out keys (`slot:voice`). Solo scope becomes per mixer —
correct: soloing on the drums submix solos within the drums console.
`MAX_CHANNELS` (16) becomes per mixer.

## Fork C — where the routing edge and the strip live

| Option | Verdict |
| --- | --- |
| C1. **On the feeder's slot entry**: `RackSlotEntry.feeds?: string \| null` next to `mixer: ChannelStripState` | ✓ |
| C2. On the mixer device's state (list of feeder ids + strips) | ✗ ejecting a mixer would swallow every feeder's fader; re-routing would strand strip settings |

Today `entry.mixer` already makes a device carry its mix with it; `feeds`
joins it the way `hwPort` did for MIDI out — routing, travels with
presets. Retargeting a device to another mixer carries fader/EQ/sends
along. Strip ORDER on a mixer = the feeders' desk order (as channel order
follows slot order today). The mixer device's own `state` holds only its
chrome (fold, density toggles if any survive).

*This amends roadmap item 29's "strips become device state" bullet: the
Learnable/ParamDirectory unification still happens (each `MixerCore`
registers its strips' adapters exactly as the engine does now), but the
persisted strip SETTINGS stay on the feeder — ownership of addresses and
ownership of state are different things.*

## Fork D — default routing and fall-through (the invariant)

- `feeds` absent → the **default mixer**: the first mixer in desk order.
  The default rack ships with one mounted (**CONSOLE**).
- No mixer mounted → feeders connect **straight to OUTPUT's master gain**:
  raw sum, no strip, no EQ, no sends — but never silence. Fall-through
  beats refusing the eject: no modal nag, and the degraded state is
  audible and honest ("mount a mixer to mix").
- Ejecting a mixer re-resolves its feeds (remaining default mixer, else
  fall-through). Strip settings survive on the feeder entries either way.
- **Migration**: a session or preset with `mixer` strip entries but no
  mixer slot gets a CONSOLE synthesized at restore (prepended to the
  desk), all `feeds` absent → everything lands on it with its stored
  strips. Old data loads bit-identical in sound. An empty INIT rack stays
  empty (fall-through covers it until the first mixer mounts).

## Fork E — effect loops across mixers

| Option | Verdict |
| --- | --- |
| E1. **Send buses stay global** (shell-owned registry; any strip on any mixer grows a SEND knob per loop) | ✓ |
| E2. Sends scoped to the effect's own mixer | ✗ simpler graph, but "where did my ECHO knob go" UX, and it kills cross-console sends for nothing |

An effect's return strip lives on whichever mixer the **effect** feeds.
Send taps hang off strip pan nodes (inside each MixerCore) into the
global bus inputs — the tap-existence-is-the-edge law and the lazy
build/delete discipline carry over unchanged.

## Fork F — one DAG to rule every edge

The cycle graph becomes the union: nodes = mixers + effect buses; edges =
strip sends (as today) **and mixer feeds**. A return on console A sending
to an effect that returns on console B which feeds console A is a real
audio cycle through `feeds` — `reaches()` must walk both edge kinds.
`canSend` generalizes to `canRoute(fromNode, toNode)` on a shell-owned
graph service; refused send knobs ghost exactly as today, and a refused
`feeds` choice ghosts in the routing stepper with the same
"would close a feedback loop" title. Persisted cyclic routes zero on
restore (the deterministic-winner rule).

## The assignment affordance (sketch — its own eye round)

Routing is a **discrete choice**, and the house idiom for discrete
choices is the LCD stepper: an `OUT` stepper on the slot header —
`CONSOLE | DRUMS | OUT` — exactly the shape of the HW PORT stepper from
item 26. No patchbay, no cables. Ghost the entries the DAG refuses.
Dragging a nameplate between mixer panels can come later as a gesture
over the same model.

## Staging

1. **The split, invisibly**: `MixerCore` + shell OUTPUT, exactly one
   implicit core, zero UI change. Pure refactor; every existing behavior
   (blackout, capture, automation, aux, solo-safe returns) verified
   identical before anything else moves.
2. **The device**: `kind:"mixer"`, CONSOLE default + migration, `feeds` +
   fall-through, the OUT stepper, the unified DAG.
3. **The desk pass**: the dock dies; the mixer renders as gear on the
   desk; OUTPUT chrome gets its fixed home (U6 mocks assume this).
4. **Submix polish**: multiple consoles in anger, preset coverage, the
   drums-bus workflow end to end.

## Stage-4 amendments (2026-12-22, found by driving the drums bus)

- **Fork D sharpened — a mixer's default only looks LEFT**: "the first
  mixer in desk order" stands for devices, but for a MIXER feeder the
  default is the first mixer EARLIER on the desk, else OUT. Two mixers'
  defaults can never tie into a cycle, so no walk-order winner exists to
  disagree about: the head console is the terminal one, submixes chain
  upstream (the drums-bus shape), and feeding a later mixer is one
  explicit OUT-stepper gesture under the DAG rule. This is exactly what
  the restore loop always produced (each mixer resolves while only
  earlier ones are mounted) — now it is the law everywhere.
- **Defaults are canonical, not historical**: greedy per-gesture
  resolution let live routing and a reload settle the same stored session
  differently (a default refused into a lower rank stayed there after the
  blocking edge vanished). `reResolveFeeds` now drops every DEFAULT feed
  edge up front and re-assigns in desk order — a pure function of desk,
  explicit `feeds` and live send edges — and runs after mixer mounts,
  mixer/effect ejects, desk drags and restore's settling pass.
- **Strip order on a console = the feeders' desk order**, enforced:
  channels land in gesture order (retargets append, restore re-homes
  forward references late, voices route aux strips after younger
  feeders), so `MixerCore.reorder` stable-sorts by the owner's desk rank
  (aux rides with its parent) on the same passes. Order is cosmetic —
  the audio graph never moves on a reorder.

## Open questions (carried, not blocking)

- Global solo: is a solo on CONSOLE expected to duck a DRUMS submix
  feeding it? (Per-mixer scope says no; the ear may disagree.)
- Meter cost: N mixers × 16 analysers — the folded-board rAF discipline
  must generalize (a mixer panel folded on the desk stops reading).
- A total strip budget across mixers, or per-mixer 16 only?
- Does CLICK stay a bus on OUTPUT forever, or become routable one day?
