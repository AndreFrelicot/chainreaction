// Headless smoke/screenshot helper.
// usage: node scripts/shot.mjs <url> <out.png> [jsFileToEvaluate] [waitMs]
// The optional script is evaluated in the page (async function body) after the app has loaded.
import { chromium } from "playwright-core";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
  for (const d of dirs) {
    const p = join(base, d, "chrome-linux64/chrome");
    if (existsSync(p)) return p;
  }
  return undefined;
}

const [url = "http://localhost:5173/", out = "shot.png", script, waitMs = "1500"] = process.argv.slice(2);
const browser = await chromium.launch({
  executablePath: findChrome(),
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") logs.push(`[${m.type()}] ${m.text()}`);
});
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ""}`));
await page.goto(url, { waitUntil: "load" });
try {
  await page.waitForFunction(() => document.getElementById("loading")?.classList.contains("hidden") || !!window.__appError, null, {
    timeout: 60000,
  });
} catch {
  logs.push("[timeout] app did not finish loading");
}
if (script) {
  const body = readFileSync(script, "utf8");
  try {
    const r = await page.evaluate(`(async () => { ${body} })()`);
    if (r !== undefined) console.log("result:", JSON.stringify(r, null, 1));
  } catch (e) {
    logs.push(`[script] ${e.message}`);
  }
}
await page.waitForTimeout(Number(waitMs));
await page.screenshot({ path: out });
console.log(logs.join("\n") || "no console errors");
await browser.close();
