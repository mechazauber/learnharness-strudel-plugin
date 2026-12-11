// Standalone proof of the BACKEND strudel_play path: launch headless
// Chromium via Puppeteer, install the master-bus AnalyserNode tap, load the
// official @strudel/web bundle inline (no network), evaluate a pattern with
// autoplay, and sample the tap for a non-silent peak. Mirrors backend.ts
// playInBrowser() exactly so a green run here = the tool works.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
// Evaluate the EXACT artifact the backend reads (dist/strudel-web.mjs), so a
// green run here proves the real strudel_play path.
const bundle = await readFile(`${ROOT}/dist/strudel-web.mjs`, "utf8");

const cases = [
	'note("c4 e4 g4" * 2).play()',
	's("saw [c4 e4 g4 c5]").play()',
	's("sine [c4 e4 g4 c5]").play()',
];

const results = [];
for (const source of cases) {
	const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));
	const page = await browser.newPage();
	const errs = [];
	page.on("pageerror", (e) => errs.push(String(e).slice(0, 150)));
	const consoleErrs = [];
	page.on("console", (m) => { if (m.type() === "error") consoleErrs.push(m.text().slice(0, 150)); });
	await page.setContent("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>", { timeout: 30000 });
	const out = await page.evaluate(async (bundleSrc, source) => {
		const proto = AudioNode.prototype;
		const original = proto.connect;
		const tap = { data: new Uint8Array(0), analyser: null };
		proto.connect = function (target, output, input) {
			try {
				const destCtx = this.context;
				if (destCtx && target === destCtx.destination && this !== destCtx.destination && !tap.analyser) {
					const analyser = destCtx.createAnalyser();
					analyser.fftSize = 2048;
					tap.analyser = analyser;
					tap.data = new Uint8Array(analyser.frequencyBinCount);
					original.call(this, analyser);
				}
			} catch { /* never break audio */ }
			return original.call(this, target, output, input);
		};
		const blob = new Blob([bundleSrc], { type: "text/javascript" });
		const url = URL.createObjectURL(blob);
		const strudel = await import(url);
		let evalError = null;
		const onLog = (e) => {
			const d = e.detail;
			if (d?.type === "error" && d.message) evalError = d.message;
		};
		document.addEventListener("strudel.log", onLog);
		try {
			await strudel.initStrudel();
			await strudel.initAudio();
			await strudel.evaluate(source, true);
			await new Promise((r) => setTimeout(r, 200));
		} catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
		if (evalError) return { error: evalError };
		let peak = 0;
		for (let i = 0; i < 30; i++) {
			await new Promise((r) => setTimeout(r, 50));
			if (tap.analyser && tap.data.length) {
				tap.analyser.getByteTimeDomainData(tap.data);
				for (let j = 0; j < tap.data.length; j++) {
					const v = tap.data[j];
					const d = v === undefined ? 0 : Math.abs(v - 128);
					if (d > peak) peak = d;
				}
			}
			if (peak > 40) break;
		}
		return { peak, state: strudel.initAudio ? "ok" : "?" };
	}, bundle, source);
	results.push({ source, ...out, pageErrors: errs, consoleErrs });
	await browser.close();
}

console.log(JSON.stringify(results, null, 2));
const allNonSilent = results.every((r) => (r.peak ?? 0) > 10 && !r.error);
console.log("\n=== BACKEND PLAY PATH:", allNonSilent ? "PASS (all non-silent)" : "FAIL", "===");
process.exit(allNonSilent ? 0 : 1);
