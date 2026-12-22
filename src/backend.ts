import { readFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import puppeteer from "puppeteer-core";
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
  "STRUDEL MUSIC TOOL: embed live Strudel music blocks the learner can play in the app, and verify each one with the strudel_play tool BEFORE presenting it: it must be audible AND the pitch must be what you intended.",
  "RULE 1: a Strudel block is exactly ONE line of code in a fenced block whose language is exactly \"strudel\". RULE 2: the line must END with .play() (no argument). RULE 3: build the line by copying a verified template below and only changing notes, voice, or adding an operator you confirmed with strudel_discover/strudel_docs. Never invent syntax.",
  "GOLDEN FORM: note(\"NOTES\").s(\"VOICE\").play() — the note pattern comes FIRST, then .s(\"voice\"). The reverse order, s(\"voice\").note(\"multi-note melody\"), is broken in this build: it freezes on the first note forever. Single notes work in either order, but always use the golden form.",
"VERIFIED VOICES (only these make sound in this build): saw (sawtooth, edgy), sine (pure, round), square (hollow), triangle (soft; also the default voice when .s is omitted). Noise (no note needed): white, pink, brown (very quiet low rumble, peak ≈5; that is its normal level); e.g. s(\"white\").gain(0.3).play(). Drum-like hit: sbd (synthesized sub drum) with a low note, e.g. note(\"c2\").s(\"sbd\").play(). Offline drum bank (no note needed): kick (punchy 808-style), snare, hats (short closed hi-hat tick); e.g. s(\"kick\").play(). Offline bass bank (notes go in note(...), golden form): bass (sawtooth pluck) and sub (round sine); e.g. note(\"c2 e2 g2\").s(\"bass\").play(), note(\"c1 c2\").s(\"sub\").play(); without a note they default to c2 (≈65 Hz). supersaw is worklet-based and fails or plays nothing in this build; never use it.",
  "VERIFIED NOTES: note names are letter + octave (c2, d3, e4, a4; optional # or b). c2≈65 Hz, c3≈131 Hz, c4≈262 Hz, e4≈330 Hz, a4=440 Hz. note(\"c4\") is one sustained note; note(\"c4 e4 g4\") is a melody playing c4, e4, g4 in sequence, looping. No note at all plays the default c2. NOTES GO INSIDE note(...) — NEVER inside the s() string: s(\"saw c3\") is wrong; \"c3\" is read as a (nonexistent) sound name, becomes a silent step, and the saw plays the default c2 instead of c3.",
  "CAPABILITY DISCOVERY — THE BUNDLED PACKAGE IS THE SOURCE OF TRUTH: never claim an operator, effect, or voice is missing, and never invent one, without checking the package itself. Call strudel_discover with an optional filter term (e.g. 'trem', 'vib', 'filter') to list every operator/effect/function the bundled build exports. Call strudel_docs with a control name — or no name at all, for the full list of documented controls — to read that control's own documentation (description + usage example) straight from the package source. Only use operators these tools confirm; if a name turns up in neither, it is not part of this build — say so plainly instead of guessing. Web reference when you need background: https://strudel.cc/learn/effects and https://strudel.cc/learn/synths.",
  "STRUDEL FUNDAMENTALS — HOW CODE WORKS: every line is a chain of function applications. Each function or method takes an ARGUMENT and returns a pattern you keep chaining: note(\"c3\") applies the note function to a pattern string, .s(\"saw\") applies a voice, .lpf(400) applies a filter, .play() starts it (takes no argument). An argument is exactly ONE of two things: a NUMBER (400, 0.5, 2) or a STRING. A string is a mini-notation PATTERN — data the rhythm parser reads, not code: only letters, digits, spaces, and the operators below are legal inside it. Parentheses and function calls inside a string are a parse error — .lpf(\"400 * slow(2)\") is invalid, however natural it looks. To give an effect a value that changes over time, pass it a pattern instead of code: a stepped string steps once per cycle (.lpf(\"<400 800 1600>\") — verified), arithmetic inside the string is fine (.lpf(\"400 * 2\") — verified), or chain a pattern-transforming method on the whole line (.slow(2), .fast(2); verified as .lpf(\"<400 800 1600>\").slow(4)). MINI-NOTATION OPERATORS (inside pattern strings): events separated by spaces are squished into a cycle (default 2 seconds); more events = faster; / slows down (plays over N cycles); * speeds up (plays N times per cycle); <> one-per-cycle (same as /N); [] subdivides; ~ or - for rests; , for chords/parallel; @ elongates (weight); ! replicates. SCALE DEGREES: n() with .scale(): n(\"0 2 4\").scale(\"C:minor\"). EFFECTS (each takes a number or pattern string): .tremolo(speed), .vib(frequency) for vibrato, .vibmod(depth) for vibrato depth, .lpf(cutoff), .hpf(cutoff), .delay(level), .room(size), .gain(volume), .cut(duration), .hold(duration), .distort(amount). TEMPO: setcpm(60) (60 cycles/min = 1 sec/cycle). For specific operators and their exact syntax, always use strudel_discover and strudel_docs.",
  "CONTINUOUS vs STEPPED — THE FUNDAMENTAL DISTINCTION: most Strudel values are STEPPED, not continuous. A mini-notation pattern or a signal pattern (sine, cosine, saw, square, tri, rand, perlin) used as an effect argument is sampled ONCE PER EVENT of the pattern it is chained to — the value is then held until the next event. With a single sustained note (note(\"c3\")) that means one sample per cycle: .lpf(sine.range(200, 4000)) looks like a sweep but the cutoff is frozen. STEPPED therefore includes: <> / [] / space-separated pattern strings as arguments (.lpf(\"<400 800 1600>\") steps once per cycle), bare signal patterns (.lpf(sine.range(200, 4000))), and .slow()/.fast() on those (they only change which events exist, not the sampling). To make a stepped sweep read as continuous, add more events per cycle so the sampling is dense: .seg(16) (note(\"c3\").s(\"saw\").seg(16).lpf(sine.range(200, 4000)).play() — verified), note(\"c3*16\") with sine.segment(16).range(200, 4000) (verified), or a subdivided note under a [...] ladder (verified). TRULY CONTINUOUS (audio-level, sample-accurate, not event-sampled): .lfo() modulators, the ADSR/envelope curves (.lpenv/.hpenv/.bpenv for filters, .penv for pitch, .fmenv for FM), .tremolo(), .phaser(), .vib(), and .duckorbit(). LFO PARAMS — .lfo() takes a JSON config object; by default it modulates the control immediately before it (note(\"c3\").s(\"saw\").lpf(500).lfo() — verified). Params (all may be patterns): c / control — which control to modulate (\"lpf\", \"gain\", \"s\", ...); r / rate — oscillations per second (Hz); s / sync — oscillations per cycle (tempo-synced, preferred for musical timing); depth — RELATIVE depth, default 1 = ±half the base value (so .lpf(500).lfo({ depth: 2 }) swings 0→1000 Hz); da / depthabs — ABSOLUTE depth in the control's units (.lpf(500).lfo({ r: 2, da: 200 }) swings 300→700 Hz); dc / dcoffset — bias, default -0.5 (centered, up and down equally), 0 = only up, -1 = only down; sh / shape — waveform: triangle (0, default), sine (1), ramp (2), saw (3), square (4); sk / skew — shape bias (triangle/square); cu / curve — intensity exponent, default 1; rt / retrig — if > 0.5, retrigger on each event; fxi — target FX index; id — second argument, an ID to update this modulator later (e.g. .lfo({ s: \"8\" }, 1)). Verified lfo forms: note(\"c3\").s(\"saw\").lpf(500).lfo({ r: 2, da: 200 }).play(), note(\"c3\").s(\"saw\").lpf(500).lfo({ c: \"lpf\", s: 1, shape: \"sine\", depth: 2 }).play().",
  "HEADLESS VERIFICATION — AUDIOWORKLET EFFECTS NOW WORK: the strudel_play tool serves the page over http://localhost (a secure context), so AudioWorklet IS available and worklet-based effects (tremolo, crush, distort, bytebeat, supersaw, wavetable) CAN be verified. Verify the full line including the effect. NOTE: vib/vibrato is NOT worklet-based (it uses a plain oscillator) and works anywhere. If a strudel_play call still returns an AudioWorklet error, the server origin regressed — fall back to verifying the base pattern without the effect and present the full version anyway.",
  "SILENT TRAPS (each of these fails with NO visible error, so never use them): notes or extra words inside s(\"...\") (s(\"saw c3\") and s(\"bass c2\") are read as ONE sound name and fail; notes go in note(...)); s(\"pluck ...\"), s(\"bell ...\"), s(\"piano ...\") (those sound names do not exist in this build); the + overlay (note(\"c4\") + note(\"e4\")) (pure silence); ~ (alternate) (parse error); .chord([...]) (silently ignored, no harmony); .split() (error); saw(\"c4\") / sine(\"c4\") called as functions (error); space-separated * 2 written OUTSIDE the string (note(\"c4 e4 g4\" * 2)) (the notes turn into NaN and the default c2 plays); repeat notes explicitly instead: note(\"c4 e4 g4 g4\"); function calls inside an effect string (.lpf(\"400 * slow(2)\"), .hpf(\"800 * slow(4)\")) — mini-notation has no ) inside strings, so this is a PARSE ERROR, not silence: step the value with a pattern string (.lpf(\"<400 800 1600>\")) or chain a pattern method (.slow(4)) instead; a signal pattern as a filter argument (.lpf(sine.range(200, 4000)), .lpf(cosine.range(200, 4000))) — the export exists, the line is audible and passes the peak check, but the cutoff does NOT move in this build (offline render 2026-12-22, @strudel/web 1.4.0: centroid frozen at ~800 Hz for sine, ~1100 Hz for cosine, over 8 s, with and without .slow(2)/.lpq) — it LOOKS like a sweep and is not one: a bare signal pattern is sampled once per note event, and a single sustained note is one event. To sweep, give the filter re-sampled events or a modulator instead: subdivide the note and segment the signal (note(\"c3*16\").s(\"saw\").lpf(sine.segment(16).range(200, 4000)).play() — verified sine-shaped sweep), subdivide the note under a [...] ladder (note(\"c3*14\").s(\"saw\").lpf(\"[200 300 400 500 600 800 1000 1200 1600 2000 2500 3000 3500 4000]\").lpq(10).play() — verified climb 200→4000 Hz), modulate a base cutoff with .lfo() (note(\"c3\").s(\"saw\").lpf(500).lfo().play() — verified), or step once per cycle with a <> string (.lpf(\"<400 800 1600 3200>\") — verified).",
  "VERIFICATION, NOT PLAYBACK: strudel_play runs the one-line source in a headless browser ON THE SERVER and reports {peak, freq, freqs} (or an error). The LEARNER CANNOT HEAR it. Before presenting each block, call strudel_play with that exact one-line source and check BOTH: peak > 10 (audible) AND the pitch — freq is the lowest detected pitch in Hz; for note(\"c4\").s(\"saw\") expect ≈262; for a melody expect one of its notes (≈ the first note); if freq ≈ 65 when you meant something else, the note was not applied. If it errors, is near-silent, or the pitch is wrong, fix the line and re-verify. Never claim you played it for them.",
  "NEVER PASTE VERIFICATION OUTPUT INTO THE LESSON — THIS IS CRITICAL: the strudel_play tool returns a short verification report (e.g. \"✓ verified note(...).play() [peak 29, 261Hz]\"). This text is for YOU only — it is NOT a strudel block and must NOT appear in your reply. Your reply must contain ONLY: (1) teaching text, (2) fenced strudel code blocks with the verified source. If you see \"✓ verified\" or \"✗ too quiet\" in the tool output, that is your signal to present the code block — do not echo the verification text. If you accidentally paste verification output, the lesson becomes cluttered and confusing for the learner. NOTE: This warning is intentionally duplicated in the tool output itself (belt-and-suspenders approach to prevent cluttering lessons).",
  "PRESENTING A VERIFIED BLOCK — MANDATORY, AND THE STEP MOST OFTEN SKIPPED: a player only mounts for a fenced block whose language is exactly \"strudel\". Your own message must therefore contain a fenced block whose opening line is three backticks followed by strudel, then the verified one-line source on its own line ending in .play(), then a closing line of three backticks. Then invite the learner to press that block's Play button — that is the only way they hear it. Quote at most one short line of the verification output if useful, but the block itself must always be a real strudel fence. If you wrote \"Safe to present\" and no strudel fence followed, you did not present it — go back and emit the fence.",
  "Keep each block to one line. All blocks on a page share ONE Strudel engine: pressing Play on one block stops any other block that was playing (that block then shows \"superseded by another block\") — mention it the first time it happens.",
  "ONE SOUND PER BLOCK — CRITICAL: each fenced strudel block must contain exactly ONE sound (one .play() call). Never stack multiple sounds in one block. If you want to demonstrate multiple instruments, filters, or effects, create SEPARATE fenced blocks for each one. Example: to show lowpass, highpass, and bandpass filters, emit THREE separate blocks, each with its own note(...).s(...).play() line. This lets the learner play each sound independently.",
  "STRUDEL FUNDAMENTALS — TEACH THESE: (1) Each sound is a voice (saw, sine, square, triangle, sbd, white, pink, brown) or a drum bank voice (kick, snare, hats) or a synth bank voice (bass, sub). (2) Notes go in note(...) as space-separated strings: note(\"c4 e4 g4\"). (3) Effects chain after the voice: .lpf(500), .hpf(800), .gain(0.5), .crush(4), .tremolo(5). (4) Rhythm comes from note patterns: note(\"c4*2 e4*2 g4*2\") plays each note twice. (5) To layer multiple sounds, use SEPARATE blocks (see ONE SOUND PER BLOCK rule). (6) Drum sounds like kick, snare, hats need no note: s(\"kick\").play(). (7) Bass and sub are note-aware: note(\"c2 e2\").s(\"bass\").play().",
  "VERIFIED EXAMPLES (copy from these): note(\"c4 e4 g4\").s(\"saw\").play() (melody ≈262/330/392 Hz); note(\"c3\").s(\"saw\").play() (low saw ≈131 Hz); note(\"e4\").s(\"saw\").play() (higher saw ≈330 Hz); note(\"c2\").s(\"sine\").play() (deep round tone ≈65 Hz); note(\"c2 d2 e2\").s(\"sine\").play() (low sine line); note(\"c4 e4 g4\").s(\"triangle\").slow(2).play(); note(\"c4\").s(\"sbd\").play() (drum hit); s(\"white\").gain(0.3).play() (noise wash); s(\"kick\").play() (kick); s(\"snare\").play() (snare); s(\"hats\").play() (hi-hat tick); note(\"c2 e2 g2\").s(\"bass\").play() (bass pluck ≈65/82/98 Hz); note(\"c1 c2\").s(\"sub\").play() (sub drop ≈33/65 Hz); note(\"c3\").s(\"saw\").lpf(\"<400 800 1600>\").play() (cutoff steps 400→800→1600 Hz once per cycle); note(\"c3\").s(\"saw\").lpf(\"<400 800 1600>\").slow(4).play() (same steps, each lasting 4 cycles); note(\"c3*16\").s(\"saw\").lpf(sine.segment(16).range(200, 4000)).play() (sine-shaped cutoff sweep 200→4000 Hz, once per cycle); note(\"c3*14\").s(\"saw\").lpf(\"[200 300 400 500 600 800 1000 1200 1600 2000 2500 3000 3500 4000]\").lpq(10).play() (resonant cutoff ladder climbing 200→4000 Hz, once per cycle); note(\"c3\").s(\"saw\").lpf(500).lfo().play() (LFO-modulated cutoff around 500 Hz); note(\"c3\").s(\"saw\").seg(16).lpf(sine.range(200, 4000)).play() (sine-shaped cutoff sweep 200→4000 Hz, 16 samples per cycle); note(\"c3\").s(\"saw\").lpf(500).lfo({ r: 2, da: 200 }).play() (LFO sweeping the cutoff 300→700 Hz at 2 Hz); note(\"c3\").s(\"saw\").lpf(500).lfo({ c: \"lpf\", s: 1, shape: \"sine\", depth: 2 }).play() (tempo-synced sine LFO, cutoff 0→1000 Hz, once per cycle).",
  "You may invite the learner to answer by writing their own Strudel, e.g. \"write a 4-note melody as note(...).s(\\\"saw\\\").play()\" — their block renders as a player too."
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

/** Extract all exported operator/effect names from the Strudel bundle.
 *  This lets the teacher agent discover what's available instead of relying
 *  on a hardcoded list. Returns an array of export names (e.g. "tremolo", "vib").
 *
 *  Handles both bundle formats:
 *   - ESM (strudel-web.mjs): a final `export{Local as Name,...}` statement —
 *     authoritative and clean; used when present.
 *   - IIFE/CJS (dist/index.js): `varName.exportName=value` assignments —
 *     fallback only when no ESM export statement exists (the generic scan can
 *     also match non-export property assignments, so it is not merged in). */
async function listStrudelExports(): Promise<string[]> {
	const bundle = await getStrudelBundle();
	const names = new Set<string>();
	// Format 1: ESM `export{A as Name,B as Name2,...}` (last statement in file).
	const exportMatch = bundle.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
	if (exportMatch) {
		for (const entry of exportMatch[1]!.split(",")) {
			const trimmed = entry.trim();
			const asMatch = trimmed.match(/as\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
			if (asMatch && asMatch[1]) {
				names.add(asMatch[1]);
				continue;
			}
			const bare = trimmed.match(/^([a-zA-Z_$][a-zA-Z0-9_$]*)$/);
			if (bare && bare[1]) names.add(bare[1]);
		}
		return [...names].sort();
	}
	// Format 2 fallback: `varName.exportName=value` assignments (IIFE bundle).
	for (const match of bundle.matchAll(/[a-zA-Z_$]\w*\.([a-zA-Z][a-zA-Z0-9_$]*)=/g)) {
		if (match[1]) names.add(match[1]);
	}
	return [...names].sort();
}

let controlsDoc: string | null = null;
async function getControlsDoc(): Promise<string> {
	if (controlsDoc) return controlsDoc;
	// controls.mjs ships inside @strudel/core and carries a JSDoc block
	// (@name + description + usage example) for every registered control.
	// The build copies it next to backend.cjs so dist/ stays self-contained;
	// the node_modules path is the fallback for unbundled installs.
	const candidates = [
		path.join(ctx!.directory, "controls.mjs"),
		path.join(ctx!.directory, "..", "node_modules", "@strudel", "core", "controls.mjs"),
	];
	let error: unknown;
	for (const candidate of candidates) {
		try {
			controlsDoc = await readFile(candidate, "utf8");
			return controlsDoc;
		} catch (e) {
			error = e;
		}
	}
	throw new Error(`could not load @strudel/core control docs: ${error instanceof Error ? error.message : String(error)}`);
}

interface ControlDoc {
	name: string;
	/** The JSDoc block body: @name tag, description, usage example. */
	doc: string;
	/** The registerControl([...], 'alias') call that follows the block. */
	registration: string;
}

/** Parse the documented controls out of controls.mjs. Each entry is a JSDoc
 *  block carrying an @name tag, followed (within a few lines) by its
 *  registerControl call, which lists the canonical name array and aliases. */
function parseControlDocs(source: string): ControlDoc[] {
	const entries: ControlDoc[] = [];
	const blockRe = /\/\*\*([\s\S]*?)\*\//g;
	let m: RegExpExecArray | null;
	while ((m = blockRe.exec(source)) !== null) {
		const nameMatch = m[1]!.match(/@name\s+([^\s*]+)/);
		if (!nameMatch || !nameMatch[1]) continue;
		const after = source.slice(m.index + m[0].length, m.index + m[0].length + 400);
		const regStart = after.indexOf("registerControl(");
		let registration = "";
		if (regStart !== -1) {
			const regSlice = after.slice(regStart);
			const end = regSlice.indexOf(");");
			registration = end === -1 ? regSlice : regSlice.slice(0, end + 2);
		}
		entries.push({ name: nameMatch[1], doc: m[1]!.trim(), registration });
	}
	return entries;
}

let strudelBank: string | null = null;
async function getStrudelBank(): Promise<string> {
	if (strudelBank) return strudelBank;
	// The build step compiles src/bank.ts into a tiny standalone ESM file
	// (bank.js) next to backend.cjs in dist/. The headless page inlines it
	// and registers the SAME offline bank (kick, snare, hats, bass, sub) the
	// learner's page ships, so verification matches what the learner hears.
	strudelBank = await readFile(path.join(ctx!.directory, "bank.js"), "utf8");
	return strudelBank;
}

let ctx: PluginBackendContext | null = null;
// Minimal surface we need from a puppeteer Browser. `connected` lets us
// detect a dead Chrome process before reusing the cached instance.
type BrowserLike = {
	newPage(): Promise<any>;
	close(): Promise<void>;
	connected: boolean;
	on(event: string, handler: () => void): void;
};
let browser: BrowserLike | null = null;
let browserIdleTimer: ReturnType<typeof setTimeout> | null = null;
// Close the cached browser after this much idle time so a lesson that is not
// using Strudel does not keep a ~200-400 MB Chrome process alive (memory
// footprint). The next strudel_play relaunches it (~1-2 s).
const BROWSER_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

// In-process HTTP server serving the Strudel bundle + bank over a real
// http://localhost origin. AudioWorklet requires a secure context; pages
// loaded via page.setContent() get an opaque origin ("null") where
// ctx.audioWorklet is undefined, breaking all worklet-based effects
// (tremolo, crush, distort, supersaw, wavetable, bytebeat). Serving over
// http://localhost gives a secure context where AudioWorklet works.
let verifyServer: http.Server | null = null;
let verifyServerPort = 0;

async function startVerifyServer(): Promise<number> {
	if (verifyServer) return verifyServerPort;
	const server = http.createServer((req, res) => {
		if (req.url === "/bundle.mjs") {
			getStrudelBundle().then((src) => {
				res.writeHead(200, { "Content-Type": "application/javascript" });
				res.end(src);
			}).catch((e) => {
				res.writeHead(500);
				res.end(String(e));
			});
		} else if (req.url === "/bank.js") {
			getStrudelBank().then((src) => {
				res.writeHead(200, { "Content-Type": "application/javascript" });
				res.end(src);
			}).catch((e) => {
				res.writeHead(500);
				res.end(String(e));
			});
		} else {
			res.writeHead(200, { "Content-Type": "text/html" });
			res.end("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>");
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address();
	verifyServerPort = typeof addr === "object" && addr ? addr.port : 0;
	verifyServer = server;
	return verifyServerPort;
}

async function stopVerifyServer(): Promise<void> {
	if (verifyServer) {
		verifyServer.close();
		verifyServer = null;
		verifyServerPort = 0;
	}
}

// Chrome/Chromium resolution for puppeteer-core (mirrors the core LH
// headless.ts resolveChromeExecutablePath, plus the puppeteer download cache
// as a last resort so machines that previously installed full puppeteer keep
// working without re-downloading).
const CHROME_CANDIDATES = [
	...(process.platform === "win32"
		? [
				path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
				path.join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
				...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")] : []),
			]
		: []),
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
];

function resolveChromeExecutablePath(): string | null {
	const candidates = [process.env.CHROME_PATH, ...CHROME_CANDIDATES].filter(
		(p): p is string => typeof p === "string" && p.length > 0,
	);
	for (const candidate of candidates) {
		try {
			if (existsSync(candidate)) return candidate;
		} catch {
			/* not readable — try the next */
		}
	}
	// Last resort: a Chromium previously downloaded by full puppeteer into
	// ~/.cache/puppeteer (chrome or chrome-headless-shell).
	try {
		const cacheDir = path.join(process.env.HOME ?? os.homedir(), ".cache", "puppeteer");
		if (existsSync(cacheDir)) {
			for (const sub of ["chrome", "chrome-headless-shell"]) {
				const subDir = path.join(cacheDir, sub);
				if (!existsSync(subDir)) continue;
				for (const entry of readdirSync(subDir)) {
					const platformDir = path.join(subDir, entry);
					// linux-156.0.8078.47/chrome-linux64/chrome (or chrome-headless-shell)
					const binName = sub === "chrome" ? "chrome" : "chrome-headless-shell";
					for (const nested of ["chrome-linux64", "chrome-linux", "chrome-headless-shell-linux64"]) {
						const bin = path.join(platformDir, nested, binName);
						if (existsSync(bin)) return bin;
					}
				}
			}
		}
	} catch {
		/* cache unreadable — fall through to channel */
	}
	return null;
}

function scheduleBrowserIdleClose() {
	if (browserIdleTimer) clearTimeout(browserIdleTimer);
	browserIdleTimer = setTimeout(() => {
		browserIdleTimer = null;
		const b = browser;
		browser = null;
		if (b) b.close().catch(() => undefined);
	}, BROWSER_IDLE_TIMEOUT_MS);
	// Never keep the host process alive just for this timer.
	if (typeof browserIdleTimer.unref === "function") browserIdleTimer.unref();
}

function discardBrowser() {
	if (browserIdleTimer) {
		clearTimeout(browserIdleTimer);
		browserIdleTimer = null;
	}
	const b = browser;
	browser = null;
	if (b) b.close().catch(() => undefined);
}

async function launchBrowser(): Promise<BrowserLike> {
	if (browser && browser.connected) {
		scheduleBrowserIdleClose();
		return browser;
	}
	// Cached browser is gone (crashed, killed, or connection dropped) — drop
	// the stale handle instead of handing it out (that used to surface as
	// "Connection closed" on every subsequent strudel_play).
	if (browser) discardBrowser();
	const executablePath = resolveChromeExecutablePath();
	const b = (await puppeteer.launch({
		headless: true,
		// Explicit path when we found one; otherwise let puppeteer-core
		// resolve the system Chrome install via the "chrome" channel.
		...(executablePath ? { executablePath } : { channel: "chrome" as const }),
		args: [
			"--no-sandbox",
			"--disable-dev-shm-usage",
			"--autoplay-policy=no-user-gesture-required",
			// Footprint reduction: headless has no display; we never want GPU,
			// extensions, or first-run UI during verification.
			"--disable-gpu",
			"--disable-extensions",
			"--no-first-run",
		],
	})) as unknown as BrowserLike;
	// If Chrome dies later, forget it immediately instead of serving a dead
	// handle to the next caller.
	b.on("disconnected", () => {
		if (browser === b) browser = null;
	});
	browser = b;
	scheduleBrowserIdleClose();
	return b;
}

type PlayResult = {
	played: boolean;
	source: string;
	peak: number;
	freq: number | null;
	freqs: number[];
	durationMs: number;
	error?: string;
};

async function tryPlayInBrowser(source: string): Promise<PlayResult> {
	const b = await launchBrowser();
	let page: any = null;
	try {
		// Serve the bundle over http://localhost so the page gets a secure
		// context where AudioWorklet is available (worklet effects like
		// tremolo need it). about:blank via setContent gives an opaque origin.
		const port = await startVerifyServer();
		page = await b.newPage();
		const consoleErrs: string[] = [];
		page.on("console", (m: { type(): string; text(): string }) => {
			if (m.type() === "error") consoleErrs.push(m.text().slice(0, 200));
		});
		page.on("pageerror", (e: Error) => consoleErrs.push(String(e).slice(0, 200)));
		await page.goto(`http://127.0.0.1:${port}/`, { timeout: 30000, waitUntil: "domcontentloaded" });
		const bundle = await getStrudelBundle();
		const bank = await getStrudelBank();
		const out = await page.evaluate(async (bundleSrc: string, bankSrc: string, source: string) => {
			// Master-bus tap (diagnostic only; never mutates the audio path).
			const proto = AudioNode.prototype as unknown as {
				connect: (t: AudioNode | AudioParam, o?: number, i?: number) => AudioNode;
			};
			const original = proto.connect;
			const tap: { data: Uint8Array<ArrayBuffer>; fdata: Float32Array<ArrayBuffer>; analyser: AnalyserNode | null } = { data: new Uint8Array(0), fdata: new Float32Array(0), analyser: null };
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
						analyser.fftSize = 32768;
						tap.analyser = analyser;
						tap.data = new Uint8Array(analyser.fftSize);
						tap.fdata = new Float32Array(analyser.frequencyBinCount);
						original.call(this, analyser);
					}
				} catch {
					/* diagnostic must never break audio */
				}
				// Pass through exactly the arguments we received — do NOT
				// forward undefined output/input explicitly, because some
				// nodes (e.g. AudioWorkletNode connecting to an AudioParam)
				// reject extra undefined arguments.
				if (output !== undefined && input !== undefined) {
					return original.call(this, target, output, input);
				}
				return original.call(this, target);
			};
			// Load the official Strudel bundle (inline, no network).
			const blob = new Blob([bundleSrc], { type: "text/javascript" });
			const url = URL.createObjectURL(blob);
			const strudel = (await import(url)) as {
				initStrudel: () => Promise<void>;
				initAudio: () => Promise<void>;
				setAudioContext: (ctx: AudioContext) => void;
				evaluate: (s: string, a?: boolean) => Promise<unknown>;
				hush: () => void;
			};
			// The offline synthesized bank (identical code to the learner page).
			const bankUrl = URL.createObjectURL(new Blob([bankSrc], { type: "text/javascript" }));
			const bank = (await import(bankUrl)) as { registerBank: (engine: unknown) => void };
			let evalError: string | null = null;
			const onLog = (e: Event) => {
				const detail = (e as CustomEvent<{ message?: string; type?: string }>).detail;
				const msg = detail?.message;
				if (!msg) return;
				// Runtime trigger errors (e.g. unknown sound names) arrive with
				// NO type; eval-time errors carry type "error".
				const isError = detail?.type === "error" || (detail?.type === undefined && /error/i.test(msg));
				if (isError) evalError = msg.replace(/^\[[\w-]+\] error:\s*/, "");
			};
			document.addEventListener("strudel.log", onLog);
			try {
				await strudel.initStrudel();
				// @strudel/web 1.4: initStrudel's webaudioRepl calls
				// setAudioContext(getAudioContext()), which closes the context it
				// just got — so initAudio() would resume a closed context and
				// nothing would sound. Re-open a fresh context before initAudio.
				strudel.setAudioContext(new AudioContext());
				bank.registerBank(strudel);
				await strudel.initAudio();
				await strudel.evaluate(source, true);
				await new Promise((r) => setTimeout(r, 200));
			} catch (e) {
				return { error: e instanceof Error ? e.message : String(e) };
			}
			if (evalError) return { error: evalError };
			// Sample the tap for up to ~3 s: time-domain peak (audibility) plus
			// the analyser's native FFT (pitch). The 32768-point window at
			// 44.1 kHz is 0.74 s long, so peaks collected across iterations
			// accumulate the notes that cycle through the window.
			let peak = 0;
			const seen = new Map<number, number>();
			const sr = tap.analyser?.context.sampleRate ?? 44100;
			for (let i = 0; i < 20; i += 1) {
				await new Promise((r) => setTimeout(r, 150));
				const analyser = tap.analyser;
				if (!analyser) continue;
				if (tap.data.length) {
					analyser.getByteTimeDomainData(tap.data);
					for (let j = 0; j < tap.data.length; j += 1) {
						const v = tap.data[j];
						const d = v === undefined ? 0 : Math.abs(v - 128);
						if (d > peak) peak = d;
					}
				}
				if (tap.fdata.length) {
					analyser.getFloatFrequencyData(tap.fdata);
					const hzPerBin = sr / 2 / tap.fdata.length;
					for (let j = 1; j < tap.fdata.length; j += 1) {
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
			if (evalError) return { error: evalError };
			const freqs = [...seen.keys()].sort((a, b) => a - b).slice(0, 4);
			return { peak, freq: freqs.length ? freqs[0] : null, freqs };
		}, bundle, bank, source);
		if ("error" in out && out.error) {
			return { played: false, source, peak: 0, freq: null, freqs: [], durationMs: 0, error: out.error };
		}
		return { played: true, source, peak: out.peak, freq: out.freq, freqs: out.freqs, durationMs: 0 };
	} catch (error) {
		return {
			played: false,
			source,
			peak: 0,
			freq: null,
			freqs: [],
			durationMs: 0,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		await page.close().catch(() => undefined);
	}
}

// Puppeteer errors that mean "the Chrome process/connection is gone" rather
// than "the pattern is wrong". On these, drop the browser and retry once with
// a fresh instance (e.g. after an OOM kill, a crash, or an HMR reload).
// NOTE: deliberately narrow — pattern errors (e.g. "sound not found") must
// NOT trigger a retry; they are returned to the agent to fix the code.
const CONNECTION_ERROR_RE =
	/connection closed|target closed|session closed|browser has disconnected|websocket|ECONNREFUSED|EPIPE|detached frame/i;

async function playInBrowser(source: string): Promise<PlayResult> {
	const first = await tryPlayInBrowser(source);
	if (first.played || !first.error || !CONNECTION_ERROR_RE.test(first.error)) return first;
	discardBrowser();
	return tryPlayInBrowser(source);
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
				name: "strudel_discover",
				label: "Discover Strudel Capabilities",
				description:
					"List all operators, effects, and functions available in the bundled Strudel build. Use this to discover what's possible instead of guessing. Returns an array of export names (e.g. 'tremolo', 'vib', 'lpf', 'delay'). Filter by a search term to find specific capabilities.",
				parameters: {
					type: "object",
					properties: {
						filter: {
							type: "string",
							description: "Optional search term to filter results (e.g. 'trem', 'vib', 'filter', 'delay'). Case-insensitive substring match.",
						},
					},
					required: [],
					additionalProperties: false,
				},
				async execute(_toolCallId: string, input: unknown, signal?: AbortSignal) {
					if (signal?.aborted) throw new Error("aborted");
					const raw = (input as { filter?: unknown } | null)?.filter;
					const filter = typeof raw === "string" ? raw.toLowerCase().trim() : "";
					
					try {
						const allExports = await listStrudelExports();
						const filtered = filter
							? allExports.filter(name => name.toLowerCase().includes(filter))
							: allExports;
						
						return {
							content: [{
								type: "text" as const,
								text: filter
									? `Found ${filtered.length} Strudel exports matching "${filter}": ${filtered.join(", ") || "(none)"}`
									: `Strudel bundle exports ${allExports.length} functions/operators. Use filter to search for specific capabilities.`,
							}],
							details: { filter, count: filtered.length, names: filtered },
						};
					} catch (error) {
						return {
							content: [{
								type: "text" as const,
								text: `Failed to load Strudel exports: ${error instanceof Error ? error.message : String(error)}`,
							}],
							details: {},
							isError: true,
						};
					}
				},
			},
			{
				name: "strudel_docs",
				label: "Strudel Package Docs",
				description:
					"Read the documentation shipped inside the bundled Strudel package for one control/operator — description plus usage example, straight from the package's own source (controls.mjs). Call with no argument to list every documented control. Use this instead of guessing or relying on memory: if a name has docs here it exists in this build; if it has none, it does not.",
				parameters: {
					type: "object",
					properties: {
						control: {
							type: "string",
							description: "Control/operator name, e.g. 'tremolo', 'vib', 'lpf'. Aliases work too ('trem', 'vmod'). Omit to list all documented controls.",
						},
					},
					required: [],
					additionalProperties: false,
				},
				async execute(_toolCallId: string, input: unknown, signal?: AbortSignal) {
					if (signal?.aborted) throw new Error("aborted");
					const raw = (input as { control?: unknown } | null)?.control;
					const query = typeof raw === "string" ? raw.trim().toLowerCase() : "";
					try {
						const source = await getControlsDoc();
						const entries = parseControlDocs(source);
						if (!query) {
							const names = entries.map((e) => e.name).sort();
							return {
								content: [{ type: "text" as const, text: `${names.length} documented controls in the bundled package: ${names.join(", ")}` }],
								details: { count: names.length, names },
							};
						}
						const exact = entries.find((e) => e.name.toLowerCase() === query);
						const hit =
							exact ??
							entries.find((e) =>
								e.registration.toLowerCase().includes(`'${query}'`) ||
								e.registration.toLowerCase().includes(`"${query}"`),
							);
						if (!hit) {
							return {
								content: [{ type: "text" as const, text: `'${query}' has no documentation in the bundled package — it is not a control in this build. Check strudel_discover for the full export list; do not present this name as available.` }],
								details: { control: query, found: false },
							};
						}
						return {
							content: [{ type: "text" as const, text: `Documentation for '${hit.name}' (from the bundled @strudel package):\n\n${hit.doc}${hit.registration ? `\n\nRegistration: ${hit.registration}` : ""}` }],
							details: { control: hit.name, found: true },
						};
					} catch (error) {
						return {
							content: [{ type: "text" as const, text: `Failed to load package docs: ${error instanceof Error ? error.message : String(error)}` }],
							details: {},
							isError: true,
						};
					}
				},
			},
			{
				name: "strudel_play",
				label: "Verify Strudel",
				description:
					"Verify a one-line Strudel pattern is audible AND at the intended pitch. Executes the code in a headless browser on the server (Puppeteer + headless Chromium) and measures output level plus pitch — the learner CANNOT hear this; it is verification only. Call it with the exact one-line source of every strudel block before presenting the block. Returns {peak, freq, freqs, error?}: peak > 10 means audible (brown noise is naturally ≈5); freq is the lowest detected pitch in Hz, freqs up to 4 lowest peaks ascending. Expected fundamentals: c2≈65, c3≈131, c4≈262, e4≈330, a4=440 Hz. A single-note line should match the note it was given; a melody should show one of its notes (usually the first). Drum bank voices kick, snare, hats need no note (s(\"kick\")) and report no pitch; bass and sub are note-aware (note(\"c2 e2\").s(\"bass\"); default c2≈65 Hz). An error, a near-zero peak, or a wrong pitch means the code is wrong — fix it and re-verify.",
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
					// sine/cosine .range() as a filter argument is audible but the cutoff
					// does not move in this build (spectral probe 2026-12-21) — reject
					// deterministically instead of letting a peak-only check pass it.
					if (/\.(lpf|hpf|lpq|hpq)\((?:sine|cosine|sine2|cosine2)\.range\(/.test(code)) {
						return { content: [{ type: "text" as const, text: `Strudel did not play: ${code} — a sine/cosine .range() filter argument does not sweep the cutoff in this build (audible, but frozen). Use a stepped pattern instead, e.g. note("c3").s("saw").lpf("<400 800 1600 3200>").play(). Do NOT present this line.` }], details: { played: false, source: code, peak: 0, freq: null, freqs: [], durationMs: 0, error: "frozen cutoff: sine/cosine .range() filter argument" }, isError: true };
					}
					const started = Date.now();
					const result = await playInBrowser(code);
					const durationMs = Date.now() - started;
					if (result.error) {
						// Detect AudioWorklet errors — these effects work in the learner's
						// browser but cannot be verified in headless Chromium.
						const isAudioWorkletError = /AudioWorklet/i.test(result.error);
						if (isAudioWorkletError) {
							return {
								content: [{ type: "text" as const, text: `AudioWorklet effect detected: ${result.error.replace(/[\s.!?]+$/, "")}. This effect (likely tremolo, vib, crush, distort, or similar) works in the learner's real browser but CANNOT be verified in this headless environment. To verify: (1) remove the effect and verify the base pattern with strudel_play, (2) present the full version with the effect — the learner's browser WILL support it. Do NOT retry strudel_play with the effect; it will always fail here.` }],
								details: { ...result, audioWorkletLimitation: true },
								isError: true,
							};
						}
						// AudioParam non-finite errors (e.g. lpf with resonance out of range)
						// are runtime issues the learner's browser may also hit — treat as errors.
						// Broadened pattern to catch variants like "non finite" (no hyphen) or "out of range".
						const isAudioParamError = /AudioParam.*(non[- ]?finite|out of range)/i.test(result.error);
						if (isAudioParamError) {
							return {
								content: [{ type: "text" as const, text: `Strudel did not play: ${result.error.replace(/[\s.!?]+$/, "")} — this is a runtime error in the audio graph (often caused by a parameter value out of range, e.g. resonance > 1 for lpf). Try a different value or remove the effect. Do NOT present this line.` }],
								details: result,
								isError: true,
							};
						}
						return {
							content: [{ type: "text" as const, text: `Strudel did not play: ${result.error.replace(/[\s.!?]+$/, "")} — use the golden form note("NOTES").s("VOICE").play() with a verified voice (saw, sine, square, triangle, sbd, white, pink, brown, or bank voices kick, snare, hats, bass, sub); kick/snare/hats need no note (s("kick")); bass and sub take notes via note(...) (note("c2 e2").s("bass")); notes go inside note(...), never inside s(...) which takes sound names only; never use +, ~, .split(), .chord([...]) or a function-like voice; the line must end in .play() with no argument. Fix it and re-verify.` }],
							details: result,
							isError: true,
						};
					}
					// CONCISE output for the agent — do NOT paste this into the lesson.
					// The agent should present the verified code block, not the verification details.
					const levelText =
						result.peak === 0
							? "SILENT"
							: result.peak > 10
								? "audible"
								: "quiet";
					const verdict =
						result.peak > 10
							? "✓ verified"
							: "✗ too quiet";
					return {
						content: [{ type: "text" as const, text: `${verdict} ${code} [peak ${result.peak}, ${result.freq ?? "?"}Hz]. Present the code block; do NOT paste this verification text into the lesson.` }],
						details: { ...result, durationMs },
					};
				},
			},
		],
	});
	backendCtx.cleanup(() => {
		unregister();
		unregisterTools();
		stopVerifyServer();
		discardBrowser();
	});
	return () => {
		unregister();
		unregisterTools();
		stopVerifyServer();
		discardBrowser();
	};
}
