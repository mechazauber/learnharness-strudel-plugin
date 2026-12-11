// Verify the offline synthesized BANK (dist/bank.js) against the BUILT engine
// bundle (dist/strudel-web.mjs) in headless Chromium: every bank voice must be
// non-silent, note-aware voices must land on the expected pitch, and the
// vanilla voices must still work (regression). Mirrors the backend's
// strudel_play page (bank registration included) so a green run = the tool
// path works.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const bundle = await readFile(`${ROOT}/dist/strudel-web.mjs`, "utf8");
const bank = await readFile(`${ROOT}/dist/bank.js`, "utf8");

const cases = [
	// bank: drums (no note, level check)
	{ code: 's("kick").play()', minPeak: 20 },
	{ code: 's("snare").play()', minPeak: 20 },
	{ code: 's("hats").play()', minPeak: 10 },
	{ code: 's("kick snare kick hats").play()', minPeak: 20 },
	{ code: 's("kick").gain(0.5).play()', minPeak: 10 },
	// bank: note-aware (level + pitch check)
	{ code: 's("bass").play()', minPeak: 20, freqOneOf: [65.4] },
	{ code: 's("sub").play()', minPeak: 20, freqOneOf: [65.4] },
	{ code: 'note("c2 e2 g2").s("bass").play()', minPeak: 20, freqOneOf: [65.4, 82.4, 98] },
	{ code: 'note("c1 c2").s("sub").play()', minPeak: 20, freqOneOf: [32.7, 65.4] },
	{ code: 'note("c3").s("bass").play()', minPeak: 20, freqOneOf: [130.8] },
	// vanilla regression
	{ code: 'note("c4 e4 g4").s("saw").play()', minPeak: 20, freqOneOf: [261.6, 329.6, 392] },
	{ code: 'note("c4").s("saw").play()', minPeak: 20, freqOneOf: [261.6] },
	{ code: 'note("c4").s("sbd").play()', minPeak: 10 },
	{ code: 's("white").gain(0.3).play()', minPeak: 10 },
];

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));

const results = [];
for (const c of cases) {
	const page = await browser.newPage();
	const errs = [];
	page.on("pageerror", (e) => errs.push(String(e).slice(0, 150)));
	const consoleErrs = [];
	page.on("console", (m) => { if (m.type() === "error") consoleErrs.push(m.text().slice(0, 150)); });
	await page.setContent("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>", { timeout: 30000 });
	const out = await page.evaluate(async (bundleSrc, bankSrc, source) => {
		const proto = AudioNode.prototype;
		const original = proto.connect;
		const tap = { data: new Uint8Array(0), fdata: new Float32Array(0), analyser: null };
		proto.connect = function (target, output, input) {
			try {
				const destCtx = this.context;
				if (destCtx && target === destCtx.destination && this !== destCtx.destination && !tap.analyser) {
					const analyser = destCtx.createAnalyser();
					analyser.fftSize = 32768;
					tap.analyser = analyser;
					tap.data = new Uint8Array(analyser.fftSize);
					tap.fdata = new Float32Array(analyser.frequencyBinCount);
					original.call(this, analyser);
				}
			} catch { /* never break audio */ }
			return original.call(this, target, output, input);
		};
		const blob = new Blob([bundleSrc], { type: "text/javascript" });
		const url = URL.createObjectURL(blob);
		const strudel = await import(url);
		const bankUrl = URL.createObjectURL(new Blob([bankSrc], { type: "text/javascript" }));
		const bank = await import(bankUrl);
		let evalError = null;
		const onLog = (e) => {
			const d = e.detail;
			if (!d?.message) return;
			const isError = d.type === "error" || (d.type === undefined && /error/i.test(d.message));
			if (isError) evalError = d.message.replace(/^\[[\w-]+\] error:\s*/, "");
		};
		document.addEventListener("strudel.log", onLog);
		try {
			await strudel.initStrudel();
			bank.registerBank(strudel);
			await strudel.initAudio();
			await strudel.evaluate(source, true);
			await new Promise((r) => setTimeout(r, 200));
		} catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
		if (evalError) return { error: evalError };
		let peak = 0;
		const seen = new Map();
		const sr = tap.analyser?.context.sampleRate ?? 44100;
		for (let i = 0; i < 20; i++) {
			await new Promise((r) => setTimeout(r, 150));
			if (tap.analyser && tap.data.length) {
				tap.analyser.getByteTimeDomainData(tap.data);
				for (let j = 0; j < tap.data.length; j++) {
					const v = tap.data[j];
					const d = v === undefined ? 0 : Math.abs(v - 128);
					if (d > peak) peak = d;
				}
			}
			if (tap.analyser && tap.fdata.length) {
				tap.analyser.getFloatFrequencyData(tap.fdata);
				const hzPerBin = sr / 2 / tap.fdata.length;
				for (let j = 1; j < tap.fdata.length; j++) {
					const db = tap.fdata[j] ?? -Infinity;
					const f = j * hzPerBin;
					if (f < 30 || f > 2000) continue;
					const prev = tap.fdata[j - 1] ?? -Infinity;
					const next = tap.fdata[j + 1] ?? -Infinity;
					if (db > -60 && db > prev && db >= next) {
						const key = Math.round(f);
						const existing = seen.get(key);
						if (existing === undefined || db > existing) seen.set(key, db);
					}
				}
			}
			if (evalError) break;
			if (peak > 40 && seen.size >= 1 && i >= 4) break;
		}
		try { strudel.hush(); } catch { }
		if (evalError) return { error: evalError, peak, freqs: [] };
		const freqs = [...seen.keys()].sort((a, b) => a - b).slice(0, 4);
		return { peak, freqs };
	}, bundle, bank, c.code).catch((e) => ({ error: String(e).slice(0, 150) }));

	const freqs = out.freqs ?? [];
	const freqOk = c.freqOneOf
		? freqs.some((f) => c.freqOneOf.some((exp) => Math.abs(f - exp) / exp <= 0.15))
		: true;
	results.push({
		code: c.code,
		ok: !out.error && (out.peak ?? 0) >= c.minPeak && freqOk,
		error: out.error ?? null,
		peak: out.peak ?? 0,
		freqs,
		pageErrors: errs,
		consoleErrs,
	});
	await page.close();
}
await browser.close();

for (const r of results) {
	console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.code}  peak=${r.peak} freqs=[${r.freqs.join(", ")}]${r.error ? "  error=" + r.error : ""}${r.pageErrors.length ? "  pageErr=" + r.pageErrors.join(" | ") : ""}${r.consoleErrs.length ? "  consoleErr=" + r.consoleErrs.join(" | ") : ""}`);
}
const allOk = results.every((r) => r.ok);
console.log("\n=== BANK PROBE:", allOk ? "PASS" : "FAIL", "===");
process.exit(allOk ? 0 : 1);
