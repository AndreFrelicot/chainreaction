/**
 * Finger tracking on the 3D canvas, shared by the tools: one finger belongs to the active tool, two
 * fingers to the camera (pinch to zoom, drag to pan). `multi` becomes true with the second finger and
 * stays true until a new gesture starts, so lifting the fingers one by one never counts as a tap.
 */
export class TouchTracker {
  private ids = new Set<number>();
  private multiListeners: (() => void)[] = [];
  multi = false;

  constructor(canvas: HTMLCanvasElement) {
    // capture phase: runs before the 3D engine dispatches the same event to the tools and the camera
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType !== "touch") return;
        if (!this.ids.size) this.multi = false;
        this.ids.add(e.pointerId);
        if (this.ids.size > 1 && !this.multi) {
          this.multi = true;
          this.multiListeners.forEach((f) => f());
        }
      },
      true,
    );
    const up = (e: PointerEvent) => this.ids.delete(e.pointerId);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  }

  /** Called when a second finger lands: tools drop what the first finger had started. */
  onMulti(fn: () => void): void {
    this.multiListeners.push(fn);
  }
}

/** The main pointer is a finger (phones and tablets). */
export const isCoarsePointer = (): boolean => window.matchMedia("(pointer: coarse)").matches;

/**
 * Compact interface: panels become a sheet under the scene, modes a tab bar. Keep in sync with the
 * media query of the "compact layout" block in src/ui/styles.css.
 */
export const COMPACT_QUERY = "(max-width: 900px), (max-height: 500px) and (pointer: coarse)";
