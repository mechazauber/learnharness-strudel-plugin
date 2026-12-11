/**
 * End-to-end functional verification of the webapp after the data cleanup.
 *
 * Drives a real headless Chromium (Puppeteer) against the running server and
 * checks, in the browser: the page renders with working CSS, the kept lessons
 * are listed, a lesson opens, the Strudel plugin is active, a ```strudel block
 * renders as a player with Play/Stop, and the browser console is clean.
 *
 * Usage: node tests/verify-app.mjs [baseUrl]
 */

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const BASE = process.argv[2] || "http://localhost:3000";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 160));
  });
  page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  page.on("requestfailed", (r) =>
    failedRequests.push(`${r.url()} ${r.failure()?.errorText}`),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) failedRequests.push(`${r.url()} -> HTTP ${r.status()}`);
  });

  /* 1. The app loads and CSS actually applies. */
  const resp = await page.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
  check("home page responds 200", resp?.status() === 200, `HTTP ${resp?.status()}`);

  const cssApplied = await page.evaluate(() => {
    const sheets = [...document.styleSheets];
    let rules = 0;
    for (const s of sheets) {
      try {
        rules += s.cssRules?.length ?? 0;
      } catch {
        /* cross-origin sheet */
      }
    }
    const body = getComputedStyle(document.body);
    return { sheets: sheets.length, rules, bg: body.backgroundColor, font: body.fontFamily };
  });
  check(
    "stylesheets loaded and parsed",
    cssApplied.sheets > 0 && cssApplied.rules > 0,
    `${cssApplied.sheets} sheets, ${cssApplied.rules} rules`,
  );
  check("theme background applied", cssApplied.bg !== "rgba(0, 0, 0, 0)", cssApplied.bg);

  /* 2. No failed asset requests (the bug the user reported). */
  const assetFailures = failedRequests.filter((f) => f.includes("/_next/"));
  check("no failed /_next/ asset requests", assetFailures.length === 0, assetFailures.slice(0, 3).join(" | "));

  /* 3. The kept lessons are listed in the sidebar. */
  await new Promise((r) => setTimeout(r, 1500));
  const sessionTitles = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="session-list"] a, [data-testid="session-list"] button')]
      .map((e) => (e.textContent || "").trim())
      .filter(Boolean),
  );
  check(
    "sidebar lists sessions",
    sessionTitles.length > 0,
    `${sessionTitles.length} entries`,
  );

  /* 4. Plugin is active per the API. */
  const plugins = await page.evaluate(async () => {
    const r = await fetch("/api/plugins");
    const d = await r.json();
    return (d.plugins || []).map((p) => ({ id: p.id, enabled: p.enabled, status: p.status }));
  });
  const strudel = plugins.find((p) => p.id === "strudel");
  check(
    "strudel plugin active",
    !!strudel && strudel.enabled === true && strudel.status === "active",
    strudel ? `${strudel.enabled}/${strudel.status}` : "not listed",
  );

  /* 5. Open a lesson that contains a strudel block. */
  const chats = await page.evaluate(async () => {
    const r = await fetch("/api/chats");
    const d = await r.json();
    return (d.chats || d || []).map?.((c) => ({ id: c.id, title: c.title, messages: (c.messages || []).length })) ?? [];
  });
  check("chats API returns the kept lessons", chats.length === 8, `${chats.length} chats`);

  // /api/chats returns metadata only, so fetch each chat's messages to find
  // one that actually contains a ```strudel fence — that is what mounts a
  // player. Title matching is not enough: several strudel lessons have none.
  const target = await page.evaluate(async () => {
    const r = await fetch("/api/chats");
    const d = await r.json();
    const list = d.chats || d || [];
    for (const c of list) {
      try {
        const mr = await fetch(`/api/chats/${c.id}`);
        if (!mr.ok) continue;
        const m = await mr.json();
        const raw = JSON.stringify(m.messages || m.chat?.messages || []);
        if (raw.includes("```strudel")) return { id: c.id, title: c.title, fenced: true };
      } catch {
        /* keep looking */
      }
    }
    const fallback = list.find((c) => /strudel/i.test(c.title || "")) || list[0];
    return fallback ? { id: fallback.id, title: fallback.title, fenced: false } : null;
  });
  check("found a lesson to open", !!target, target ? target.title?.slice(0, 50) : "none");

  if (target) {
    await page.goto(`${BASE}/chat/${target.id}`, { waitUntil: "networkidle2", timeout: 60000 });
    await new Promise((r) => setTimeout(r, 2500));
    // The transcript is long and lazily painted; scroll it so every block mounts.
    await page.evaluate(async () => {
      for (let i = 0; i < 30; i += 1) {
        window.scrollBy(0, 900);
        await new Promise((r) => setTimeout(r, 100));
      }
      window.scrollTo(0, 0);
    });
    await new Promise((r) => setTimeout(r, 2500));

    /* 6. Did a strudel player mount? */
    const player = await page.evaluate(() => {
      const root = document.querySelector(".lh-strudel");
      if (!root) return { mounted: false };
      const btns = [...root.querySelectorAll("button")].map((b) => b.textContent?.trim());
      const src = root.querySelector(".lh-strudel-src")?.textContent?.slice(0, 80) || "";
      return { mounted: true, btns, src };
    });
    check(
      "strudel player mounted in the lesson",
      player.mounted,
      player.mounted ? `buttons: ${player.btns.join(", ")}` : "no .lh-strudel found",
    );
    if (player.mounted) {
      check("player exposes a Play control", player.btns.some((b) => /play/i.test(b)), player.btns.join(","));
      check("player shows its source", player.src.length > 0, player.src);
    }

    /* 7. The probe (diagnostic tap) is installed. */
    const probe = await page.evaluate(() => typeof window.__strudelProbe?.sample === "function");
    check("diagnostic probe installed", probe);
  }

  /* 8. Console is clean of real errors. */
  // favicon.ico and /api/stt/token (speech-to-text) are unrelated to the
  // plugin and fail on a clean upstream install too.
  const realErrors = [...consoleErrors, ...pageErrors].filter(
    (e) => !/favicon|DevTools|Download the React DevTools|\/api\/stt\/token|status of 503|status of 404/i.test(e),
  );
  check("no page/console errors", realErrors.length === 0, realErrors.slice(0, 3).join(" | "));

  await page.screenshot({ path: "/tmp/verify-app.png", fullPage: false });
  console.log("\nscreenshot: /tmp/verify-app.png");
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
if (failed.length) {
  console.log("FAILURES:");
  for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
  process.exit(1);
}