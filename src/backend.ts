import { readFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";
import type { PluginBackendContext } from "learnharness-plugin-api";

/**
 * Strudel plugin (backend).
 *
 *  - INSTRUCTIONS: teaches the agent to embed live ```strudel blocks (rendered
 *    as in-app players by the frontend) AND to play them for the learner via
 *    the `strudel_play` tool, which executes the code in a REAL browser
 *    (Puppeteer + headless Chromium) with a diagnostic AnalyserNode tap that
 *    proves the graph produced a non-silent signal.
 *  - strudel_play: launches a fresh browser context per call (deterministic,
 *    no shared-state races), inlines the official @strudel/web bundle, wraps
 *    AudioNode.connect so any node routed to the destination is additionally
 *    tapped through an AnalyserNode, then evaluates the source with autoplay
 *    and reports the peak time-domain deviation (silence ~ 0).
 */

const INSTRUCTIONS = [
  "STRUDEL MUSIC TOOL: embed live Strudel music blocks the learner can hear, and PLAY them for the learner.",
  "RULE 1: a Strudel block is exactly ONE line of code in a fenced block whose language is exactly \"strudel\". RULE 2: the line must END with .play() (no argument). RULE 3: build the line by COPYING a template below and changing ONLY the note names inside the quotes.",
  "CANONICAL TEMPLATE (use this one unless the learner names a different pitch):",
  "  note(\"c4 e4 g4\" * 2).play()",
  "For a C major triad (C-E-G) use EXACTLY: note(\"c4 e4 g4\" * 2).play()",
  "For a 4-note melody use EXACTLY:        note(\"c4 e4 g4 c5\" * 2).play()",
  "For a sawtooth stab use EXACTLY:        s(\"saw [c4 e4 g4 c5]\").play()",
  "For a sine (soft) sound use EXACTLY:    s(\"sine [c4 e4 g4 c5]\").play()",
  "The ONLY functions that exist are: note, s, saw, sine, square, sub. DO NOT invent other functions or arguments — do NOT use play(), bass, drums, hats, kick, snare, pads, sawtooth, or .play(\"triangle\"). Calling .play() with an argument, or using a voice that is not one of note/s/saw/sine/square/sub, produces SILENCE. If you are unsure, use the canonical template.",
  "Keep the block to one line so the learner can read and hear it. You may invite the learner to answer by writing their own Strudel, e.g. \"write a 2-bar melody as note(...).play()\".",
  "The block renders with a Play button the learner presses to hear it.",
  "PLAYING FOR THE LEARNER: you also have the strudel_play tool. When you want the learner to HEAR a pattern (especially when introducing a new operator or voice), call strudel_play with the exact one-line source. It executes the code in a real browser and returns whether a non-silent signal was produced (peak) — a non-zero peak means it was audible. Use it to demo, then explain what the learner just heard. Do not claim to play audio yourself; the tool plays it and the in-app Play button lets the learner replay."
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
				label: "Play Strudel",
				description:
					"Play a one-line Strudel pattern in a real browser (Puppeteer + headless Chromium) and report whether it produced a non-silent signal. Use this to DEMO a pattern to the learner; the in-app player lets them replay. Returns {played, peak, error?} — peak > 0 means audible.",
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
							content: [{ type: "text" as const, text: `Strudel did not play: ${result.error}. The code may be invalid — check the voice (note/s/saw/sine/square/sub) and that the line ends in .play() with no argument.` }],
							details: result,
							isError: true,
						};
					}
					const audible = result.peak > 10;
					return {
						content: [{ type: "text" as const, text: `Played in a real browser: ${code}\nPeak deviation ${result.peak} (${audible ? "audible" : "near-silent — the pattern may not have started"}). Duration ${durationMs} ms.` }],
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
