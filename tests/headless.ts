import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import HavokPhysics from "@babylonjs/havok";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Simulation } from "../src/sim/Simulation";

let hkPromise: Promise<unknown> | null = null;
const require = createRequire(import.meta.url);

export function loadHavok(): Promise<unknown> {
  if (!hkPromise) {
    const wasmPath = require.resolve("@babylonjs/havok/lib/esm/HavokPhysics.wasm");
    hkPromise = HavokPhysics({ wasmBinary: readFileSync(wasmPath) } as never);
  }
  return hkPromise;
}

let engine: NullEngine | null = null;
export async function createSim(): Promise<Simulation> {
  const hk = await loadHavok();
  engine ??= new NullEngine();
  return new Simulation(hk, engine);
}
