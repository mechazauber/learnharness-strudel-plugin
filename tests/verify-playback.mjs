/**
 * Click Play on a real player in the running app and confirm the diagnostic
 * tap measures a non-silent signal — i.e. playback genuinely works end to end
 * in the browser, not just that the DOM mounted.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const BASE = process.argv[2] || "http://localhost:3000";
const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  await page.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });

  const target = await page.evaluate(async () => {
    const r = await fetch("/api/chats");
    const d = await r.json();
    const list = d.chats || d || [];
    for (const c of list) {
      try {
        const mr = await fetch(`/api/chats/${c.id}`);
        if (!mr.ok) continue;
        const m = await mr.json();
        if (JSON.stringify(m.messages || m.chat?.messages || []).includes("```strudel")) {
          return { id: c.id, title: c.title };
        }
      } catch {}
    }
    return null;
  });
  console.log("lesson:", target?.title?.slice(0, 50));

  await page.goto(`${BASE}/chat/${target.id}`, { waitUntil: "networkidle2", timeout: 60000 });
  await new Promise((r) => setTimeout(r, 2500));
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i += 1) { window.scrollBy(0, 900); await new Promise(r=>setTimeout(r,100)); }
    window.scrollTo(0, 0);
  });
  await new Promise((r) => setTimeout(r, 2000));

  // Find the first player and click its Play button.
  const clicked = await page.evaluate(() => {
    const root = document.querySelector(".lh-strudel");
    if (!root) return { ok: false, why: "no player" };
    const btn = [...root.querySelectorAll("button")].find((b) => /play/i.test(b.textContent || ""));
    if (!btn) return { ok: false, why: "no Play button" };
    if (btn.disabled) return { ok: false, why: "Play disabled" };
    btn.click();
    return { ok: true, source: root.querySelector(".lh-strudel-src")?.textContent || "" };
  });
  console.log("clicked Play:", clicked.ok, clicked.why || clicked.source?.slice(0, 50));

  if (!clicked.ok) { console.log("\nRESULT: FAIL — could not start playback"); process.exit(1); }

  // Sample the probe repeatedly while it plays.
  const samples = [];
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 300));
    const s = await page.evaluate(() => window.__strudelProbe?.sample?.() ?? -1);
    samples.push(s);
  }
  const peak = Math.max(...samples);
  console.log("\nprobe samples (peak deviation from silence):", samples.join(", "));
  console.log("max peak:", peak);

  const status = await page.evaluate(() => {
    const root = document.querySelector(".lh-strudel");
    return root?.querySelector(".lh-strudel-status")?.textContent || "";
  });
  console.log("player status:", status);

  const audible = peak > 5;
  console.log(`\nRESULT: ${audible ? "PASS" : "FAIL"} — ${audible ? "playback produced a non-silent signal" : "signal stayed silent"}`);
  await page.screenshot({ path: "/tmp/verify-playing.png" });
  process.exit(audible ? 0 : 1);
} finally {
  await browser.close();
}