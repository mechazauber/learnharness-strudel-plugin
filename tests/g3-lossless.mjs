import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";
const BASE = "http://localhost:3020";
const CHAT_ID = process.argv[2];
const AUTHOR = 'play("bass [c2 g2 e d]" * 2)\n\n\t  note("c4 e4 g4")\n   \n';

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]));
const page = await browser.newPage();
await page.goto(BASE + "/chat/" + CHAT_ID, { waitUntil: "networkidle2", timeout: 120000 });
await new Promise(r => setTimeout(r, 6000));

const box = await page.$eval('[data-testid="composer"] [contenteditable="true"]', el => {
  const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 };
});
await page.mouse.click(box.x, box.y);
await new Promise(r => setTimeout(r, 300));
const el = '[data-testid="composer"] [contenteditable="true"]';
async function type(t) { await page.keyboard.type(t, { delay: 15 }); }
async function newline() { await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift"); await new Promise(r=>setTimeout(r,150)); }
async function tab() { await page.keyboard.press("Tab"); await new Promise(r=>setTimeout(r,150)); }
const read = () => page.$eval(el, x => x.innerText);

await type('play("bass [c2 g2 e d]" * 2)');
await newline(); await newline();
await tab(); await type('  note("c4 e4 g4")');
await newline(); await type('   ');
await newline();
const typed = await read();
console.log("G3_TYPED: len=" + typed.length + " json=" + JSON.stringify(typed));
if (typed.length < 20) { console.log("G3 FAIL: text not inserted"); await browser.close(); process.exit(1); }

// Capture the interceptor's observed text (the exact string the host receives).
await page.keyboard.press("Enter");
await new Promise(r => setTimeout(r, 4000));
const captured = await page.evaluate(() => window.__strudelCaptured ?? null);
console.log("G3_CAPTURED: json=" + JSON.stringify(captured));
console.log("G3_SUBMITTED: enter pressed");
await browser.close();
