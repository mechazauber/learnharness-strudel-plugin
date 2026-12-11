// G2 / R4 headless-Chromium proof: drives the REAL built bundle's registered
// strudel renderer, plays a pattern, and reads the diagnostic AnalyserNode
// probe. Verifies synthesis (graph output is non-silent), not DAC playback.
import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const mainJs = fs.readFileSync(`${ROOT}/dist/main.js`, "utf8");

const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="out"></div></body></html>`;

const result = await (async () => {
  const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]));
  const page = await browser.newPage();
  const consoleErrs = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrs.push(m.text()); });
  page.on("pageerror", (e) => consoleErrs.push(String(e)));
  await page.setContent(html);

  await page.evaluate((src) => {
    const captured = { codeBlocks: [], interceptors: [], cleanup: null };
    const ctx = {
      registerSubmissionInterceptor(def) { captured.interceptors.push(def); return () => {}; },
      registerCodeBlock(renderer) { captured.codeBlocks.push(renderer); return () => {}; },
      cleanup(fn) { captured.cleanup = fn; },
    };
    window.__captured = captured;
    window.__activatePromise = (async () => {
      const blob = new Blob([src], { type: "text/javascript" });
      const url = URL.createObjectURL(blob);
      const mod = await import(url);
      await mod.activate(ctx);
      window.__activateDone = true;
      window.__activateError = null;
    })().catch((e) => { window.__activateDone = true; window.__activateError = String(e); });
  }, mainJs);

  await page.waitForFunction(() => Boolean(window.__activateDone), { timeout: 60000 });
  const activateError = await page.evaluate(() => window.__activateError);
  if (activateError) { await page.close(); return { fatal: "activate failed: " + activateError, consoleErrs }; }

  const registered = await page.evaluate(() => {
    const cap = window.__captured;
    return {
      codeBlocks: cap.codeBlocks.map((r) => r.language),
      interceptors: cap.interceptors.map((i) => i.id),
      probeInstalled: Boolean(window.__strudelProbe),
    };
  });

  const mount = await page.evaluate(() => {
    const cap = window.__captured;
    const renderer = cap.codeBlocks.find((r) => r.language === "strudel");
    if (!renderer) return { error: "no strudel code block registered" };
    const container = document.getElementById("out");
    const abort = new AbortController();
    try {
      renderer.mount(container, { language: "strudel", source: 'note("c4 [c4 e4 g4 c5]").play()', meta: "", incomplete: false, signal: abort.signal });
    } catch (e) { return { error: "mount threw: " + e }; }
    window.__abort = abort;
    return { ok: true };
  });
  if (mount.error) { await page.close(); return { ...mount, consoleErrs }; }
  await new Promise((r) => setTimeout(r, 1200));

  const btn = await page.$("button.lh-strudel-btn");
  if (!btn) { await page.close(); return { error: "play button not found", registered, consoleErrs }; }
  await btn.click();

  let peak = 0;
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 300));
    const v = await page.evaluate(() => (window.__strudelProbe ? window.__strudelProbe.sample() : 0));
    if (v > peak) peak = v;
    if (peak > 10) break;
  }

  const status = await page.evaluate(() => {
    const s = document.querySelector(".lh-strudel-status");
    return s ? s.textContent : "";
  });

  const stopClicked = await page.$$eval("button.lh-strudel-btn", (bs) => {
    const b = bs.find((x) => x.textContent === "Stop");
    if (b) { b.click(); return true; }
    return false;
  });

  // R4 error-fallback check: a second block with invalid Strudel must render
  // the readable source + error fallback, not a crash. Mount it in its own
  // container and click ITS play button (fallback only renders on Play).
  const fallback = await page.evaluate(() => {
    const cap = window.__captured;
    const renderer = cap.codeBlocks.find((r) => r.language === "strudel");
    const container = document.createElement("div");
    container.id = "out-err";
    document.body.appendChild(container);
    const abort = new AbortController();
    try {
      renderer.mount(container, { language: "strudel", source: "undefinedFunc([a b])", meta: "", incomplete: false, signal: abort.signal });
    } catch (e) { return { mountThrew: String(e) }; }
    return { mounted: true };
  });
  await new Promise((r) => setTimeout(r, 900));
  const clickedErrPlay = await page.evaluate(() => {
    const btn = document.querySelector("#out-err button.lh-strudel-btn");
    if (btn) { btn.click(); return true; }
    return false;
  });
  await new Promise((r) => setTimeout(r, 2500)); // allow eval to fail and fallback to render
  const fallbackText = await page.evaluate(() => {
    const el = document.querySelector("#out-err .lh-strudel-fallback");
    const pre = el ? el.querySelector("pre") : null;
    const msg = el ? el.querySelector(".lh-strudel-error") : null;
    return { present: Boolean(el), sourcePreserved: pre ? pre.textContent.includes("undefinedFunc") : false, errorShown: msg ? msg.textContent.length > 0 : false };
  });

  // Bank voice check: a block using an offline bank voice (s("kick")) must
  // play through the shared engine (the bank is registered in activate()).
  const bankMount = await page.evaluate(() => {
    const cap = window.__captured;
    const renderer = cap.codeBlocks.find((r) => r.language === "strudel");
    const container = document.createElement("div");
    container.id = "out-bank";
    document.body.appendChild(container);
    const abort = new AbortController();
    try {
      renderer.mount(container, { language: "strudel", source: 's("kick").play()', meta: "", incomplete: false, signal: abort.signal });
    } catch (e) { return { mountThrew: String(e) }; }
    return { mounted: true };
  });
  await new Promise((r) => setTimeout(r, 900));
  const clickedBankPlay = await page.evaluate(() => {
    const btn = document.querySelector("#out-bank button.lh-strudel-btn");
    if (btn) { btn.click(); return true; }
    return false;
  });
  let bankPeak = 0;
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 300));
    const v = await page.evaluate(() => (window.__strudelProbe ? window.__strudelProbe.sample() : 0));
    if (v > bankPeak) bankPeak = v;
    if (bankPeak > 10) break;
  }

  await page.close();
  return { registered, peak, status, stopClicked, clickedErrPlay, fallback, fallbackText, bankMount, clickedBankPlay, bankPeak, consoleErrs };
})().catch((e) => ({ fatal: String(e) }));

console.log("G2/R4 PROOF:");
console.log(JSON.stringify(result, null, 2));
if (result.fatal) { console.log("RESULT: FAIL (fatal)"); process.exit(2); }
const audioOk = (result.peak ?? 0) > 10;
const bankOk = (result.bankPeak ?? 0) > 10 && !result.bankMount?.mountThrew;
const fallbackOk = !!(result.fallbackText && result.fallbackText.present && result.fallbackText.sourcePreserved && result.fallbackText.errorShown);
const ok = audioOk && bankOk && fallbackOk;
console.log("\nG2 audio:", audioOk ? "PASS" : "FAIL", "| bank voice:", bankOk ? "PASS" : "FAIL", "| R4 fallback:", fallbackOk ? "PASS" : "FAIL");
console.log("RESULT:", ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
