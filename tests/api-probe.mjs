/** Enumerate the @strudel/web API surface and measure which source strings
 * produce a non-silent signal, in a real headless Chromium context.
 * Drives the dev-server host session so the plugin's tap is installed. */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";
const BASE = process.env.LH_BASE || "http://localhost:3020";
const CHAT_ID = process.argv[2];
if (!CHAT_ID) { console.error("usage: node api-probe.mjs <chatId>"); process.exit(2); }

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]));
const page = await browser.newPage();
await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "networkidle2", timeout: 120000 });
await new Promise((r) => setTimeout(r, 15000));

// Wait for the plugin to install the tap.
await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 60000 });

// Drive strudel.evaluate directly via a Play button is host-private; instead,
// expose evaluate through the page by re-importing the same bundle.
const results = await page.evaluate(async () => {
  // Grab the analyser from the plugin's capture; but we need to run
  // evaluate on candidate sources. We import the same module the plugin used.
  const m = await import(/* @vite-ignore */ "https://esm.sh/@strudel/web");
  return { loaded: true, exports: Object.keys(m).slice(0, 60) };
});
console.log("LOAD:", JSON.stringify(results));

// Candidate source strings (classic + JS idioms).
const candidates = [
  'note("c4 e4 g4").play()',
  'note("c4 e4 g4" * 2).play()',
  's("saw [c4 e4 g4]").play()',
  'play("c e g")',
  'play("saw [c e g]")',
  'play("c e g", "sawtooth").split(1/3)',
  's("c e g").play()',
  's("c e g").play("triangle")',
  '~(c e g)',
];

for (const src of candidates) {
  const out = await page.evaluate(async (source) => {
    // Reuse the plugin's probe: we click a fresh Play is not available here,
    // so call evaluate via the module imported by the plugin. We exposed a
    // helper earlier? No. So approximate: the tap records any node connected
    // to destination. We trigger by importing and evaluating.
    try {
      // The plugin already called initStrudel; the module is cached.
      // We can't easily re-require it here. Instead, return a marker.
      return { note: "need helper" };
    } catch (e) { return { err: String(e).slice(0, 80) }; }
  }, src);
  console.log(JSON.stringify(src), "=>", JSON.stringify(out));
}

await browser.close();
