// Measure which Strudel voices/operators actually produce a non-silent signal
// in the BUILT bundle (dist/strudel-web.mjs) — ground truth for the backend
// INSTRUCTIONS, so the agent is only told what is real.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const bundle = await readFile(`${ROOT}/dist/strudel-web.mjs`, "utf8");

const cases = process.argv[2] ? JSON.parse(process.argv[2]) : [
	// voices
	'note("c4 e4 g4" * 2).play()',
	'play("c4 e4 g4" * 2).play()',
	'saw [c4 e4 g4 c5] * 2',
	'sine [c4 e4 g4 c5] * 2',
	'square [c4 e4 g4 c5] * 2',
	'triangle [c4 e4 g4 c5] * 2',
	'sub [c2 d2] * 4',
	'pluck [c4 e4 g4 c5] * 2',
	'bass [c2 d2 e2 g2] * 4',
	'drums [0 0 1 0] * 2',
	'kick [1 0 0 0] * 2',
	'snare [0 0 1 0] * 2',
	'hats [1 1 1 1]',
	'noise [c4 d4 e4]',
	'pads [c4 e4 g4] * 4',
	's("saw [c4 e4 g4 c5]")',
	// operators
	'note("c4 e4" * 4) + note("g4" ~ "c5")',
	'note("c4 e4 g4" ~ "b4 a4 g4")',
	'note("c4 e4 g4" * 2).slow(2)',
	'note("c4 e4 g4").fast(2)',
	'note("c4 e4 g4" * 2).split(1/2)',
	'note("c4 e4 g4").chord([12, -12])',
	'note([c4 e4 g4] * 2)',
	'note("c4 e4 g4" * 2).gain(0.5)',
	// classic tidal
	'play("c4 e4 g4" * 2)',
	'play("saw [c4 e4 g4]").play()',
];

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));

const results = [];
for (const source of cases) {
	const page = await browser.newPage();
	const errs = [];
	page.on("pageerror", (e) => errs.push(String(e).slice(0, 120)));
	await page.setContent("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>", { timeout: 30000 });
	const out = await page.evaluate(async (bundleSrc, src) => {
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
			} catch { }
			return original.call(this, target, output, input);
		};
		const url = URL.createObjectURL(new Blob([bundleSrc], { type: "text/javascript" }));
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
			await strudel.evaluate(src, true);
			await new Promise((r) => setTimeout(r, 250));
		} catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
		if (evalError) return { error: evalError, peak: 0 };
		let peak = 0;
		for (let i = 0; i < 24; i++) {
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
		try { strudel.hush(); } catch { }
		return { peak };
	}, bundle, source).catch((e) => ({ error: String(e).slice(0, 120) }));
	results.push({ source, ...out, pageErrors: errs });
	await page.close();
}
await browser.close();
console.log(JSON.stringify(results, null, 1));
const silent = results.filter((r) => (r.peak ?? 0) <= 10);
console.log("\nSILENT/ERROR (" + silent.length + "):");
for (const r of silent) console.log("  " + r.source + "  -> " + (r.error || "peak " + (r.peak ?? 0)));
