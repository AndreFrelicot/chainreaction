import { defaultLaunch } from "../analytics/ExperimentRunner";
import type { LaunchDef } from "../core/types";
import type { Preset } from "./presets";
import { migrateProject, type Project } from "./Project";

/** An experiment saved by the user, kept in this browser only. */
export interface UserPreset {
  id: string;
  name: string;
  traps: number;
  saved: number;
  /** Serialized project (same content as a downloaded project file). */
  json: string;
}

const DB_NAME = "chainreaction-presets";
const STORE = "presets";
const TINT = "#f4f1ea";

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Entry for a project; it takes the place (and id) of an entry that already has this name. */
export function makeUserPreset(list: readonly UserPreset[], name: string, json: string, now = Date.now()): UserPreset {
  const project = JSON.parse(json) as Project;
  return {
    id: list.find((p) => sameName(p.name, name))?.id ?? `user-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: name.trim(),
    traps: project.layout.traps.length,
    saved: now,
    json: JSON.stringify({ ...project, name: name.trim() }),
  };
}

/** The same shape as the built-in presets. Without a scheduled release, one ball starts the reaction. */
export function toPreset(u: UserPreset): Preset {
  return {
    id: u.id,
    title: u.name,
    description: `${u.traps} traps · saved ${new Date(u.saved).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" })}`,
    tint: TINT,
    build: () => {
      const p = migrateProject(JSON.parse(u.json));
      if (!p.schedule.length && p.layout.traps.length) p.schedule = [defaultLaunch(p.layout)];
      return p;
    },
  };
}

/** Balls released by hand in a run: its launches that are not already scheduled in the project. */
export function handReleases(all: readonly LaunchDef[], schedule: readonly LaunchDef[]): LaunchDef[] {
  const seen = new Set(schedule.map((l) => JSON.stringify(l)));
  return all.filter((l) => {
    const k = JSON.stringify(l);
    return !seen.has(k) && !!seen.add(k);
  });
}

/**
 * The user's presets, in their own IndexedDB database: clearing or evicting cached simulations never
 * touches them, and large layouts do not hit the localStorage quota. Unlike the cache, a failed write
 * is reported to the caller.
 */
export class UserPresets {
  list: UserPreset[] = [];
  private dbP: Promise<IDBDatabase> | null = null;

  constructor(private onChange: () => void = () => {}) {}

  private db(): Promise<IDBDatabase> {
    this.dbP ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: "id" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error("Browser storage is unavailable"));
    }).catch((e) => {
      this.dbP = null; // let the next attempt retry
      throw e;
    });
    return this.dbP;
  }

  private async write(fn: (s: IDBObjectStore) => void): Promise<void> {
    const tx = (await this.db()).transaction(STORE, "readwrite");
    fn(tx.objectStore(STORE));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Browser storage refused the write"));
    });
  }

  async load(): Promise<void> {
    try {
      const get = (await this.db()).transaction(STORE).objectStore(STORE).getAll();
      const all = await new Promise<UserPreset[]>((resolve, reject) => {
        get.onsuccess = () => resolve(get.result as UserPreset[]);
        get.onerror = () => reject(get.error);
      });
      this.set(all);
    } catch (e) {
      console.warn("[presets] browser storage unavailable", e);
    }
  }

  async save(name: string, json: string): Promise<UserPreset> {
    const p = makeUserPreset(this.list, name, json);
    await this.write((s) => s.put(p));
    void navigator.storage?.persist?.().catch(() => false); // ask the browser not to evict them
    this.set([...this.list.filter((x) => x.id !== p.id), p]);
    return p;
  }

  async remove(id: string): Promise<void> {
    await this.write((s) => s.delete(id));
    this.set(this.list.filter((x) => x.id !== id));
  }

  private set(list: UserPreset[]): void {
    this.list = list.sort((a, b) => b.saved - a.saved);
    this.onChange();
  }
}
