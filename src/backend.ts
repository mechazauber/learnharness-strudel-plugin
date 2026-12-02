import { readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";
import type { PluginBackendContext } from "learnharness-plugin-api";

/**
 * Strudel plugin (backend).
 *
 *  - INSTRUCTIONS: teaches the agent to embed live ```strudel blocks
 *    (rendered as in-app players by the frontend) using ONLY the
 *    empirically verified voices/operators of the bundled @strudel/web
 *    build, and to verify each block is non-silent via the `strudel_play`
 *    tool BEFORE presenting it. That tool executes the code in a REAL
 *    browser (Puppeteer + headless Chromium) with a diagnostic AnalyserNode
 *    tap that proves the graph produced a non-silent signal. It runs
 *    headless on the server: the learner hears nothing from it, so it is
 *    verification, not playback.
 *  - strudel_play: launches a fresh browser context per call (deterministic,
 *    no shared-state races), inlines the official @strudel/web bundle, wraps
 *    AudioNode.connect so any node routed to the destination is additionally
 *    tapped through an AnalyserNode, then evaluates the source with autoplay
 *    and reports the peak time-domain deviation (silence ~ 0).
 */

const INSTRUCTIONS = [
  "STRUDEL MUSIC TOOL: embed live Strudel music blocks the learner can play in the app, and verify each one is audible with the strudel_play tool BEFORE presenting it.",
  "RULE 1: a Strudel block is exactly ONE line of code in a fenced block whose language is exactly \"strudel\". RULE 2: the line must END with .play() (no argument). RULE 3: build the line by copying a verified template below and changing only what is inside the quotes (or adding one listed operator). When unsure, use the canonical template.",
  "CANONICAL TEMPLATE (use unless the learner names a different pitch): note(\"c4 e4 g4\" * 2).play()",
  "VERIFIED VOICES (only these exist): note(\"pattern\") — the default melodic voice; and s(\"<voice> <pattern>\") with <voice> one of: saw, sine, square, sub, triangle, kick, snare, hats, bass. Verified examples: s(\"saw [c4 e4 g4 c5]\") (sawtooth stab), s(\"sine [c4 e4 g4 c5]\") (soft), s(\"triangle [c4 e4 g4]\") (soft), s(\"kick 1 0 0 0\") (drum hit: 1 = hit, 0 = rest), s(\"snare 0 1 0 1\") (snare), s(\"hats 1 1 1 1 0 0 1 0\") (hi-hats), s(\"bass c2 d2\" * 4) (bassline), s(\"sub [c2 e2 g2]\") (deep sub). The voice names are words INSIDE the s() string, NOT JavaScript functions: s(\"saw c4\") works, saw(\"c4\") does not.",
  "VERIFIED OPERATORS: * n (repeat), .slow(n) and .fast(n) (speed), .transpose(12) (up one octave, negative goes down), .chord([12, -12]) (harmonize), .gain(0.5) (softer), .rev() (reverse), .cut(2) (shorten), .hold(1/2) (sustain), .jux(rev) (blend with reversed). Keep it to at most two operators per line.",
  "LISTS go INSIDE the string: note(\"c4 [e4 g4] c5\"), s(\"kick [1 0] [0 1]\"). Bare bracket lists in the code (like [a b]) are NOT supported and cause parse errors.",
  "NEVER USE (silent or broken in this build): play(...) as a voice; saw(...), sine(...), square(...), sub(...), tri(...) called as functions; noise(...); s(\"pluck ...\"); s(\"bell ...\"); s(\"noise ...\"); the + overlay; the ~ alternate; .split(); .play() with an argument.",
  "VERIFICATION, NOT PLAYBACK: strudel_play runs a one-line source in a headless browser ON THE SERVER and measures the output peak. The LEARNER CANNOT HEAR it — it only proves the code is non-silent (peak > 10 = audible). Before presenting each block, call strudel_play with that exact one-line source; if it errors or is near-silent, switch to another verified template and re-verify. Only after it verifies, present the block and invite the learner to press its Play button — that is the only way they hear it. Never claim you played it for them.",
  "Keep each block to one line. All blocks on a page share ONE Strudel engine: pressing Play on one block stops any other block that was playing (that block then shows \"superseded by another block\") — mention it the first time it happens.",
  "You may invite the learner to answer by writing their own Strudel, e.g. \"write a 2-bar melody as note(...).play()\" — their block renders as a player too."
].join(" ");

let strudelBundle: string | null = null;
async function getStrudelBundle(): Promise<string> {
	if (strudelBundle) return strudelBundle;
	// The build step bundles @strudel/web into a self-contained BROWSER file
	// (strudel-web.mjs) right next to backend.cjs in dist/. That is the only
	// form the headless page can evaluate: web.mjs itself is a bare re-export
	// of @strudel/core, which the browser cannot resolve.
	const candidates = [
		path.join(ctx!.directory, "strudel-web.mjs"),
		path.join(ctx!.directory, "..", "node_modules", "@strudel", "web", "web.mjs"),
	];
	let error: unknown;
	for (const candidate of candidates) {
		try {
			strudelBundle = await readFile(candidate, "utf8");
			return strudelBundle;
		} catch (e) {
			error = e;
		}
	}
	throw new Error(`could not load @strudel/web bundle: ${error instanceof Error ? error.message : String(error)}`);
}

let ctx: PluginBackendContext | null = null;
let browser: { newPage(): Promise<any>; close(): Promise<void> } | null = null;

async function launchBrowser() {
	if (browser) return browser;
	browser = await puppeteer.launch({
		headless: true,
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"],
	});
	return browser;
}

type PlayResult = {
	played: boolean;
	source: string;
	peak: number;
	durationMs: number;
	error?: string;
};

async function playInBrowser(source: string): Promise<PlayResult> {
	const b = await launchBrowser();
	const page = await b.newPage();
	const consoleErrs: string[] = [];
	page.on("console", (m: { type(): string; text(): string }) => {
		if (m.type() === "error") consoleErrs.push(m.text().slice(0, 200));
	});
	page.on("pageerror", (e: Error) => consoleErrs.push(String(e).slice(0, 200)));
	try {
		const bundle = await getStrudelBundle();
		// Minimal page: no DOM needed; the Strudel module is ESM and works
		// standalone. We install the diagnostic tap BEFORE any node is created,
		// then load the official Strudel bundle (inline, no network) in the
		// SAME evaluate so the imported module is exposed on window for the
		// sampling loop that follows.
		await page.setContent(
			"<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>",
			{ timeout: 30000 },
		);
		const out = await page.evaluate(async (bundleSrc: string, source: string) => {
			// Master-bus tap (diagnostic only; never mutates the audio path).
			const proto = AudioNode.prototype as unknown as {
				connect: (t: AudioNode | AudioParam, o?: number, i?: number) => AudioNode;
			};
			const original = proto.connect;
			const tap: { data: Uint8Array<ArrayBuffer>; analyser: AnalyserNode | null } = { data: new Uint8Array(0), analyser: null };
			proto.connect = function (
				this: AudioNode,
				target: AudioNode | AudioParam,
				output?: number,
				input?: number,
			): AudioNode {
				try {
					const destCtx = this.context as AudioContext | undefined;
					if (destCtx && target === destCtx.destination && this !== destCtx.destination && !tap.analyser) {
						const analyser = destCtx.createAnalyser();
						analyser.fftSize = 2048;
						tap.analyser = analyser;
						tap.data = new Uint8Array(analyser.frequencyBinCount);
						original.call(this, analyser);
					}
				} catch {
					/* diagnostic must never break audio */
				}
				return original.call(this, target, output, input);
			};
			// Load the official Strudel bundle (inline, no network).
			const blob = new Blob([bundleSrc], { type: "text/javascript" });
			const url = URL.createObjectURL(blob);
			const strudel = (await import(url)) as {
				initStrudel: () => Promise<void>;
				initAudio: () => Promise<void>;
				evaluate: (s: string, a?: boolean) => Promise<unknown>;
				hush: () => void;
			};
			let evalError: string | null = null;
			const onLog = (e: Event) => {
				const detail = (e as CustomEvent<{ message?: string; type?: string }>).detail;
				if (detail?.type === "error" && detail.message) evalError = detail.message;
			};
			document.addEventListener("strudel.log", onLog);
			try {
				await strudel.initStrudel();
				await strudel.initAudio();
				await strudel.evaluate(source, true);
				await new Promise((r) => setTimeout(r, 200));
			} catch (e) {
				return { error: e instanceof Error ? e.message : String(e) };
			}
			if (evalError) return { error: evalError };
			// Sample the tap for up to ~1.5 s; a non-silent pattern peaks > 10.
			let peak = 0;
			for (let i = 0; i < 30; i += 1) {
				await new Promise((r) => setTimeout(r, 50));
				if (tap.analyser && tap.data.length) {
					tap.analyser.getByteTimeDomainData(tap.data);
					for (let j = 0; j < tap.data.length; j += 1) {
						const v = tap.data[j];
						const d = v === undefined ? 0 : Math.abs(v - 128);
						if (d > peak) peak = d;
					}
				}
				if (peak > 40) break;
			}
			return { peak };
		}, bundle, source);
		return out as unknown as PlayResult;
	} catch (error) {
		return {
			played: false,
			source,
			peak: 0,
			durationMs: 0,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		await page.close().catch(() => undefined);
	}
}

export async function activate(backendCtx: PluginBackendContext): Promise<() => void> {
	ctx = backendCtx;
	const unregister = backendCtx.registerInstructions({
		agents: ["prober", "teacher", "practice"],
		text: INSTRUCTIONS,
	});
	const unregisterTools = backendCtx.registerTools({
		agents: ["prober", "teacher", "practice"],
		create: () => [
			{
				name: "strudel_play",
				label: "Verify Strudel",
				description:
					"Verify a one-line Strudel pattern is audible. Executes the code in a headless browser on the server (Puppeteer + headless Chromium) and measures the output peak — the learner CANNOT hear this; it is verification only. Call it with the exact one-line source of every strudel block before presenting the block. Returns {played, peak, error?} — peak > 10 means audible; an error or near-zero peak means the code is wrong, so fix it and re-verify.",
				parameters: {
					type: "object",
					properties: {
						code: { type: "string", description: "Exactly one line of Strudel code, ending in .play() with no argument." },
					},
					required: ["code"],
					additionalProperties: false,
				},
				async execute(_toolCallId: string, input: unknown, signal?: AbortSignal) {
					if (signal?.aborted) throw new Error("aborted");
					const raw = (input as { code?: unknown } | null)?.code;
					const code = typeof raw === "string" ? raw.trim() : "";
					if (!code) return { content: [{ type: "text" as const, text: "empty code" }], details: {}, isError: true };
					const started = Date.now();
					const result = await playInBrowser(code);
					const durationMs = Date.now() - started;
					if (result.error) {
						return {
							content: [{ type: "text" as const, text: `Strudel did not play: ${result.error}. The code is likely invalid — use note(...) or s(\"<voice> pattern\") with a verified voice (note, saw, sine, square, sub, triangle, kick, snare, hats, bass), lists only inside the string, never +, ~, .split() or a function-like voice, and the line must end in .play() with no argument. Fix it and re-verify.` }],
							details: result,
							isError: true,
						};
					}
					const audible = result.peak > 10;
					return {
						content: [{ type: "text" as const, text: `Verified in a headless browser (the learner does NOT hear this): ${code}\nPeak deviation ${result.peak} (${audible ? "audible — safe to present; invite the learner to press the block's Play button" : "near-silent — do NOT present this line; pick another verified template and re-verify"}). Duration ${durationMs} ms.` }],
						details: { ...result, durationMs },
					};
				},
			},
		],
	});
	backendCtx.cleanup(() => {
		unregister();
		unregisterTools();
	});
	return () => {
		unregister();
		unregisterTools();
	};
}
