import { pluginRegistry } from "../../core/plugin-registry";
import { ConsoleController } from "./console-controller";
import "./ui/console-element";

// The mixer as a device (item 29): CONSOLE is the default — the first-launch
// rack ships one mounted, and legacy sessions synthesize one at restore.
// kind:"mixer" + type:"control": no MIDI channels, but it DOES take a strip
// on whatever mixer it feeds (mixers route into mixers), resolved by the
// shell like any feeder. Native-graph only: no worklets, no build step.
pluginRegistry.register({
  descriptor: {
    id: "console",
    name: "CONSOLE",
    kind: "mixer",
    accent: "var(--console-accent)",
    type: "control",
    naturalWidth: true,
  },
  controllerFactory: (audioContext: AudioContext) => new ConsoleController(audioContext),
  elementTag: "console-element",
});
