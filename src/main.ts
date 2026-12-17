import "./ui/styles.css";
import { Application } from "./app/Application";
import { Ui } from "./ui/Ui";
import { handleGpuFailure, installGpuFailureHandlers, isGpuAllocationError } from "./app/gpuSafety";

async function main(): Promise<void> {
  installGpuFailureHandlers();
  const app = new Application();
  (window as any).__app = app;
  try {
    await app.init();
    const ui = new Ui(app);
    (window as any).__ui = ui;
    await ui.init();
    document.getElementById("loading")!.classList.add("hidden");
  } catch (e) {
    console.error(e);
    if (isGpuAllocationError((e as Error).message) && handleGpuFailure((e as Error).message)) return;
    const l = document.getElementById("loading")!;
    l.innerHTML = `<div style="color:#ff5d6c;max-width:520px;text-align:center">Failed to start: ${(e as Error).message}</div>`;
  }
}

void main();
