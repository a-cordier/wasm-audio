# wasm-audio — working agreement

Browser synths & sequencers: C++ DSP → Emscripten/wasm → AudioWorklet, with Lit UI.
This file is the always-on house style. Deeper procedures live in the `add-synth`
skill; design rationale lives in the memory files (see bottom).

## Architecture — how a synth is wired

A synth is a **plugin** registered in `src/instruments/<synth>/register.ts` via
`pluginRegistry.register({ descriptor, controllerFactory, elementTag, workletModules, keyboardOctaveShift })`,
and imported once in `src/components/daw-element.ts`. The descriptor carries
`kind` ("instrument" | "sequencer" | future "effect"/"module") and `accent`
(a CSS var) — that's what the device browser displays.

**Transport (mother/child clocks)**: `TransportController` (shell-owned) is
the master — start/stop/tempo anchored on the AudioContext clock; devices opt
in per slot (SYNC toggle, persisted). Master start = shared sample-anchored
downbeat; a synced device's own play quantizes to the master's next beat;
tempo follows the master (local BPM ghosted). **SYNC pressed while the
master runs JOINS in line**: `addChild` passes a `TransportJoin` (frame,
master beat, the beat its pattern started on) and the processor's
`_joinTimeline` enters at the next step, as if the device had started
with the master — what it held is released first, and a step due before
the last stamp already in its ring is skipped, never played late. Never
send a past anchor as a start frame: it starts off the grid, and reads as
a FUTURE frame once it is 2^23 frames old (about 3 min). SONG records the
bar a pattern landed on through `transport.notePatternStart`, so a device
that joins later counts its pattern from there. Sources are pluggable, and
external MIDI clock in EXISTS (`ClockFollower`): realtime bytes (≥ 0xF8)
ride a dedicated port lane (`connectRealtime` — never the bus; a 24 ppqn
tick stream must not fan out through slot listeners) and drive the same
start/stop/setBpm calls — tempo is window-elapsed over the tick stamps
(newest − oldest, so interior jitter telescopes away; never a median or
per-interval math) behind a ±0.75 BPM deadband, so jitter never
re-anchors children; the transport strip's SOURCE stepper picks the port
(BPM ghosts while following). **MIDI out is the arrow reversed**
(`midi/transport/midi-out.ts`): the sequencer drains already re-emit
every scheduled event onto the bus frame-stamped, so `MidiOutSender` is
a bus subscriber — per-slot HW PORT/CH steppers route a slot's OUT
channel to hardware (channel rewritten, soft-thru free, own-source loop
guard), frames map to FUTURE `MIDIOutput.send` stamps through ONE held
`getOutputTimestamp` base (per-call reads wobble ±0.5 ms — `ContextClockMap`),
and the flush rule is non-negotiable: clear() → tracked offs → CC 123,
stamped +40 ms so in-flight ons never outlive their release, on stop,
retarget, eject and pagehide. `ClockOutSender` broadcasts 0xF8 at
24 ppqn from absolute anchor math (tick k = anchor + k·(60/bpm)/24,
never an accumulator) to every output except the clock-IN source, pumped
by MOTION's "automation" tick worklet; routes and the CLK toggle are
routing, not chrome — they persist on slots / the session transport
block and travel with presets, unlike `ui.clockSource`. **MIDI access
is gesture-driven** (the patchbay): `createMidi()` never touches
`requestMIDIAccess` — `midi.enable()` runs behind the transport strip's
MIDI-button popover (ENABLE / DENIED+RETRY / port rows with activity
LEDs, rAF only while open), notifying per-port "connected" so first
grant and hot-plug share one path; `ui.midiEnabled` (chrome) re-enables
silently next launch only while `permissions.query` still says granted.
Patch toggles are asymmetric: input OFF = its bus tap only (shell-owned
Disposables — the realtime clock lane and the SOURCE stepper stay),
output OFF = absent for sending (both senders' `setPortFilter`, the HW
stepper cycle, CLK's reach; routes keep their name and ghost, flushing
through the still-working port on the way out); the disabled sets
persist on the session's `midi` block — routing, travels with presets.
**Scheduled
MIDI events carry their audible AudioContext frame (mod 2^24) in ring slot
+3** — the sequencer emits from a 24 ms-lookahead scheduling clock and
instrument processors take only events due in the current block
(`dequeueBefore`); live sources stamp frame 0 = play now, zero added latency.
**Multi-note sources follow the chord-safe ring rules** (the rings are
strict FIFO and a future-stamped head blocks everything behind it):
reserve the whole burst before writing any of it; stamps non-decreasing in
write order, always; at EQUAL stamps ons before offs — across DIFFERENT
notes only (the slide/legato idiom) — and a note's off strictly before that
same note's next on (a same-frame on-then-off kills the note just started
on gated targets). A slide or tie into a pitch already SOUNDING sends
nothing, neither on nor off (SEQUELS' tie, DISCHORD's common tones): on,
on, off releases the note it meant to hold, and the mono note stacks keep
one entry per pitch. **A held note owns its channel**: store the channel
with it and send its off there. OUT turned under a slide or tie is not a
tie: at the next step the old channel is released one frame before the
ons, and the step strikes on the new one. `__start` releases what is held
before it resets anything (a master start can land on a device already
playing), and a release the ring cannot take is kept and retried, never
dropped. DISCHORD (`src/instruments/dischord`, the chord
sequencer: degree+quality steps expanded in-processor at schedule time) is
the reference, and RUDIMENT (`src/instruments/rudiment`, the drum
sequencer) is its multi-lane form: 11 lanes × velocity bytes, per-hit
RATCHET (2–16 evenly spaced sub-hits, `MAX_RATCHET`) resolved at schedule
time, every hit's
sub-hits per-lane humanized and merged through an insertion-sorted event
list (the interleave makes the sorted writer necessary; everything clamps
under `hardLimit` = next onset − next step's worst-case early HUMAN shift
− 2, so steps can never cross — measured from the step's grid BOUNDARY,
never from the scheduler tick that detected it: an immediate start sees
step 0 a whole lookahead late, and a tick-relative limit cut that step's
last sub-hits); per-lane length = polymeter off one grid
index (`grid mod laneLen`), so a pattern switch lands every lane on step 0.
**The rings are sized from the densest burst, never by feel**
(`MIDI_QUEUE_CAPACITY` in `midi/transport/ring-buffer.ts`, shared by every
instrument's input ring and RUDIMENT's output ring): 11 lanes × 16 subs ×
(on + off) = 352 events in one step, two steps in flight at fast tempi — a
ring that cannot take an event drops it, and a dropped off is a stuck note.
Raise the capacity BEFORE raising any source's burst.
**ROLLMOPS** (`src/instruments/rollmops`, the piano roll) is the
reference for notes that own their length: a pattern is a LIST of notes
in fixed slots (24 ticks per beat, 1–8 bars, 256 notes — the slot index
is the note's id, written word by word through `Atomics.store`,
activation word last), and GRID only quantizes edits and capture — it
never moves a note. An off can lie bars ahead, so it is never written
beside its on (a future-stamped ring head blocks everything behind it):
events wait in a **sorted queue inside the processor** and reach the
ring only within the 24 ms lookahead. Each block generates EVERY tick
(ticks are shorter than the lookahead — never "did the integer change")
up to `flushFrontier + HUMAN cap + 256`, then flushes up to
`flushFrontier`, so ring order is frame-monotonic by construction; the
one exception, a tempo rise, is caught by clamping to the last flushed
stamp (late by a few ms, never out of order). A full ring makes events
wait — nothing is dropped, and a group that does not fit the queue is
skipped whole. **Abutting notes retrigger, overlapping notes are
legato**: an off lands one frame before its end tick and is pulled in
further when HUMAN brings the next group early; a new on first releases
its own pitch, so on-on-off cannot happen. Swing is a continuous time
warp applied to ons AND offs (lengths stretch with it); the playhead
and the recorder read the clock through its inverse. STRUM's rake
always fits inside the group's shortest note; HUMAN rolls once per
onset group, CHANCE per note. Stop, pause and dispose drop what has not
started and release the rest at stamp 0; a pattern switch never cuts a
sounding note; after `stop()` the controller discards the ring until
the worklet acknowledges, so no stale on survives into the next start.
Serialized notes are in musical order, never slot order — the dirty
check compares JSON. Capture records the HOLD as the length (grid-
rounded, closed at the pattern's end or when the take stops);
step-write is the house cursor, with a key struck under held ones
lengthening them. The panel is one canvas with the U8 grammar in two
dimensions: gestures preview locally and write once on release, and
the LAST write of a gesture resolves same-pitch overlaps
(`addNote`/`updateNote(…, resolve)` — an earlier note is shortened, one
starting inside is removed; a group move writes unresolved first so it
never eats its own members). The CHORD brush stamps DISCHORD's
vocabulary (`chords.ts`, imported, never copied) as ordinary notes —
an EDIT-time tool: stamped notes do not follow KEY afterwards, which
is why DISCHORD stays its own device.
**The feel pack**: SEQUELS and DISCHORD carry per-step CHANCE (byte 0 =
always; a failed roll IS a rest — it flows through the existing rest branch
so slides/ties always release); RUDIMENT has none (removed on the owner's
call — a drum hit either is in the pattern or is not; a `chance` field on
an old save is ignored, the hit always fires). All three carry a learnable
HUMAN knob (symmetric
±8 ms-capped stamp offset, mean 0; also capped at 0.25·step; rudiment rolls
per lane, the others per step; gate/strum clamps subtract the offsets to
stay frame-monotonic — with HUMAN at 0 every formula is bit-identical to
the pre-feel code).
**Capture (step record)**: SEQUELS is the reference (`recorder.ts`) —
`receive()` records behind REC: stopped = step-write at the edit cursor
(legato writes a 303 slide run; Comma tie, Period rest), playing =
nearest-step quantize against the step's **audible onset frame** (posted
in `__position`, mapped through `getOutputTimestamp` — never against
message arrival), legato recording the slide bit. **The bit goes on the EARLIER step** —
playback reads it as "hold this step into the next" — so TIE and legato
mark the step before the one they write, only when the two are adjacent
(the last step's next is the first), and the last note of a run carries
none. Overdub is the default;
REPLACE (DUB off) erases each step the playhead enters unless a note was
just written there AHEAD of it; a late note is already behind the sweep
and takes no mark. TIE under a key still down lands on the step after the
one that key wrote. Feel is applied, never recorded: capture leaves CHANCE/HUMAN
alone. **Capture records what is PLAYED, never what is sequenced**:
`isLiveEvent` (`midi/types.ts` — scheduled events carry a frame stamp
by construction, live sources stamp 0) gates all three recorders'
`receive()`; never filter capture by source instead (KB shares
`INTERNAL_SOURCE` with the sequencer drains). RUDIMENT (item 23) clones it multi-lane (lane-routed hits, grid
quantize, per-lane REPLACE guard); DISCHORD (item 24) clones it chorded —
an 80 ms capture group feeds `recognizeChord` (bass picks the degree,
the bass-relative pc set the quality, nearest + step flash outside the
vocabulary; hold = tie; played spread never writes STRUM).
A MIDI source can name a `preferredTarget` plugin id in its registration
(RUDIMENT → "beatnik", whose receive notes its lanes default to): the
mount wires its OUT to the first such slot, else the first instrument.
Melodic instruments apply events at block start (constant ≤2.9 ms quantum —
accepted, see docs/dsp-audit.md); **beatnik renders sample-exactly** — its
per-sample loop fires each trigger at its in-block offset, the pattern for
any future percussive voice.
**Engines hear the clock through ClockObserver** (`core/types.ts`,
optional): the shell `transport.observe()`s every plugin that implements
`onClock(anchor, playing)` at mount (passive — NOT the slot SYNC opt-in;
unobserve on eject), notified on start, stop and every tempo re-anchor.
The controller replays the last snapshot in init and posts
`{type:"__clock", anchorFrame, bpm, playing}`; the processor derives
`beats` from `currentFrame` per block (wasm: `*_set_clock(beats, bpm)`)
and **reads LFO phase absolutely** — `frac(beats / divBeats)`, never an
accumulator — so tempo changes are phase-continuous, master start snaps
to the downbeat, and a stopped master keeps cycling at tempo.
Divisions live in `core/divisions.ts`: **append-only** (indices are
stored), stepped musically via `stepDivision()`, mirrored by hand in
`dsp/lfo.h` `kDivBeats` and JS processors. The template's vibrato LFO is
the JS reference, `LFOKernel::nextSampleAt` the C++ one.

**The workspace is a fixed-chrome grid**: daw-element is a 100vh grid —
device-browser rail docked left (collapsible tab, scrolls internally), an
independently scrolling rack viewport (the PAGE never scrolls), a thin
full-width transport strip pinned to the TOP edge (transport centred, the
global menu docked right; narrow windows collapse the spacer, then wrap
the menu onto a second line — chrome never leaves the viewport), and the
**OUTPUT strip** (item 29): permanent chrome that may never scroll away
(the access-safe rule's heir). Its home (the U6 eye round's pick): the
transport strip's menu side, rightmost. What stays DRAWN is pure status
— the master meter + the limiter's GR LED as one compact button-pill on
the bar's shared baseline; the MASTER and CLICK level knobs (desk fader
law, dB readouts) live one gesture behind it in the pill's popover (the
patchbay panel idiom: anchored, outside click / Escape closes, work
only while open). On windows narrower than the menu the groups stack
right-aligned (the menu wraps internally — chrome never leaves the
viewport). The old docked mixer board, board focus
(⤢) and the top-edge drag handle are RETIRED — their `ui` fields
(`mixerCollapsed/Eq/Sends/Height`) are ignored legacy. The mixer renders
as desk gear instead (see the mixer paragraph): strip nameplates still
locate their device — scroll + pulse via the slot's `locate()` (aux
`slot:voice` strips locate their parent). Sequencers never take a mixer
channel: their metronomes sum into the shared CLICK bus (`routeToClick`). **The rack is ONE packed DESK of mixed-size gear**: the user's order is
law and the packer racks gear like a person would — a free-rectangle
packer (maximal rects, never a skyline: a pocket between placed units
stays a real gap, so a device that fits a hole FILLS the hole) walks
devices in order and sets each into the LEFTMOST gap that keeps the
desk no taller than it already is (ties go to the top; only when no
gap fits under that ceiling does a device grow the desk, by the
least), so short units stack vertically beside tall gear instead of
spreading along the floor; placed gear claims its gap halo on EVERY
side (not just right/bottom — tucked devices keep their margin too);
a folded `naturalWidth` device pins its expanded width via the
`--folded-pin` var the `.leaf` reads (pinning only the host lets the
fit-content panel shrink inside it — gear keeps its footprint when
the lid closes);
mount, eject, fold and density changes re-settle the desk (transform
transitions; a ResizeObserver on the row and every child re-packs).
Compact devices declare `naturalWidth: true` on their REGISTRATION
descriptor (the one source of truth — controller descriptor copies don't
carry it) and shrink to their content like a pedal next to a synth;
everything else keeps the shared `--rack-slot-width` footprint. Stored
row indices still persist per slot, but every session and preset
flattens row-major into the single desk on restore (legacy multi-row
data keeps loading; grouping survives as ordering). Drag a device by its
name label to arrange (the drop marker is a shelf line in the nearest
gap, placed by the packed geometry). The desk packs exactly ONE prepared
"+" bay last, which lands where the next mounted device would (drop a
device from the menu onto it, or click to pop the picker); eject stays
on the slot header. Slot
width lives in `--rack-slot-width` — never hardcode it; `naturalWidth`
devices opt out to fit-content. Dock/rail states persist in the session's `ui` field; row indices
persist per slot entry.

