/**
 * GPU memory safety. Mobile Safari (iPhone/iPad) gives a page little GPU memory and kills the WebGL
 * context when it is exceeded; Babylon then fails with "Unable to create … buffer". We start such
 * devices in a light quality, and after any GPU allocation failure we remember it and reload once
 * in safe mode.
 */
import type { QualityId } from "../render/SceneManager";

const SAFE_KEY = "chainreaction.safeGpu";
const RETRY_KEY = "chainreaction.safeGpuRetried";
const QUALITY_IDS: QualityId[] = ["performance", "balanced", "high", "ultra", "offline"];

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Phones and tablets, including iPadOS (which reports itself as a Mac with a touch screen). */
export function isConstrainedDevice(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** True when the device should stay in light quality (mobile, or a GPU failure happened before). */
export function isSafeMode(): boolean {
  return isConstrainedDevice() || storage()?.getItem(SAFE_KEY) === "1";
}

/** `?quality=…` wins; otherwise Performance in safe mode and High elsewhere. */
export function initialQuality(): QualityId {
  const q = new URLSearchParams(location.search).get("quality") as QualityId | null;
  if (q && QUALITY_IDS.includes(q)) return q;
  return isSafeMode() ? "performance" : "high";
}

export function isGpuAllocationError(message: string): boolean {
  return /Unable to create|out of memory|CONTEXT_LOST/i.test(message);
}

let handled = false;

/**
 * Remember the failure, then reload once in safe mode; if that already happened, show a message.
 * Returns true when it took over (the caller should stop).
 */
export function handleGpuFailure(message: string): boolean {
  if (handled) return true;
  handled = true;
  const s = storage();
  s?.setItem(SAFE_KEY, "1");
  if (s && s.getItem(RETRY_KEY) !== "1") {
    s.setItem(RETRY_KEY, "1");
    location.reload();
    return true;
  }
  showGpuMessage(message);
  return true;
}

function showGpuMessage(message: string): void {
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;" +
    "background:rgba(10,10,12,.92);color:#efefef;font:14px/1.5 system-ui,sans-serif;padding:24px";
  box.innerHTML = `<div style="max-width:460px;text-align:center">
    <div style="font-size:17px;font-weight:600;margin-bottom:8px">The graphics processor ran out of memory</div>
    <div style="color:#9c9c9c;margin-bottom:16px">This device limits how much GPU memory a web page may use.
    The laboratory is already in its lightest quality. Close other tabs and try again, or use a smaller layout.</div>
    <div style="color:#6c6c6c;font-size:12px;margin-bottom:16px">${message.replace(/</g, "&lt;")}</div>
    <button style="background:#e76624;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;cursor:pointer">Reload</button>
  </div>`;
  box.querySelector("button")!.addEventListener("click", () => {
    storage()?.removeItem(RETRY_KEY);
    location.reload();
  });
  document.body.appendChild(box);
}

/**
 * Catch allocation failures thrown later, inside the render loop. A plain context loss (app switch on
 * iOS) is left to Babylon, which restores the context by itself.
 */
export function installGpuFailureHandlers(): void {
  window.addEventListener("error", (e) => {
    const m = e.error instanceof Error ? e.error.message : String(e.message ?? "");
    if (/^Unable to create/.test(m)) handleGpuFailure(m);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const m = e.reason instanceof Error ? e.reason.message : String(e.reason ?? "");
    if (/^Unable to create/.test(m)) handleGpuFailure(m);
  });
}
