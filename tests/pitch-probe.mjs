// Measure what the BUILT strudel bundle (dist/strudel-web.mjs) actually plays:
// peak level + dominant fundamental frequency for a set of one-line sources.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const bundle = await readFile(`${ROOT}/dist/strudel-web.mjs`, "utf8");

const cases = process.argv[2] ? JSON.parse(process.argv[2]) : [
	's("sub c2").hold(1).play()',
	's("bass c2").hold(1).play()',
	's("saw c3").hold(1).play()',
	's("saw e4").hold(1).play()',
	's("sine c4").hold(1).play()',
	's("triangle c4").hold(1).play()',
	's("square c4").hold(1).play()',
	's("sawtooth c3").hold(1).play()',
	's("sawtooth e4").hold(1).play()',
	'note("c4").hold(1).play()',
	'note("c4 e4 g4" * 2).play()',
];

function dominantFreq(samples, sampleRate) {
	// FFT (radix-2) over the whole buffer, then peak in 40..4000 Hz
	const n = samples.length;
	let size = 1;
	while (size < n) size *= 2;
	const re = new Float64Array(size);
	const im = new Float64Array(size);
	for (let i = 0; i < n; i++) re[i] = samples[i];
	// bit-reversal permutation (required by the iterative DIT pass below)
	for (let i = 1, j = 0; i < size; i++) {
		let bit = size >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			const tr = re[i];
			re[i] = re[j];
			re[j] = tr;
			const ti = im[i];
			im[i] = im[j];
			im[j] = ti;
		}
	}
	for (let len = 2; len <= size; len *= 2) {
		const ang = (-2 * Math.PI) / len;
		const wr = Math.cos(ang);
		const wi = Math.sin(ang);
		for (let i = 0; i < size; i += len) {
			let cwr = 1;
			let cwi = 0;
			for (let j = 0; j < len / 2; j++) {
				const a = i + j;
				const b = i + j + len / 2;
				const tr = cwr * re[b] - cwi * im[b];
				const ti = cwr * im[b] + cwi * re[b];
				re[b] = re[a] - tr;
				im[b] = im[a] - ti;
				re[a] += tr;
				im[a] += ti;
				const nwr = cwr * wr - cwi * wi;
				cwi = cwr * wi + cwi * wr;
				cwr = nwr;
			}
		}
	}
	let bestBin = 0;
	let bestMag = -1;
	const minBin = Math.max(1, Math.floor(40 / (sampleRate / size)));
	const maxBin = Math.min(size / 2, Math.ceil(4000 / (sampleRate / size)));
	for (let k = minBin; k <= maxBin; k++) {
		const mag = Math.hypot(re[k], im[k]);
		if (mag > bestMag) {
			bestMag = mag;
			bestBin = k;
		}
	}
	if (bestMag < 1e-9) return null;
	// parabolic interpolation
	const y0 = Math.hypot(re[bestBin - 1], im[bestBin - 1]);
	const y1 = bestMag;
	const y2 = Math.hypot(re[bestBin + 1], im[bestBin + 1]);
	const p = (y0 - y2) / (2 * (y0 - 2 * y1 + y2));
	return (bestBin + (Number.isFinite(p) ? p : 0)) * (sampleRate / size);
}

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));

const rows = [];
for (const source of cases) {
	const page = await browser.newPage();
	const errs = [];
	page.on("pageerror", (e) => errs.push(String(e).slice(0, 160)));
	page.on("console", (m) => {
		if (m.type() === "error") errs.push(m.text().slice(0, 160));
	});
	try {
		await page.setContent("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>", { timeout: 30000 });
		const out = await page.evaluate(async (bundleSrc, src) => {
			const proto = AudioNode.prototype;
			const original = proto.connect;
			const tap = { data: null, analyser: null };
			proto.connect = function (target, output, input) {
				try {
					const ctx = this.context;
					if (ctx && target === ctx.destination && this !== ctx.destination && !tap.analyser) {
						const analyser = ctx.createAnalyser();
						analyser.fftSize = 8192;
						tap.analyser = analyser;
						tap.data = new Uint8Array(analyser.frequencyBinCount);
						original.call(this, analyser);
					}
				} catch {}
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
				await strudel.evaluate(src, true);
			} catch (e) {
				return { error: e instanceof Error ? e.message : String(e) };
			}
			await new Promise((r) => setTimeout(r, 250));
			if (evalError) return { error: evalError };
			// record ~1.2 s of the master bus
			const chunks = [];
			for (let i = 0; i < 30; i++) {
				await new Promise((r) => setTimeout(r, 40));
				if (tap.analyser && tap.data) {
					tap.analyser.getByteTimeDomainData(tap.data);
					chunks.push(Array.from(tap.data));
				}
			}
			const ctxAny = tap.analyser ? tap.analyser.context : null;
			let sampleRate = 48000;
			if (ctxAny) sampleRate = ctxAny.sampleRate;
			const flat = chunks.flat().map((v) => (v - 128) / 128);
			let peak = 0;
			for (const v of flat) if (Math.abs(v) > peak) peak = Math.abs(v);
			return { sampleRate, peak, buf: flat };
		}, bundle, source);
		const freq = out.buf && out.peak > 0.004 ? dominantFreq(out.buf, out.sampleRate) : null;
		rows.push({ source, peak: out.peak?.toFixed(3), freq: freq ? freq.toFixed(1) + " Hz" : null, error: out.error ?? null, errs: errs.slice(0, 2) });
	} catch (e) {
		rows.push({ source, error: "page error: " + String(e).slice(0, 120) });
	} finally {
		await page.close().catch(() => undefined);
	}
}
await browser.close();

for (const r of rows) {
	console.log(JSON.stringify(r));
}