**The shell owns the rack**: daw-element mounts/unmounts devices at runtime
(`mountDevice`/`unmountSlot` — instantiate → route on a dynamic mixer
channel; ramp silent → dispose → unroute), and the whole session persists
(`core/rack-storage.ts`: layout + per-device state snapshots; the
sequencers self-persist under slot-scoped keys). Duplicate mounts auto-number ("ECHO 2") — slot names flow to
rack headers, strip nameplates and send-knob labels. Slots fold to their
header strip (device keeps running) and hold-to-eject unmounts. **KB arming
gates ALL computer-keyboard input** to a device — notes and document-level
shortcuts alike (sequels' transport keys check the armed flag); N armed
devices all respond. Non-instrument devices (effects, inputs) live under
`src/devices/*` — same registration conventions, scanned by the conventions
guard; the picker/mount affordances are everywhere: rail entries (click or
drag), prepared "+" slots in the rack AND prepared mixer strips (click pops
the shared `device-picker`), or drop a device anywhere on the rack viewport.

**App presets** (`core/preset-storage.ts`, `rack.presets.v1`) are named
whole-workspace snapshots, stepped from `preset-bar` (docked in the
transport strip's `menu` slot). The autosaved session stays the **working
copy** and records `preset: {id, dirty}`; a preset is its snapshot with
EVERY device's state (self-persisting ones included) minus the `ui`
chrome, which never travels or dirties. **INIT** is virtual (never
stored, always first, empty rack); saving on it is save-as. **Factory
presets** ship in code the same way (`core/factory-presets/*`, listed in
`FACTORY_SOURCES`, shown right after INIT): read-only via
`isReadOnlyPreset` — never stored, renamed or deleted, SAVE is save-as —
and sanitized on load like any saved preset. **EXPORT / IMPORT** move
presets between browsers as one JSON file (`format: "wasm-audio.presets"`):
every saved preset plus `current`, the live workspace with unsaved edits.
Import merges — same id replaces, new ids append, a dirty `current` lands
as "<NAME> WIP" — and never switches the working copy.
`node scripts/factory-preset.mjs <export.json> <name|current> <slug>`
turns one into a factory source file. Dirty = the
canonical preset-shaped JSON differs from the baseline taken once the
rack has rendered after an open/save (slot elements push config on
render). **Automation never dirties and never bakes**: modules write
through `ParamDirectory.automate(owner, slot, controlId, raw)`, which keeps
a HOLD per automated address — its state leaves (learnt by diffing the
target's state around a write) and their REST value, what the param held
before the module took it — and `snapshot()` stores
`restState(slotId, getState())`, so the dirty check, the session, saved
presets and exports all read the rest value while engine and panel follow
the sweep. A module `park()`s when it stops writing (hold kept; a value
that moved while parked is a real edit and becomes the new rest) and
`release()`s on retarget/eject (the param is an ordinary setting again,
wherever the motion left it). **A control id that can change what it
writes says so**: the device dispatches `CONTROL_MAP_CHANGED`
(`core/types.ts`) the moment its map moves — BEATNIK when a voice enters
or leaves sample mode — and the directory, which listens from register
to unregister, has every hold on that device diff its next write again.
New leaves JOIN the hold with the value they held before the automation
reached them; the old ones stay held at their rest, so the way back is
covered. Leaves one write moved together are a group, and a parked edit
is adopted group by group. Any new device whose `handleControlChange`
routes by mode does the same, or its sweeps are saved through the leaf
the hold never learnt. `openPreset` is a deliberate switch: queued (latest wins),
transport stopped, board blacked out (`MixerEngine.setBlackout` — a stage
after the master meter, never state), `teardownRack` (modules first) via
`unmountSlot(…, {silent})`, `restoreSession(session, fromPreset)`,
blackout lifted. Slot ids repeat across presets by design (MOTION/SONG
keep their references), so **slot-scoped keys never outlive their slot**:
`SlotAware.forgetPersisted()` runs after dispose on eject/switch and
before init on any fresh mount. **Stored sessions and live objects never
share references**: `getState()` may return live objects, and strips keep
the objects they are given, so every session crossing the shell goes
through `detachSession()` (`core/rack-storage.ts`) — out in `snapshot()`,
in at `restoreSession()`. Never store `plugin.getState()` or hand a
preset's session to the rack any other way: the preset would follow
later edits (saved presets did, and opened factory presets followed send
levels). An empty stored rack stays empty — the
default rack is first-launch only.

**The mixer is dynamic** (`src/mixer/`): one channel per mounted
non-sequencer device, keyed by slot id — created on mount, ramped silent and
removed on eject.
**Routing — `feeds` + the unified DAG** (`routing-graph.ts`, item 29): a
device lands on the mixer its slot entry's `feeds` names (routing — travels
with presets like `hwPort`; the slot header's OUT stepper writes it,
skipping DAG-refused mixers with the "would close a feedback loop" title).
Absent = the default: the first mixer in desk order — except a MIXER, whose
default only looks LEFT (the first mixer EARLIER on the desk, else OUT), so
defaults never tie two consoles into a cycle: the head console is the
terminal one and submixes chain upstream (the drums-bus shape); feeding a
later mixer is one explicit stepper gesture under the DAG rule. `null` =
explicit OUT; no reachable mixer = fall-through straight to the OutputStage
input (raw sum, never silence). **Defaults are canonical, not historical**:
`reResolveFeeds` drops every default edge and re-assigns in desk order
(explicit edges stay put and outrank), and runs after a mixer mounts, a
mixer or effect ejects, a desk drag, and restore's settling pass — live
routing and what a reload would resolve never disagree. **Strip order on a
console = the feeders' desk order** (`MixerCore.reorder`, shell-ranked on
the same passes; aux strips ride with their parent). Strips travel with the
feeder: a retarget carries gain/pan/EQ/sends verbatim (`stripCache` spans
fall-through spells), aux strips follow their feeder to whatever mixer it
feeds, and ejecting a middle console re-homes its feeders losing nothing.
Mixer feeds and strip sends walk ONE graph — `canRoute` refuses a feed
cycle exactly like a send cycle, cross-console sends included.
Each CONSOLE device panel (`src/devices/console/ui/`)
renders ITS core's channel list plus ONE prepared "+" bay closing the
console (16 cap per core), then its **MASTER strip** (item 30: the local
master — the SAME strip, row for row: INSERTS, EQ, fader with its meter,
mute; what a master cannot have — pan, solo, sends and their "+", the L
button — stays in place and ghosts) — hardware-desk strips on the rack
desk, gear that spans what it spans (naturalWidth; the CLICK bus and the
app's final MASTER level live on the OUTPUT chrome, not on any console). Per-console EQ/SENDS density toggles are the
device's own state (travel with presets); strip meters run on rAF gated
by an IntersectionObserver — a folded, scrolled-away or hidden panel
spends no frames (a ResizeObserver can't see a display:none round trip).
Per-channel chain:
`input → inserts [3-band EQ: low shelf 120 Hz, sweepable mid, high shelf
8 kHz] → fader → pan → meter (+ post-fader send taps) → master → limiter
(hard-knee ceiling, GR LED)`. The fader maps throw → gain through a desk law
(`fader-law.ts`: +6 dB top, unity at 3/4 throw, −∞ at 0) while STATE stays
linear amplitude. **Effect loops**: one send bus per mounted `kind:"effect"`
device (`getInputNode()` in — the `AudioEffect` contract; output returns on
the device's own ⏎ channel). The suite: ECHO (native delay; SYNC + DIV put
its time on the master clock through ClockObserver — the native-node
reference for a tempo-following effect), DRIVE (native
saturation), CHORUS (native ensemble: VOICES 2/4/6 on alternate-side pans —
an even fan RAISES correlation — with per-voice looped band-limited-noise
WANDER buffers; band-limit in the buffer synthesis, never a runtime biquad
at sub-Hz), VERB (worklet FDN reverb).
**Separate outs** (`HasAuxOutputs` in `core/types.ts`, optional): a
multi-voice device routes individual voices onto their own strips — the
shell reconciles channels keyed `slot:voice` against the device's routed
set (`getAuxOutputs()` = desired, `"aux-outputs-changed"` announces,
`setAuxActive` confirms — a full board bounces the toggle), persists aux
strips per voice (`RackSlotEntry.auxMixer`) and sweeps them on eject;
beatnik is the reference (route flips crossfade in-processor, no clicks).
**Chaining is cycle-aware — the DAG rule**: a send tap on a return strip
exists ⇔ that effect→effect edge keeps the send graph acyclic (`canSend`
DFS). Return taps build lazily and are DELETED when zeroed (node existence
= edge, freeing the reverse direction); even a zero-gain tap counts — it
closes a real audio cycle through the effects' delays (the ×10^8 runaway).
Refused knobs ghost ("would close a feedback loop"); persisted cyclic
levels zero on restore. **Solo is solo-safe for returns**: a non-soloed
return stays audible (tails survive solo); mute stays explicit; soloing a
return itself works like any strip. Strip settings
(gain/pan/mute/solo/eq/sends) persist per SLOT and
travel with it; send levels prune when their loop unmounts; master/click
levels persist on the session. **AUDIO IN** is a device (kind `"input"`):
getUserMedia behind the standard `getOutputNode()`, gesture-driven ENABLE
(never an unprompted permission dialog), LCD stepper for device selection,
and a MONITOR gate that defaults OFF (feedback protection — the panel LED
reads level pre-monitor).
**Inserts — effects in series, a strip owns them** (item 30): an effect is
a SEND loop (mounted from the rail, a bay or a drop — everything above) or
an INSERT, **for its whole life: nothing ever flips between the two**. A
strip's INSERTS section is the whole affordance, and it speaks the SEND
zone's grammar exactly (tinted zone, 22px knob, name underneath — never a
boxed chip or a sideways row) — one slot per effect in signal order, then
the console bay's faint "+" that pops the shared `device-picker` narrowed to
effects ("INSERT ON <LABEL>") and mounts a NEW instance born inserted on
that strip (`mountInsert` — it never opens a loop or takes a strip); a
slot drags by its grip (or focus + ↑/↓ on its name) to its place in the chain, × ejects it, its
name locates its panel, and its knob is the effect's MIX — the one
control an insert needs at the desk, as a send has its level (three zones, three gestures: a GRIP
column on the slot's left edge is the ONLY drag handle, the knob turns in
the centre, × keeps the right edge — a knob turns on a vertical drag and
a slot moves on one, so they never share a press; both edge columns show
on hover, but the grip is merely transparent off-hover, never
`visibility: hidden` — the browser re-tests the press point when a drag
begins — while × IS hidden, since a stray press there would remove; slots are keyed
by effect, so a reorder moves the DOM node with its knob). The slot entry's `insert` names the strip's
channel key (`slot-3`, or `slot-3:kick` for an aux voice) — routing,
travels with presets like `feeds`; absent = SEND, so nothing migrates.
**An insert racks with its device**: `pinInserts` (`core/slot.ts`) keeps
every insert right after its host on the desk (on mount, desk drag and
restore), and the row renders each device and its inserts as ONE **unit**
(`.unit`: the panels stack flush under the device, ordinary gear tied
to it by a gap a third of the desk's — no rail, no indent) — the
packer, the resize observer and the desk drag all work on units, so a
device carries its inserts wherever it lands, and ejecting it ejects them
(`unmountSlot` cascades). An insert's header has no drag handle and no OUT
stepper (it has no output of its own — a different kind of unit, not a
ghosted mode), and a voice tag when it sits on an aux strip. **Chain
order is desk order among a strip's inserts** and is never stored apart
from it: `moveInsert` permutes those slots in place. The chain lives on
the **feed edge**, never in a mixer (`mixer/feed-edges.ts`, shell-owned):
every feeder — plugin output, aux voice, console output, a SEND effect's
return — reaches its mixer or the fall-through as `source → [E1 → E2 …]
→ tail`, and consoles only ever see `tail`, so a chain follows its feeder
across retargets, fall-through spells and console ejects for free (the
strip's own `inserts` array is the EQ — a different thing). Inserts add
NO edge to the DAG (a series chain on one edge cannot close a cycle).
`reconcileInserts()` is the ONE pass that makes live routing match the
entries (serialized; runs after a strip's +/drag/×, any eject, a desk
drag and restore's settling pass — always AFTER `reResolveFeeds` where
that runs — and a voice routing or unrouting; restored inserts stay
*pending* until then, so no transient return strip and no 16-cap bounce).
An insert on a voice whose strip is not routed right now is **dormant**:
it keeps its `insert`, waits off every path (its panel ghosts, title says
why) and re-seats when the voice routes again. Only a stored choice that
cannot stand (a damaged file: unknown key, a sequencer or module, the
effect itself, a host that is itself an insert) falls back to a SEND loop
— never silence. **A console has a LOCAL MASTER — a real strip on its whole
mix**: `core.output → [master inserts] → MasterStage (EQ → fader/mute →
meter, `mixer/master-stage.ts`: the channel chain minus pan and sends) →
[the chain its strip on a parent console carries] → parent / OUT`. The
master's INSERTS are a second shell feed edge in series ahead of the
console's own (`masterKey(slot)` = `slot-1:master`, `core/slot.ts`) —
one more insert key, same grammar as an aux voice: it pins under the
console, cascades on eject, persists as `insert`, and its panel carries a
MASTER tag. The two chains are separate addresses and separate INSERTS
zones (the MASTER strip shows `slot:master`, the console's strip on a
parent shows `slot`); the head console's master is how an effect, an EQ
or a level sits on the whole mix. The DEVICE owns the stage: the shell
hands it the insert chain's tail and routes what comes back
(`MixerDevice.routeMaster(insertTail, key)`), so the order reads like any
strip — inserts, EQ, fader, metered post-fader. It is a gain stage IN
SERIES, as on a hardware desk: a submix's level is its master fader AND
its strip on the parent (group, then channel); the head console's is its
master fader, then MASTER on the OUTPUT chrome. Master settings are the
console's OWN state (`getState().master` — travel with presets; absent =
flat at unity, transparent), unlike channel strips, which stay on their
feeders' slot entries. The master never sends (a return landing on this
console would feed back into it — each ghosted knob's title says which
reason holds) and is not a MIDI-learn / automation address yet. **Never silence, never a click**: an empty chain is
unity, and a re-patch ducks the tail (`setTargetAtTime`), re-wires with
TARGETED disconnects, holds 30 ms for the effects' own latency, then ramps
back (a preset switch re-patches at once under the blackout). **The device
owns "inserted"** — `AudioEffect.setInserted(on)`, called by the shell
while the device is off every audible path: routing, never state, never a
preset. SEND = full wet, node for node what it was; inserted = the device's
MIX (a learnable `blend.mix` param per effect; MIX 0 nulls against the dry)
through `core/insert-mix.ts` — equal-power for the decorrelated wets (ECHO,
VERB, CHORUS), linear for the correlated colour boxes (DRIVE, TAPE — equal
power would bump them mid-throw); LEATHERFACE blends in-processor, because its
dry must duck sample-exactly under the cut. MIX is on the `AudioEffect`
contract (`getMix` / `setMix` / `defaultMix`, every change announced as
`MIX_CHANGED` on the plugin): the strip's slot knob reads the EFFECT
through its `InsertRef.effect` and follows that event — it never holds a
copy, so panel, strip, MIDI-learn and automation cannot disagree. The
shared BLEND zone (`insert-zone.ts`, the same MIX) is part of an INSERT's
panel only — a SEND loop's panel does not carry it, and MIX stays inert
under SEND at the converging gate (its `reg(...)` handler) for MIDI-learn
and automation. Chains are published on the RoutingService (`insertsOf`,
`insertTargetOf`, `"inserts-changed"`: bookkeeping only, no audio); a ref's
effect INSTANCE is part of its identity (slot ids repeat across presets —
a republish with the same ids over new plugins must still announce, or
strip knobs keep turning a disposed effect); every
strip of a console reserves its longest chain's rows so EQs and faders
stay on shared lines. A new effect implements `setInserted` + MIX the
same way; the BOTH WAYS factory preset is the playing reference.
**The SENDS zone carries the same "+"** (`.zone-add`, one look for both
zones) and so always shows on a strip, even with no loop mounted: it pops
the picker narrowed to effects under "ADD SEND · ALL STRIPS" and mounts an
ORDINARY send loop (`device-mount`, what the bay or the rail would mount)
— same symbol as the insert one, console-wide reach, which the heading and
the title carry.
**`device-picker` opens in the top layer** (`popover="manual"`): every
device sits in a translated desk unit, and `position: fixed` inside a
transformed ancestor is positioned against THAT, not the viewport — a
plain fixed panel hosted in a device lands offset by the device's desk
position. Any future popover hosted inside a device does the same.
**LEATHERFACE** (`src/devices/leatherface`, the glitch box — STUTTER
renamed, `RENAMED_PLUGINS`) is the reference for an effect that carries a
pattern. One engine, two deciders: at every step boundary a resolver
names the BLADES that hold the step — read from the drawn pattern in
STEP, rolled in CHANCE (an independent roll per blade, its own odds and
LEN; a blade at odds 0 costs no RNG draw; with PEAK up, rolls happen only
on the step after a loud one, heard on the device's input or on any strip
via SOURCE — `peak-listener`). TRIG fires a blade off the grid for its
LEN, frame-counted from the press. **Blades come in two classes and the
class is the routing**: CUT blades (REPEAT, REVERSE, STOP, STRETCH,
SHUFFLE) move the one read head through the history ring, so a step
holds at most one — drawing a CUT block clears the other CUT rows under
it; GRIND blades (SAW → CRUSH → GATE: the chain order, and the order of
their rolls, after every CUT draw) are per-sample and layer over
whatever feeds them. A cell is one byte — bits 0–6 DEPTH, bit 7 TIE —
and **a tie continues a blade only if that blade is sounding when the
step arrives**, which is the whole rule for the loop point, master start
and pattern switches. **Timing is read, never counted**: the step is
`(floor(beats / divBeats) − origin) mod steps` off the clock anchor,
sub-step timing comes from the unrounded clock, and a lag that spans
steps is the distance between two BOUNDARIES as the clock has them
(`_boundaryFrame`) — never steps × frames. **The device has its own
SYNC, in the panel and in its state** (`clock.sync/bpm/run`, on by
default — it is NOT a `TransportChild`: the slot-header SYNC is stored
per slot and every older save holds "off", so the header toggle would
have loaded them all unsynced): synced, it runs when the master runs and
RESTS when the master stops (MOTION's pattern — a device that plays a
timeline rests with the transport; only a property of a sound, an LFO or
ECHO's time, free-wheels); free, its own play and BPM drive it and the
master is ignored. The controller owns the choice and always sends ONE
clock, the master's or its own `{anchorFrame, bpm}`; the processor never
knows which. `__run {on, frame}` starts and stops it: with a frame, the
first boundary at or past it becomes step 1 (`origin`) — a start is
always on its clock's anchor; with frame 0 it joins the clock where the
clock stands; off releases everything over 3 ms, TRIG blocks included.
**At rest is SONG's mute by another cause** (`_isQuiet()` = muted OR
resting): no block starts, no roll is drawn, TRIG stays with the hand,
and lifting one never lifts the other. SYNC off keeps the master's
anchor and tempo, so the handover is seamless; SYNC on takes the
master's clock with `swapped`, which releases the old grid's blocks
before the new grid's next step. A free BPM change re-anchors at the
current beat, so it never re-syncs.
**Sync first — a roll decides WHEN a blade fires, never WHAT it plays**
(a block makes no random draw of its own; REPEAT's REV is the one
committed exception), and time settings are shares of a step on a
stepper, never free milliseconds (SLICE and SHUFFLE's random pick were
cut for reading as random: SHUFFLE replays the steps before it in a set
ORDER, SWAP or BACK). Joins are fade-to-zero (3 ms), one voice, not
crossfades, so the engine PEEKS the next step 3 ms early — and **the
peek looks THROUGH a pending switch or mute**, or a scene change tears
the fade it falls on. Live-ring blades (STOP, STRETCH, SHUFFLE) copy
nothing — the sound is `ring[w − 1 − lag]`, integer lags bit-exact, only
STOP interpolates; the head never leaves `_reach` (a 2 s ring: SHUFFLE
falls back to the longest whole-step lag that fits); one that starts at
lag 0 comes in on a straight 3 ms line, the duck's mirror, so a fresh
INSERT entry sums to the input, and no blade forces the duck. **GRIND
works on the full-wet signal** `z = in·(1 − dryDepth·duck) + cut·depth`,
each grinder crossfading linearly against its own input by an amount
slewed over 3 ms to the block's DEPTH: inserted,
`in·(1 − mix) + chain(z)·mix`; on a SEND,
`chain(z) − Π(1 − a)·in·(1 − dryDepth·duck)` — exactly silent while
nothing cuts or grinds; and while every amount is 0 the CUT-only path
runs untouched. CRUSH's knobs are resolutions, clean at the top (RATE
127 = OFF, the default). Eight patterns live in one SharedArrayBuffer
(single-byte writes; status words for the playhead and row LEDs, read on
rAF while visible) and are saved by blade NAME, so row order is free;
PAT picks the one that plays and the grid edits that one. Continuous
params stay port messages, and the `params` message never carries the
pattern — a knob turned while a switch is in flight cannot undo it:
`__pattern` by hand keeps the step position, `__pattern_at` from SONG
lands the new pattern's first step on the first boundary at or past the
frame by setting `origin` (a DIV change or a master start zeroes it),
confirmed by `__pattern_applied` before the controller writes
`clock.pattern`, as on the sequencers. **It is `PatternAddressable` —
SONG's columns are every such device, effects included**: its mute rests
both deciders (no block starts, no roll is drawn) and leaves TRIG to the
hand; volatile, PAT reads `M` while it lasts. On a free device SONG's
frame lands on the device's own next step. **The standing
invariant**: CHANCE with PEAK off and every blade but REPEAT at odds 0
is bit-identical to the pre-32 STUTTER processor for a given seed
(`processorOptions.seed`, tests only), and each batch was bit-identical
to the one before while its new features sat unused — keep both checks
when the engine is touched. Old `repeat` states translate on read in the
state factory. Factory presets omit SYNC, BPM and run, and a state that
omits them leaves the live device's as they are (a fresh device gets the
defaults), so stepping presets never stops a free device. Panel: the blade strip is two steppers wide and one size
for all blades (a third stepper goes on the knob row), and a knob whose
name the grid also publishes sets `readoutLabel`.
**RESAMPLE — the capture path** (`core/capture-bus.ts`): the ParamDirectory
idea applied to audio. Owners ADVERTISE tappable nodes (the shell: MASTER
post-limiter/pre-blackout; every mixer strip: its post-pan node, published
in addChannel and unpublished BEFORE removeChannel's disconnects; AUDIO IN:
a pre-monitor captureTap, only while the mic is open); the bus never wires
an edge. Listeners (GRAINFIELD's REC — `grainfield-recorder.js`, the
frame-gated tape machine: unwrapped port frames, one allocation per gesture
in onmessage, full-buffer transfer + frames count so process() never
allocates) make their own TARGETED connections, edges living only
arm→finish — never bare-`disconnect()` a tap, it serves other listeners
and the mixer chain itself. Bar captures start/stop on exact boundary
frames (no backoff); a capture becomes a WAV via `core/wav.ts` and enters
`putSampleBytes` — from there it is indistinguishable from an upload.
Capture settings are volatile (a gesture, not a setting); transport stop
aborts (armed cancels, recording early-finishes, trailing-trimmed).

