/**
 * Rubric-specified G1 / G2 / R4 host-session harness.
 *
 * G1: a fresh session in the web dev server host (npm run dev) with the
 *      plugin loaded/enabled, no host console or page errors — the plugin's
 *      activate (frontend + backend) runs in the host.
 * G2: the session page loads, a strudel block plays, and an AnalyserNode
 *      records a time-domain sample whose max deviation from 128 exceeds
 *      the threshold (> 10) after ~500 ms; the sample stats are recorded.
 * R4: a ```strudel fence in agent content renders a player; a malformed
 *      strudel block renders a readable source + error fallback (never a crash).
 *
 * Usage: node host-session.mjs <chatId>
 * The chat must contain assistant message(s) with strudel fences. Each
 * rendered player is played; per-block source / peak / fallback / status and
 * the host console + page errors are recorded.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const BASE = process.env.LH_BASE || "http://localhost:3020";
const CHAT_ID = process.argv[2];
if (!CHAT_ID) { console.error("usage: node host-session.mjs <chatId>"); process.exit(2); }

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]));
const page = await browser.newPage();

const consoleErrors = [];
const pageErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 300)));

// G1: load the REAL session in the dev server host.
await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "networkidle2", timeout: 120000 });
// Give the host time to activate plugins and render the transcript.
await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
await new Promise((r) => setTimeout(r, 3000));

const before = await page.evaluate(() => ({
  probeInstalled: Boolean(window.__strudelProbe),
  blocks: document.querySelectorAll(".lh-strudel").length,
}));
console.log("G1_HOST: probeInstalled=" + before.probeInstalled +
  " strudelBlocksRendered=" + before.blocks +
  " consoleErrors=" + JSON.stringify(consoleErrors) +
  " pageErrors=" + JSON.stringify(pageErrors));
if (!before.probeInstalled || before.blocks < 1) {
  console.log("G1 FAIL: probe missing or no blocks rendered in host session");
  await browser.close();
  process.exit(1);
}

// G2 + R4: play every rendered player; record per-block source / peak /
// fallback / status. A valid block yields peak > 10 (G2); a malformed block
// yields a readable source + error fallback (R4).
const blocks = await page.evaluate(async () => {
  const out = [];
  const players = [...document.querySelectorAll(".lh-strudel")];
  for (const block of players) {
    const play = block.querySelector("button.lh-strudel-btn");
    const source = ((block.querySelector(".lh-strudel-fallback pre") || {}).textContent || "").slice(0, 160);
    if (play) play.click();
    // Let Strudel start, then sample the AnalyserNode over ~500 ms + settle.
    const samples = [];
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 250));
      samples.push(window.__strudelProbe.sample());
    }
    const status = ((block.querySelector(".lh-strudel-status") || {}).textContent || "").slice(0, 60);
    const fallback = Boolean(block.querySelector(".lh-strudel-fallback"));
    const stop = block.querySelectorAll("button.lh-strudel-btn")[1];
    if (stop) stop.click();
    out.push({
      source: (source || "").slice(0, 160),
      peak: Math.max(...samples),
      samples,
      status,
      fallback,
      readableSource: source.length > 0,
    });
  }
  return out;
});

console.log("BLOCKS: " + JSON.stringify(blocks));
const peaks = blocks.map((b) => b.peak);
const g2 = {
  peak: Math.max(...peaks),
  threshold: 10,
  passed: Math.max(...peaks) > 10,
  perBlock: peaks,
};
console.log("G2_HOST: " + JSON.stringify(g2));
console.log("R4_HOST: validPlays=" +
  blocks.filter((b) => b.peak > 10).length +
  " fallbacksRendered=" +
  blocks.filter((b) => b.fallback).length +
  " allSourcesReadable=" +
  blocks.every((b) => b.readableSource || b.peak > 0));
console.log("G1_CONSOLE_ERRORS: " + consoleErrors.length + " " + JSON.stringify(consoleErrors));
console.log("G1_PAGE_ERRORS: " + pageErrors.length + " " + JSON.stringify(pageErrors));

const ok = g2.passed && consoleErrors.length === 0 && pageErrors.length === 0;
await browser.close();
process.exit(ok ? 0 : 1);
