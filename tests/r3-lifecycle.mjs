import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";
const BASE = "http://localhost:3020";
const CHAT_ID = process.argv[2];

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]));
const page = await browser.newPage();
const lateErrors = [], pageErrors = [];
page.on("console", m => { if (m.type()==="error" && /late registration|duplicate|already registered|late/i.test(m.text())) lateErrors.push(m.text().slice(0,200)); });
page.on("pageerror", e => pageErrors.push(String(e).slice(0,200)));
const wait = ms => new Promise(r => setTimeout(r, ms));

// 1. Fresh load (plugin active on startup).
await page.goto(BASE + "/chat/" + CHAT_ID, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
await wait(2000);
const active1 = await page.evaluate(() => Boolean(window.__strudelProbe));
console.log("R3: probe active after initial load =", active1);

// 2. Disable -> enable via the real route.
await fetch(BASE + "/api/plugins/strudel", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
await wait(2500);
await fetch(BASE + "/api/plugins/strudel", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
await wait(2500);
// 3. Reload — clean re-activation.
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
await wait(2000);
const active2 = await page.evaluate(() => Boolean(window.__strudelProbe));
console.log("R3: probe active after disable->enable->reload =", active2);
console.log("R3 late-registration errors:", JSON.stringify(lateErrors));
console.log("R3 page errors:", JSON.stringify(pageErrors));
await browser.close();
process.exit(active1 && active2 && lateErrors.length === 0 ? 0 : 1);