**BEATNIK voices play samples**: each of the nine voices has a SOURCE —
its synth, or a sample by reference (`samples.voices[voice] = {id, name}`;
the bytes live in the sample store, GRAINFIELD's plumbing, and
`collectSampleIds` makes exports carry them). The device keeps a POOL of
the files loaded on it (cap 32, the oldest unused goes first); the SOURCE
stepper walks SYNTH → `KIT_SOUNDS` (`kit-sounds.ts`, that voice's family
first) → the pool. A state that omits `samples.pool` leaves the live pool
alone, so stepping the kit presets keeps the loaded files
(`getFactoryPresets()` strips it); the voices are always the state's own.
**The worklet is the single authority on what a trigger plays**: it holds
the buffer (`__sample` / `__sample_clear`, transferred), a trigger on a
voice that holds one starts the sample and not the synth, and "sample
mode" everywhere (knob values, ghosting, `setControl`) means "the worklet
holds a sample", never the reference's status — a MISSING reference plays
the synth and keeps its ref, so a later import heals it. **A sample has
its own knob values** (`smpTune` / `smpDecay` / `smpLevel`, params 49–75
in voice order, defaults = as recorded: 64, 127, 100) under the SAME
ControlIDs: `setControl` routes TUN/TON, DEC and LVL to the set that is
playing, and PCH, DRV and SNP are inert and ghost. **A sample's level
contract is the recording**: no `VOICE_TRIM`, no `OUT_GAIN` — at TUNE 64
(five raw steps per semitone, ±12 st, mirrored by hand in the panel's
readout), DECAY 127 (no envelope; below it a 5 ms hold, then T60 30 ms to
4 s), LEVEL 127 and velocity 127 the output is the buffer bit for bit, up
to its 3 ms closing fade. `npm run measure:beatnik -- --samples` holds
that, the pitch map, the fades and the routing. Read heads carry their
own buffer: a retrigger, a swap, a clear and the OH choke all hand the
playing head to a 3 ms linear fade (three heads per voice: one playing,
two fading — a release takes the idle fading head, else the one nearest
silence); a replaced sample goes back to the main thread
(`__sample_released`) once no head reads it, never while one does —
transferring detaches the arrays; stereo runs
through the main sum and the separate outs; CH chokes OH whatever each
one plays. With no sample loaded the processor is bit-identical to the
synth-only one — keep that check when the engine is touched.
**A shipped kit is three lists and a credit** (AMEN is the reference):
the files go under `public/samples/<kit>/` byte for byte, under their
source's own file names, with a `CREDITS.md` beside them (author, pack
URL, licence, a source URL per file) and a line in the README — a
third-party file is never covered by the repository's licence; each
file gets a `BAKED` entry in `scripts/factory-samples.mjs` (run it —
the manifest is generated, never typed); `SOUNDS` in `kit-sounds.ts`
gives each one a display name of at most 7 characters (the narrowest
SOURCE LCD) and the family whose stepper reaches it first; the kit in
`presets.ts` names its voices through `kitRef()` — never a hand-copied
hash. Kit sounds never take a pool slot. A kit keeps its source's own
balance — one LEVEL for the whole kit, trims only where a hit would
crowd the sum, each with its measured reason. `check:conventions`
holds the rest: every manifest file matches its hash, every kit sound
and every sample id in a factory preset resolves, names fit and are
unique, every voice has a family.

