import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import { Recording, RECORDING_VERSION } from "./Recording";

declare const __SIM_BUILD__: string | undefined;

/**
 * Identifies the physics code a recording was computed with: a hash of the simulation sources,
 * injected at build time (vite.config.ts). A cached recording from another build is never reused,
 * since a code change may change the result.
 */
export const SIM_BUILD: string = typeof __SIM_BUILD__ === "string" ? __SIM_BUILD__ : "dev";

/** 53-bit string hash (cyrb53). Two seeds are combined into the key, so collisions are negligible. */
function hash53(str: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Cache key of a simulation: everything the deterministic simulation depends on (layout, physics,
 * initial launches, record rate) plus the physics code build and the recording format.
 */
export function recordingKey(layout: LayoutDef, settings: PhysicsSettings, launches: LaunchDef[], sampleHz: number): string {
  const sorted = [...launches].sort((a, b) => a.t - b.t);
  const s = JSON.stringify([SIM_BUILD, RECORDING_VERSION, sampleHz, settings, sorted, layout]);
  return `${hash53(s, 1)}-${hash53(s, 2)}-${s.length.toString(36)}`;
}

interface Meta {
  key: string;
  size: number;
  used: number;
}

const DB_NAME = "chainreaction-cache";
const BLOBS = "recordings";
const META = "meta";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Completed simulations, so that replaying a preset, restarting or reloading the page never
 * recomputes the physics. Two levels: a few recordings in memory (instant), and the browser's
 * IndexedDB (survives reloads; least recently used entries are evicted beyond the size budget).
 * Every failure (private browsing, quota, old browser) silently degrades to "not cached".
 */
export class RecordingCache {
  private mem = new Map<string, Recording>();
  private dbP: Promise<IDBDatabase | null> | null = null;

  constructor(
    /** Memory level budget. */
    private memBytes = 300e6,
    private memEntries = 3,
    /** IndexedDB level budget. */
    private diskBytes = 600e6,
    private diskEntries = 40,
  ) {}

  private db(): Promise<IDBDatabase | null> {
    if (this.dbP) return this.dbP;
    this.dbP = new Promise((resolve) => {
      try {
        if (typeof indexedDB === "undefined") return resolve(null);
        const open = indexedDB.open(DB_NAME, 1);
        open.onupgradeneeded = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
          if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => resolve(null);
        open.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbP;
  }

  /** A recording matches a key when its own header (layout, physics, launches, rate) hashes to it. */
  static matches(key: string, rec: Recording): boolean {
    const h = rec.header;
    return rec.complete && recordingKey(h.layout, h.settings, h.launches, h.sampleHz) === key;
  }

  /** A complete recording for this key, or null. Entries that do not match their key are dropped. */
  async get(key: string): Promise<Recording | null> {
    const m = this.mem.get(key);
    if (m && !RecordingCache.matches(key, m)) {
      this.mem.delete(key);
      return null;
    }
    if (m) {
      // refresh LRU order
      this.mem.delete(key);
      this.mem.set(key, m);
      return m;
    }
    try {
      const db = await this.db();
      if (!db) return null;
      const tx = db.transaction([BLOBS, META], "readwrite");
      const blob = (await req(tx.objectStore(BLOBS).get(key))) as Blob | undefined;
      if (!blob) return null;
      const meta = (await req(tx.objectStore(META).get(key))) as Meta | undefined;
      if (meta) tx.objectStore(META).put({ ...meta, used: Date.now() });
      const rec = await Recording.deserialize(await blob.arrayBuffer());
      if (!RecordingCache.matches(key, rec)) {
        console.warn("[cache] entry does not match its key, dropped", key);
        const del = db.transaction([BLOBS, META], "readwrite");
        del.objectStore(BLOBS).delete(key);
        del.objectStore(META).delete(key);
        return null;
      }
      this.remember(key, rec);
      return rec;
    } catch (e) {
      console.warn("[cache] read failed", e);
      return null;
    }
  }

  /** Store a complete recording (memory now, IndexedDB in the background). */
  put(key: string, rec: Recording): void {
    if (!RecordingCache.matches(key, rec)) return; // incomplete, or not the run this key describes
    this.remember(key, rec);
    void this.persist(key, rec);
  }

  private remember(key: string, rec: Recording): void {
    this.mem.delete(key);
    this.mem.set(key, rec);
    let total = 0;
    for (const r of this.mem.values()) total += r.byteSize();
    for (const [k, r] of this.mem) {
      if (this.mem.size <= 1 || (this.mem.size <= this.memEntries && total <= this.memBytes)) break;
      total -= r.byteSize();
      this.mem.delete(k);
    }
  }

  private async persist(key: string, rec: Recording): Promise<void> {
    try {
      const db = await this.db();
      if (!db) return;
      const blob = rec.serialize();
      const tx = db.transaction([BLOBS, META], "readwrite");
      tx.objectStore(BLOBS).put(blob, key);
      tx.objectStore(META).put({ key, size: blob.size, used: Date.now() } satisfies Meta);
      await txDone(tx);
      await this.evict(db);
    } catch (e) {
      console.warn("[cache] write failed", e);
    }
  }

  private async evict(db: IDBDatabase): Promise<void> {
    const tx = db.transaction([BLOBS, META], "readwrite");
    const metas = ((await req(tx.objectStore(META).getAll())) as Meta[]).sort((a, b) => b.used - a.used);
    let total = 0;
    metas.forEach((m, i) => {
      total += m.size;
      if (i > 0 && (i >= this.diskEntries || total > this.diskBytes)) {
        tx.objectStore(BLOBS).delete(m.key);
        tx.objectStore(META).delete(m.key);
      }
    });
    await txDone(tx);
  }

  /** Forget everything (memory and IndexedDB). */
  async clear(): Promise<void> {
    this.mem.clear();
    try {
      const db = await this.db();
      if (!db) return;
      const tx = db.transaction([BLOBS, META], "readwrite");
      tx.objectStore(BLOBS).clear();
      tx.objectStore(META).clear();
      await txDone(tx);
    } catch {
      /* nothing to clear */
    }
  }

  /** Number of entries and bytes stored in IndexedDB. */
  async usage(): Promise<{ entries: number; bytes: number }> {
    try {
      const db = await this.db();
      if (!db) return { entries: 0, bytes: 0 };
      const metas = (await req(db.transaction(META).objectStore(META).getAll())) as Meta[];
      return { entries: metas.length, bytes: metas.reduce((s, m) => s + m.size, 0) };
    } catch {
      return { entries: 0, bytes: 0 };
    }
  }
}
