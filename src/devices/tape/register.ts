import { pluginRegistry } from "../../core/plugin-registry";
import { TapeController } from "./tape-controller";
import "./ui/tape-element";

// The lo-fi colour box (Niun Niggung pass, item 14): the degrade chain lives
// in tape-processor.js, served through vite's workletFiles map and loaded by
// the shell (addWorkletModuleOnce) before the factory runs. Params travel
// the node's port as raw 0..127 — not SharedParamBuffer, which is the
// instrument contract.
pluginRegistry.register({
  descriptor: {
    id: "tape",
    name: "TAPE",
    kind: "effect",
    accent: "var(--tape-accent)",
    type: "instrument",
    naturalWidth: true,
  },
  controllerFactory: (audioContext: AudioContext) => new TapeController(audioContext),
  elementTag: "tape-element",
  workletModules: ["tape-processor.js"],
});