**Modules are control-plane devices** (`kind:"module"`, descriptor
`type:"control"`): no audio, no MIDI channels, no mixer channel —
`routeSlot`/`defaultChannelsFor` skip them. The **ParamDirectory**
(`src/control/param-directory.ts`) is the automation address book: the
shell registers every Learnable plugin on mount (and unregisters first
thing on eject, before teardown), and automation dispatches straight to
`plugin.handleControlChange(ControlID, raw)` — the same addresses
MIDI-learn uses, so the target's engine AND panel knob follow. **Mixer
strips are targets too** (item 25, `mixer/strip-automation.ts`): the
ENGINE registers one adapter per channel in addChannel and withdraws it
in removeChannel — strip addresses (`mix:<channelId>`, entry
"<LABEL> MIX") live and die with ROUTING, aux strips included, never
with plugin mounts. LEVEL maps raw through the fader law exactly as a
drag, EQ FREQ through the shared log sweep (`eqMidFreqToNorm`), sends
keep the DAG rule (a refused edge leaves the write inert inside
setSend); SEND control ids are dynamic (MIX_SEND_BASE + the loop's slot
number — stable across reloads) and strip entries re-register when the
bus list or a label moves. Strip snapshots go through
`restState("mix:"+id, …)` in saveStrip, so strip sweeps never dirty;
the board follows directory writes via the engine's
"strip-values-changed" event (never the BindingManager bus), and each
strip's L button + learn wrappers scope MIDI-learn to `mix:` ids,
dispatched by the shell's strip control-change listener. CLICK/MASTER
stay out. Modules
never call it directly: they go through `directory.automate()` (rest-value
holds — see App presets). Dispatch
deliberately bypasses the BindingManager event bus: a control-rate tick
stream must not fan out through slot listeners or trigger session saves.
Modules are not Learnable themselves (no self-modulation feedback). MOTION
(`src/devices/automation`) is the reference: silent worklet tick clock
(port messages — hidden tabs clamp timers, not ports), `transport.beatsAt()`
read live when synced / phase accumulator when free, universal one-pole
GLIDE slew, and a 400 ms settle after retargeting so stepping the DEVICE
stepper across a device never slams its params in passing.

