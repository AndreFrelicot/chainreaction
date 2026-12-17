import { icon } from "./icons";

/** Tiny DOM toolkit: declarative-ish controls bound to plain objects. */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(e.style, v);
    else e.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export function clear(e: HTMLElement): void {
  e.replaceChildren();
}

export function panelTitle(text: string, right?: Node): HTMLElement {
  return el("div", { class: "panel-title" }, el("span", {}, text), right ?? null);
}

/** Open/closed state of each section, remembered across panel re-renders and sessions. */
const SECTION_STATE_KEY = "cr.sections.v1";
const sectionState: Record<string, boolean> = (() => {
  try {
    return JSON.parse(localStorage.getItem(SECTION_STATE_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
})();

function rememberSection(key: string, collapsed: boolean): void {
  sectionState[key] = collapsed;
  try {
    localStorage.setItem(SECTION_STATE_KEY, JSON.stringify(sectionState));
  } catch {
    /* storage unavailable (private mode): state lasts for the session */
  }
}

/**
 * A collapsible panel section. `collapsed` is only the initial state: once the user opens or closes a
 * section, that choice is kept (per `key`, default the title) when panels are rebuilt.
 */
export function section(
  title: string,
  body: (Node | null | false)[],
  opts: { collapsed?: boolean; badge?: string; id?: string; key?: string } = {},
): HTMLElement {
  const key = opts.key ?? opts.id ?? title;
  const collapsed = sectionState[key] ?? !!opts.collapsed;
  const bodyEl = el("div", { class: "section-body" }, ...body);
  const head = el(
    "div",
    { class: "section-head" },
    el("span", {
      class: "chev",
      html: '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3.5l3 3 3-3" stroke="currentColor" fill="none" stroke-width="1.5"/></svg>',
    }),
    el("span", {}, title),
    opts.badge ? el("span", { class: "badge" }, opts.badge) : null,
  );
  const s = el("div", { class: "section" + (collapsed ? " collapsed" : ""), id: opts.id }, head, bodyEl);
  head.addEventListener("click", () => rememberSection(key, s.classList.toggle("collapsed")));
  return s;
}

export function row(label: string, control: Node, tip?: string): HTMLElement {
  return el("div", { class: "row", "data-tip": tip }, el("label", {}, label), el("div", { class: "ctl" }, control));
}

export interface SliderOpts {
  min: number;
  max: number;
  step?: number;
  unit?: string;
  scale?: number; // display multiplier (e.g. 1000 for mm)
  digits?: number;
  tip?: string;
  log?: boolean;
  onChange?: (v: number) => void;
  onInput?: (v: number) => void;
  warn?: () => boolean;
}

/** Slider + numeric field bound to obj[key]. */
export function slider<T extends Record<string, any>>(label: string, obj: T, key: keyof T, o: SliderOpts): HTMLElement {
  const scale = o.scale ?? 1;
  const digits = o.digits ?? 2;
  const toPos = (v: number) => (o.log ? Math.log(v / o.min) / Math.log(o.max / o.min) : (v - o.min) / (o.max - o.min));
  const fromPos = (p: number) => (o.log ? o.min * Math.pow(o.max / o.min, p) : o.min + p * (o.max - o.min));
  const range = el("input", { type: "range", min: 0, max: 1000, step: 1 }) as HTMLInputElement;
  const num = el("input", { class: "num", type: "text" }) as HTMLInputElement;
  const r = row(label, el("div", { class: "ctl" }, range, num, o.unit ? el("span", { class: "unit" }, o.unit) : null), o.tip);
  const sync = () => {
    const v = obj[key] as number;
    const p = Math.max(0, Math.min(1, toPos(v)));
    range.value = String(Math.round(p * 1000));
    range.style.setProperty("--p", `${p * 100}%`);
    num.value = (v * scale).toFixed(digits);
    r.classList.toggle("warn", !!o.warn?.());
  };
  const set = (v: number, final: boolean) => {
    if (o.step) v = Math.round(v / o.step) * o.step;
    v = Math.max(o.min, Math.min(o.max, v));
    (obj as any)[key] = v;
    sync();
    o.onInput?.(v);
    if (final) o.onChange?.(v);
  };
  range.addEventListener("input", () => set(fromPos(+range.value / 1000), false));
  range.addEventListener("change", () => set(fromPos(+range.value / 1000), true));
  num.addEventListener("change", () => {
    const v = parseFloat(num.value);
    if (Number.isFinite(v)) set(v / scale, true);
    else sync();
  });
  num.addEventListener("keydown", (e) => e.stopPropagation());
  (r as any).sync = sync;
  sync();
  return r;
}

export function toggle<T extends Record<string, any>>(
  label: string,
  obj: T,
  key: keyof T,
  onChange?: (v: boolean) => void,
  tip?: string,
): HTMLElement {
  const input = el("input", { type: "checkbox" }) as HTMLInputElement;
  input.checked = !!obj[key];
  input.addEventListener("change", () => {
    (obj as any)[key] = input.checked;
    onChange?.(input.checked);
  });
  const r = row(label, el("label", { class: "toggle" }, input, el("span")), tip);
  (r as any).sync = () => (input.checked = !!obj[key]);
  return r;
}

export function select<T extends Record<string, any>>(
  label: string,
  obj: T,
  key: keyof T,
  options: [string, string][] | string[],
  onChange?: (v: string) => void,
  tip?: string,
): HTMLElement {
  const s = el("select") as HTMLSelectElement;
  for (const o of options) {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    s.append(el("option", { value: v }, t));
  }
  s.value = String(obj[key]);
  s.addEventListener("change", () => {
    const cur = obj[key];
    (obj as any)[key] = typeof cur === "number" ? +s.value : s.value;
    onChange?.(s.value);
  });
  s.addEventListener("keydown", (e) => e.stopPropagation());
  const r = label ? row(label, s, tip) : s;
  (r as any).sync = () => (s.value = String(obj[key]));
  return r;
}

export function colorInput<T extends Record<string, any>>(
  label: string,
  obj: T,
  key: keyof T,
  onChange?: (v: number) => void,
): HTMLElement {
  const c = el("input", { type: "color" }) as HTMLInputElement;
  c.value = "#" + (obj[key] as number).toString(16).padStart(6, "0");
  c.addEventListener("input", () => {
    (obj as any)[key] = parseInt(c.value.slice(1), 16);
    onChange?.(obj[key]);
  });
  return row(label, c);
}

export function textInput<T extends Record<string, any>>(
  label: string,
  obj: T,
  key: keyof T,
  onChange?: (v: string) => void,
): HTMLElement {
  const t = el("input", { class: "txt", type: "text", value: String(obj[key]) }) as HTMLInputElement;
  t.addEventListener("change", () => {
    (obj as any)[key] = t.value;
    onChange?.(t.value);
  });
  t.addEventListener("keydown", (e) => e.stopPropagation());
  return row(label, t);
}

export function button(
  text: string,
  onClick: () => void,
  opts: { icon?: string; cls?: string; tip?: string; id?: string } = {},
): HTMLButtonElement {
  const b = el("button", {
    class: "btn " + (opts.cls ?? ""),
    "data-tip": opts.tip,
    id: opts.id,
    html: (opts.icon ? icon(opts.icon) : "") + (text ? `<span>${text}</span>` : ""),
  }) as HTMLButtonElement;
  b.addEventListener("click", onClick);
  return b;
}

export function chips(options: [string, string][], current: string, onPick: (v: string) => void): HTMLElement {
  const wrap = el("div", { class: "chips" });
  for (const [v, t] of options) {
    const c = el("span", { class: "chip" + (v === current ? " active" : "") }, t);
    c.addEventListener("click", () => {
      wrap.querySelectorAll(".chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      onPick(v);
    });
    wrap.append(c);
  }
  return wrap;
}

export function toast(msg: string, err = false, ms = 2600): void {
  const host = document.getElementById("toast")!;
  const t = el("div", { class: "toast-item" + (err ? " err" : "") }, msg);
  host.append(t);
  setTimeout(() => t.remove(), ms);
}

/** Global tooltip for [data-tip] elements. */
export function installTooltips(): void {
  if (window.matchMedia("(hover: none)").matches) return; // a tap would leave them on screen
  let tip: HTMLElement | null = null;
  let timer = 0;
  document.addEventListener("mouseover", (e) => {
    const t = (e.target as HTMLElement).closest?.("[data-tip]") as HTMLElement | null;
    clearTimeout(timer);
    tip?.remove();
    tip = null;
    if (!t || !t.dataset.tip) return;
    timer = window.setTimeout(() => {
      tip = el("div", { class: "tip" }, t.dataset.tip!);
      document.body.append(tip);
      const r = t.getBoundingClientRect();
      const w = tip.offsetWidth;
      tip.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2)) + "px";
      tip.style.top = (r.bottom + 6 + tip.offsetHeight > window.innerHeight ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + "px";
    }, 450);
  });
}

export function modal(content: HTMLElement): () => void {
  const root = document.getElementById("modal-root")!;
  const close = () => bg.remove();
  const x = button("", close, { icon: "x", cls: "icon ghost modal-close" });
  x.setAttribute("aria-label", "Close");
  const bg = el("div", { class: "modal-bg" }, el("div", { class: "modal" }, x, content));
  bg.addEventListener("click", (e) => {
    if (e.target === bg) close();
  });
  root.append(bg);
  return close;
}

export function download(blob: Blob, name: string): void {
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const i = el("input", { type: "file", accept }) as HTMLInputElement;
    i.addEventListener("change", () => resolve(i.files?.[0] ?? null));
    i.click();
  });
}

export function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}

export function fmtBytes(b: number): string {
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  return (b / 1024 / 1024).toFixed(1) + " MB";
}
