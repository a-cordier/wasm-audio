import { defineConfig, Plugin } from "vite";
import { resolve } from "path";
import { copyFileSync, mkdirSync, readFileSync } from "fs";

const workletFiles: Record<string, string> = {
  "synth-processor.js": "src/instruments/polyticks",
  "voice-kernel.wasmmodule.js": "src/instruments/polyticks/engine",
  "wasm-worklet-processor.js": "src/runtime",
  "worklet-drain.js": "src/midi/transport",
  "seq-processor.js": "src/instruments/sequels",
  "monolog-processor.js": "src/instruments/monolog",
  "monolog-kernel.wasmmodule.js": "src/instruments/monolog/engine",
  "template-processor.js": "src/instruments/template",
  "grainfield-processor.js": "src/instruments/grainfield",
  "grainfield-recorder.js": "src/instruments/grainfield",
  "beatnik-processor.js": "src/instruments/beatnik",
  "dischord-processor.js": "src/instruments/dischord",
  "rudiment-processor.js": "src/instruments/rudiment",
  "rollmops-processor.js": "src/instruments/rollmops",
  "automation-processor.js": "src/devices/automation",
  "song-processor.js": "src/devices/song",
  "verb-processor.js": "src/devices/verb",
  "tape-processor.js": "src/devices/tape",
  "leatherface-processor.js": "src/devices/leatherface",
};

const BASE = "/wasm-audio/";

function workletsPlugin(): Plugin {
  return {
    name: "worklets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let path = req.url?.split("?")[0] ?? "";
        if (path.startsWith(BASE)) {
          path = path.slice(BASE.length);
        } else if (path.startsWith("/")) {
          path = path.slice(1);
        }
        const fileName = path;
        if (fileName && fileName in workletFiles) {
          try {
            const dir = resolve(__dirname, workletFiles[fileName]);
            const content = readFileSync(resolve(dir, fileName), "utf-8");
            res.setHeader("Content-Type", "application/javascript");
            res.end(content);
            return;
          } catch {
            // fall through to next handler
          }
        }
        next();
      });
    },
    writeBundle() {
      const dest = resolve(__dirname, "dist");
      mkdirSync(dest, { recursive: true });
      for (const [file, srcDir] of Object.entries(workletFiles)) {
        try {
          copyFileSync(resolve(__dirname, srcDir, file), resolve(dest, file));
        } catch {
          // voice-kernel.wasmmodule.js may not exist if make hasn't run
        }
      }
    },
  };
}

/* The dev and preview servers send COOP/COEP themselves (below), so the
 * coi-serviceworker shim is GitHub-Pages-only equipment. A service worker
 * registered on localhost outlives server restarts and localStorage.clear()
 * and can serve weeks-old modules — so in dev we not only drop the script,
 * we actively unregister any worker a previous visit left behind. */
function noServiceWorkerInDev(): Plugin {
  return {
    name: "no-service-worker-in-dev",
    apply: "serve",
    transformIndexHtml: {
      order: "pre", // before Vite's base rewrite touches the src
      handler(html) {
        return html.replace(
          /<script src="[^"]*coi-serviceworker\.js"><\/script>/,
          "<script>navigator.serviceWorker?.getRegistrations?.()" +
            ".then((rs) => rs.forEach((r) => r.unregister()));</script>",
        );
      },
    },
  };
}

export default defineConfig({
  base: "/wasm-audio/",
  plugins: [workletsPlugin(), noServiceWorkerInDev()],
  server: {
    headers: {
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
    },
  },
});