**SONG** (`src/devices/song`) is the arrangement module: 8 scenes
(per-sequencer cells — a pattern named by the device's own
`patternLabel()` (sequels: bank×pad, "B1"), `M`, or `—` no-change, keyed by
slot id; click a cell for the pattern picker, drag/wheel to step; each
column walks ITS device's `patternCount`, so sequencer kinds mix freely)
plus a chain of scene×bars entries
mapped from the **absolute master bar** — a pure function of `beatsAt()`,
never a counter, so manual launch takes over (CHAIN off) and re-engaging
rejoins the song position. It drives sequencers — and any other device
that implements it; LEATHERFACE is the first effect in a scene — through
**PatternAddressable** (`core/types.ts`): `selectPatternAt(index, frame)` /
`setMuteAt(muted, frame)` land sample-exactly on the frame (mod 2^24; 0 =
now), `patternLabel(i)` names patterns in the device's own vocabulary,
`selectedPattern` says which one is chosen —
implement it on any new sequencer to make it song-addressable. SONG mounts
with SYNC already on (`defaultSync` in its registration): it has no
free-run mode, so a half-ghosted birth would be wrong — devices that can
free-run (MOTION, sequencers) keep SYNC off at mount. The
rule that makes it bar-exact: **the target's worklet is the single
authority** — it confirms with `__pattern_applied`, and only then does the
controller write `ACTIVE_PATTERN` (the config-driven switch path stays
suppressed until that write catches up; writing up front races a switch
back). Dispatches go out ~80 ms before the bar with the target frame
computed from the anchor, backed off 64 frames, so dispatch jitter never
moves the boundary. Re-asserting the playing pattern is a no-op
(polymeter-safe). Mute is volatile everywhere: sequels never persists it,
SONG re-applies it per scene and lifts every mute it set on dispose.

Parameter signal path (one direction, lock-free):

```
UI control @change → controller setter → node.setParam(id, raw)     // raw = 0..127
   → SharedParamBuffer.set(id, raw)     // sized from ParamId.PARAM_COUNT
   → worklet processor drains PARAM_COUNT floats each block
   → engine.setParam(id, raw) → applyParams(): Range.map(raw, midiRange) → voice
```

The controller always sends **raw 0–127**; the engine owns the mapping to real
units via a `Range` (`dsp/range.h`). Discrete selectors emit their enum/index
directly; continuous knobs also get MIDI-learn wiring (`reg(...)` + `getLearnableParams()`).

**Two engine flavours:**
- **C++ / wasm** (reference: `monolog`) — `engine/*.h` + `*-kernel.cpp` → `make build` (Docker emscripten) regenerates `*.wasmmodule.js`.
- **Pure-JS worklet** (reference: `sequels`, `template`) — logic lives in `*-processor.js`; **no build step**.

Worklet-flavoured **effects** (reference: `verb`) take their params as
**port messages** (raw 0..127, smoothed in-processor) — the
SharedParamBuffer/PARAM_COUNT path is the instrument contract, not theirs.
Keep `process()` allocation-free (preallocate every buffer in the
constructor): a worklet that never allocates never gives the audio thread's
GC anything to collect. New effects stay native-node or JS-worklet until
profiling says wasm — SIMD/many-instance DSP is the crossover.

Any **new worklet file** (`*-processor.js`, `*.wasmmodule.js`) must be added to the `workletFiles` map in `vite.config.ts` — that's how it's served in dev and copied on build. Miss it and `addModule()` 404s.

## Control idioms

- **Continuous value → knob** (`knob-element`): GATE, SWING, HUMAN, SLIDE, cutoff…
- **Discrete choice → LCD stepper** (label + `[-] lcd [+]`): SCALE, SHAPE, EUCL, ROT…
- **Mode selector → full-width name buttons** spanning the panel (MOOG｜ACID｜SCREAM｜KORG).
- Labels sit on a shared baseline; knobs are centered in the band above them.
- **knob-element fires `change` only on user gestures** (drag/wheel/arrows/
  double-click/typed entry); programmatic `.value` writes re-render silently.
  External writers (MIDI-learn, automation) go through controller setters —
  never rely on a knob echoing a programmatic set back as `change`.
- **One fluency grammar on every continuous control** (U7, knob + fader):
  Shift = fine drag/wheel/arrow (10×, Alt keeps 4×), double-click = default,
  every gesture publishes to the transport strip's `<control-readout>` LCD
  — the single value readout AND typing target (Enter commits, Escape
  cancels, blur commits; mouse travel never sprouts chrome — the per-control
  touch bubble is retired, and only U8's VEL-drag bubble remains),
  Tab focus + arrows
  (focus-scoped, propagation-stopped — armed-KB shortcuts never see them).
  Declaring sites wire `.defaultValue` from the device's default state
  (`createXState()` no-arg IS the default patch — never hardcode it in a
  panel) and, where the panel knows the unit map, `.format`/`.parse` put the
  readout and typed entry in real units (mixer dB/Hz/%, strum ms); without
  them the readout shows the knob's raw value. Steppers auto-repeat on hold
  app-wide via `stepper-hold.ts` (one composed-path document listener): a
  stepper button IS one of the idiom classes `.inc-btn`/`.ch-btn`/`.note-btn`
  — use them and repeat comes free.
- **One pattern grammar on every step grid** (U8, the three sequencer grids,
  MOTION's step lane and LEATHERFACE's blade grid; shared helpers in
  `src/components/common/grid/step-gestures.ts`): Shift+press/drag =
  selection (plain press re-anchors, shift+click extends; ring + veil via
  `--grid-selection-*` tokens), vertical drag on a pad = velocity (1 MIDI/px,
  Shift fine, touch-only VEL bubble; an empty pad paints the brush first;
  in rudiment's RTCH mode the same pull sets the hit's ratchet count 1–16,
  a click adds one, and every ratcheted hit wears its count),
  ROT ◀/▶ + Alt+←/→ rotate the pattern (rudiment per lane within its
  effective length), Ctrl/Cmd+C/V copy/paste through ONE module-scope
  clipboard per device kind (selection = steps clip, none = whole-pattern
  snapshot; rudiment lane CPY/PST carries LEN) — copy reads the CONTROLLER,
  never the element's render mirror, and feel bytes (chance/ratchet,
  slide/tie) always travel; Shift+←/→ extend, ↑/↓ velocity, Escape clears,
  Backspace/CLEAR selection-aware. All of it armed-KB gated on sequencers;
  MOTION's lane and LEATHERFACE's grid are focus-scoped (no KB arming on
  modules or effects; on the blade grid the vertical drag is DEPTH and a
  block is drawn with ties). Selection clears
  on pattern switch and never persists; grid edits are SAB writes — the
  `__pattern_applied` contract stays a pattern-SWITCH affair.

- **Every pressable answers the hand** (U9): components that render a
  `<button>` prepend the shared `pressable-styles.ts` sheet (hover brightens,
  pressed shades + sinks, via the `--pressable-*-brightness` tokens —
  `:where()`-wrapped, so any component rule overrides); non-button pressables
  carry the same pair by hand. External writes (MIDI-learn, automation) FLASH
  the knob/fader (`--control-flash-color`, hooked on silent `.value` sets in
  the primitives — never on `change`). Every user gesture also publishes
  {label, text, source} to the `control-readout` singleton; the transport
  strip's `<control-readout>` LCD shows the last-touched control and types
  back through the source's own parse. Arrangeable = grab/grabbing; a
  velocity drag flips its grid ns-resize.
- **Conditional relevance**: a control that does nothing in the current mode
  stays in place and GHOSTS — `?disabled` on `knob-element`/buttons, plus a
  title saying why; never remove it from the layout. The gate lives where
  ALL input paths converge (e.g. sequels' play/stop handlers gate SYNC for
  toolbar AND Space; its `handleControlChange` gates BPM under SYNC so
  MIDI-learn/automation writes are as inert as the ghosted stepper).
  Examples: FM knob outside FM routing, CYCLE off non-square waves, sequels
  local transport & BPM under SYNC, bus strips' pan/M/S, send knobs on
  return strips, MOTION's RATE/RUN↔DIV under SYNC and its step lane
  outside the STEP shape, every instrument LFO's RATE under its own SYNC
  (DIV ghosts when free; monolog's KEY phase-reset ghosts under SYNC),
  ECHO's TIME under its SYNC, an insert waiting on an unrouted voice
  strip, LEATHERFACE's grid, STEPS, PAT, pages and ROT under CHANCE and
  its ODDS column and PEAK under STEP, and its play and BPM under its
  SYNC (play stays lit while the master runs; BPM shows the master's
  tempo).
- **No explainer copy in panels**: if a device panel or strip needs a caption
  to explain routing or behavior, the UX is wrong — fix the affordance
  (label, placement, ghosting, accent link) instead. `title=` tooltips on
  the control itself are fine; LCDs are the status displays (they may read
  "OFF" / "DENIED" / a device name), never prose.

## Panel / visual language

- **Neutral charcoal panels + one Pantone accent per instrument** (monolog yellow, polyticks cyan, sequels green LCD, beatnik orange, dischord violet, rudiment magenta, rollmops rose).
- **Camaïeu**: a faint per-zone tint over the neutral base, distributed **by function** — same tonal weight, ~±5/channel.
- **Tokenize the look** — add a CSS custom property (per-device configurable), never hardcode a colour/radius/size. Restyle via vars, not edits. **Color values live ONLY in `src/theme/tokens.css.ts`**, in EVERY theme sheet (guarded: no color literals outside `src/theme/`, sheet parity, no fallback-less `var()` nothing defines — and a fallback-less read is for THEME tokens only: a property a component defines exists only where its selector matches, and a `var()` that resolves to nothing voids the whole declaration silently (rudiment's CHNC/RTCH lost their lit fill that way), so component-local properties are always read with a fallback — and theme sheets are COLOR-ONLY — geometry, sizes, gaps, radii, border weights and fonts live in the shared `structuralTokens` block, identical for every skin; the `--pressable-*-brightness` factors are the one judged exception); components reference color tokens without fallbacks, canvas code reads them via `src/theme/read-token.ts`, and structural defaults (`var(--knob-size, 40px)`) keep their fallbacks.
- **Compact-first**: dense, tidy layouts; borrow whitespace toward content.

## Lifecycle — non-negotiables

- **Plugins are instantiated per SLOT** (daw-element walks the slot tree;
  the instance map is keyed by slot id). Never assume one instance per plugin
  id — the same device can be mounted twice.
- **Worklet processors keep all mutable state per instance** (`this._*` or the
  wasm hooks' `state` bag) — a module-scope variable in a processor file is
  shared by every instance and cross-wires them. Load modules via
  `addWorkletModuleOnce`, never raw `addModule`.
- **dispose() must release everything**: controllers dispose their node (which
  posts `__dispose`; processors free the engine and return false from
  process()), and device-slot teardown disposes the plugin + clears its mixer
  routing. New processors must handle `__dispose`.
- **UI elements unsubscribe symmetrically**: stable handler fields,
  addEventListener in connectedCallback, removeEventListener in
  disconnectedCallback (controllers are plain EventTargets — no subscribe
  wrappers). Same for document-level listeners.

## DSP — house standards

- **Band-limit every discontinuous waveform** (polyBLEP/BLAMP; the saw's sign
  convention is documented at `dsp/oscillator.h` `computeSaw`). Naive
  saws/squares alias — the template shows the JS-side idiom.
- **Smooth every param that reaches the audio path** (ramped block buffers or
  ~10 ms one-poles; snap to targets on fresh voices so attacks stay
  percussive). **What a note brings to a voice already sounding is a param
  too**: its velocity and, in mono, its place in the field glide in over
  10 ms (`advanceNote` on polyticks, `sVelocity` on monolog), and a
  smoother already on its target stays exactly on it, so a re-strike at one
  velocity is bit-identical. Mixer/graph gains ramp via `setTargetAtTime`,
  never `setValueAtTime`.
- **One half-band, three copies**: the 31-tap kernel lives in
  `dsp/oversampling.h` (recipe there) and is mirrored by hand in BEATNIK's
  and TAPE's processors (`check:conventions` compares the taps). It delays:
  7 samples for a decimator, 15 up and down (`HalfBand::DECIMATOR_DELAY`,
  `ROUND_TRIP_DELAY`). Anything mixed with an oversampled signal waits as
  long. **A stage that is skipped at zero waits too, and crossfades in**
  (`OversamplerFade`; `_stepSat` on TAPE): `bypass()` keeps the delay at no
  cost, the fade starts only once the decimator has filled, and on the way
  out the amount is held until the fade is done.
- **Envelopes retrigger from their current level, and take at least 2 ms to
  their peak** (`Envelope::reattackSeconds`, amplitude and cutoff alike): the
  wave is under way, so at ATTACK 0 the jump was a step. Only a voice that is
  sounding gets the floor: an attack from silence is untouched, 0 stays 0. A
  full `reset()` is only for silent voices. Flush denormals at feedback-state writes
  (`flushDenormal` in `dsp/constants.h` — wasm has no FTZ).
- **What is cut off fades UNDER what replaces it, and the new sound never
  waits.** POLYTICKS: a stolen note renders one more block on its slot's
  spare kernel (`handOver`, half a cosine) while the new one starts from a
  full reset, as on a free voice; the compensation does not count the
  fading one. BEATNIK's kick and tom: the last sample is held and ramps to
  zero over 3 ms under the new hit (`CutTail`) — it adds to the new hit, so
  retriggers inside a ring are louder than before. A voice with a saturator
  holds its tail AHEAD of it (the snare: behind it, rolls peaked up to 5.5 dB
  higher), only the part that restarts (its tones, never its noise), and at
  the place where it comes out as loud as it was, since velocity comes after.
  Spare kernels are
  COPIES: constructing one draws from the instance's shared seed counters
  and moves every later note's noise.
- **Hard sync goes through `Oscillator::Kernel::hardSync()` +
  `takeSyncTail()`**, never a bare phase reset: a polyBLEP at the restart,
  a BLAMP with it for triangle and sine, no latency.
- **Velocity is perceptual** (`pow 0.6`), **pitch modulation is exponential**
  (semitones), waveshapers get oversampled (`Oversampler2x`), and per-sample
  maps use `exp2(c·log2 base)` over `pow`.
- **Level laws: a knob never takes away what it gives.** A source that
  joins ADDS (polyticks SUB); a blend of uncorrelated sources is
  equal-power (cos/sin), a stack of N uncorrelated copies is scaled
  1/sqrt(N) (unison); polyphony compensation counts voices by envelope
  POWER (Σenv²/max env² — tails don't duck the next note) and is held per
  voice, born on its target (a shared smoothed gain plays every chord
  onset uncompensated). Measure with params SETTLED — polyticks ramps
  them from 0 in the first block, which hides onset spikes.
- **Saturation sits ahead of the filter** on polyticks (`applyDrive`:
  2× tanh, ceiling running to ∞ at 0 so it never steps in, a drive-tied
  soft limit after the filter to bound resonance). `Envelope::Shape::RC`
  (`dsp/envelope.h`) is the percussive amp shape — opt-in per envelope;
  `RAMP` is the default and must stay bit-identical.
- **Stacked copies start on searched phases** (`unisonStartPhase`,
  `dsp/constants.h`): together they thump (+sqrt(N)), spread evenly they
  cancel the fundamental (9–17 dB down, every note swells in). Detune
  spacing is uneven on purpose.
- **A drum voice's level is a measured contract** (BEATNIK):
  `npm run measure:beatnik -- --targets` renders the real processor file
  offline (INIT, velocity 127, 32 hits per voice) and fails on a 0.3 dB
  drift. `VOICE_TRIM` × `OUT_GAIN` in `_mix` is the ONE place a voice's
  level is set (main sum and separate outs alike), and `--targets` also
  fails when a metal voice's peak leaves its median. Tune a drum to its
  MEDIAN peak; a voice whose peak swings from hit to hit is not tuned by
  peak — close the swing first. The metal banks swung up to 9 dB while
  they free-ran; every trigger now `strike()`s its bank onto SEARCHED
  start phases (the unison rule above, applied to squares: search again
  if the frequencies, the filters or the hold move), and two voices that
  share a bank never share a start set — on one set a CH and an OH on
  the same frame were one signal, +6 dB. A denser free-running bank
  swings MORE, not less. **Judge a revoice at
  EQUAL PEAK by its RMS over the first 50 ms**, against the voice it
  replaces, before anyone listens: a transient added to a peak-tuned
  voice takes the trim down and the body with it (the first snare build
  lost 2 dB that way) unless something bounds the peak — the snare and
  clap saturators, ahead of velocity so the colour never moves.
- **A wasm engine change is held to a render, not to a reading**
  (`scripts/measure-engines.mjs`): `npm run measure:engines -- --check`
  re-renders 127 fixed scenarios through the real controller → processor →
  kernel chain and fails on any sample that moved; `measure:polyticks` /
  `measure:monolog` print level, inharmonic residue and CPU. A change that
  should not sound passes `--check`; one that should says which scenarios
  moved and why, then `--snapshot`s. The kernels are git-ignored build
  output from a pinned emscripten (`EMSDK_IMAGE` in the Makefile; the
  Pages workflow installs its own version): when a hash moves
  unexpectedly, build the untouched sources in a scratch folder first and
  `--check --wasm` that, so the compiler is ruled out. A new scenario
  joins the set with the feature it covers.
- Full findings ledger + deferred DSP work: `docs/dsp-audit.md`.
- External technique lookup: `docs/dsp-references/` — digests of dspguide.com
  (filters, FFT, precision) and musicdsp.org Synthesis (57 entries, comment
  fixes, a verdict each). Open its README first.

## Params — invariants

- **Append params, never reorder** — indices are baked into saved presets.
- `PARAM_COUNT` must be identical in **all three**: the TS param enum, the C++ `ParamId`, and the `*-processor.js` const. A mismatch silently misaligns *every* param.
- Backward-compat: new state fields get defaults and flow through `mergeSection` so old presets keep loading.
- **A device rename is a translation on read.** Plugin ids are stored in
  sessions, presets and exports, so a renamed device keeps loading through
  `RENAMED_PLUGINS` (`core/rack-storage.ts`, applied in `sanitizeEntry`):
  the old id maps to the new one and the slot's auto-numbered name follows
  (poly-ticks → polyticks, drumlin → beatnik, stutter → leatherface).
  Append there; never drop an entry.

## Verify before saying "done"

1. `npm run check` — `tsc --noEmit` + the convention smoke test (`check:conventions`) that asserts every synth's `PARAM_COUNT` is aligned across its layers (the untyped `processor.js` const `tsc` can't see) and the template still registers. After touching `src/dsp/` or an `engine/` folder: `make build`, then `npm run measure:engines -- --check`; after touching BEATNIK's processor: `npm run measure:beatnik -- --targets`, `-- --samples` and `-- --retriggers`.
2. Drive the **live app** (HMR is already running): traverse shadow DOM, treat the **controller as source of truth** (read it back, not just the UI array), `await el.updateComplete` between steps (not `requestAnimationFrame` — it stalls when the browser pane is hidden; `innerWidth === 0` means hidden, so geometry is unreliable).
3. Clean up any scratch pattern/state you created.
4. Report failures with the actual output; never claim a rebuild/verify you didn't run.

## The template instrument (living reference)

`src/instruments/template/` is a minimal JS-worklet synth that's **opt-in**: it
only registers/appears when you load the app with a `?template` URL flag (dev
only, never shipped), so it never clutters normal work. `tsc` still compiles it
either way. It wires every cross-concern the right way — registration, params,
controller, state/presets, MIDI-learn, and all the control/panel idioms. It's
executable documentation: **clone this folder to start a new synth.** Because it
compiles and renders alongside everything, a breaking API change breaks *it*
first. When you change a shared primitive or a design rule, update the template
in the same commit (and this file / the `add-synth` skill).

## Where the deeper rules live

- `ROADMAP.md` — the ordered metaplan of upcoming projects (DAW direction); pick the top open item, plan it, execute, mark it done there.
- `UI-ROADMAP.md` — the UI/UX track (skins, space, zones, fluency): iterative by design, screenshot-driven, **the eye is the QA** — visual changes stay uncommitted until the owner looks.
- Skill `add-synth` — the full param-plumbing checklist + cross-concern scaffold for a new synth.
- Memory: `design-language`, `lcd-and-controls-are-tokenized`, `sequels-step-data-layout`.
