import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";

/**
 * Hash of everything the physics result depends on: the simulation and core sources, the recording
 * format and the installed Havok build. Cached recordings (src/replay/RecordingCache.ts) are keyed
 * by it, so any change to the physics code invalidates them.
 */
function simBuildId(): string {
  const h = createHash("sha256");
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts")) h.update(p).update(readFileSync(p));
    }
  };
  walk("src/sim");
  walk("src/core");
  h.update(readFileSync("src/replay/Recording.ts"));
  try {
    h.update(readFileSync("node_modules/@babylonjs/havok/package.json"));
  } catch {
    /* not installed (should not happen in a build) */
  }
  return h.digest("hex").slice(0, 16);
}

const SIM_BUILD = JSON.stringify(simBuildId());

export default defineConfig({
  define: { __SIM_BUILD__: SIM_BUILD },
  // Havok ships its own .wasm next to the ES module; keep it out of dep pre-bundling
  optimizeDeps: { exclude: ["@babylonjs/havok"] },
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  server: { port: 5173 },
  preview: { port: 4173, strictPort: true },
  test: { environment: "node", testTimeout: 120000, include: ["tests/**/*.test.ts"] },
} as never);
