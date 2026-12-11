// Full-feature E2E for the strudel plugin in the REAL host (web dev server).
// Phases (one run each; stateless re-entry by chat id):
//   1 load    - G1: probe installed, zero console/page errors, no pending UI
//   2 turn    - start a lesson turn via POST /api/chat, wait for settle
//   3 quiz    - answer the latest native quiz through the real question-dock
//               UI (reveal if needed, pick the correct option, submit)
//   4 play    - R4/G2: every rendered .lh-strudel block gets its Play clicked,
//               probe peak recorded, Stop clicked, status read
//   5 submit  - G3/R5/R6: type learner Strudel text into the composer, submit,
//               compare the interceptor-captured text byte-for-byte
//   6 r3      - R3 lifecycle: PUT the plugin enabled flag, reload, report what
//               the page renders (probe, players, host fallback, errors)
//   7 summary - print transcript facts (strudel fences, strudel_play calls)
// Usage: node e2e-lesson.mjs <chatId> <phase> [extraJson]
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("puppeteer-core");
import { launchOpts } from "./chrome-resolve.mjs";

const BASE = process.env.LH_BASE || "http://localhost:3000";
const CHAT_ID = process.argv[2];
const PHASE = process.argv[3];
const EXTRA = process.argv[4] ? JSON.parse(process.argv[4]) : {};
if (!CHAT_ID) { console.error("usage: node e2e-lesson.mjs <chatId> <load|turn|quiz|play|submit|summary> [extraJson]"); process.exit(2); }

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function chat() {
	const res = await fetch(`${BASE}/api/chats/${CHAT_ID}`);
	return res.json();
}

async function waitSettled(timeoutMs = 10 * 60 * 1000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const d = await chat();
		if (d.turnInFlight === false && d.turnError == null) return d;
		await wait(3000);
	}
	throw new Error("turn did not settle in time");
}

const browser = await puppeteer.launch(launchOpts(["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]));
const page = await browser.newPage();
const consoleErrs = [];
const pageErrors = [];
const failedRequests = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrs.push(m.text().slice(0, 300)); });
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 300)));
page.on("response", (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`); });
page.on("requestfailed", (r) => failedRequests.push(`net-fail ${r.url()} ${r.failure()?.errorText ?? ""}`));

const result = { phase: PHASE, chatId: CHAT_ID, failedRequests };
try {
	if (PHASE === "load") {
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
		await wait(3000);
		result.probeInstalled = true;
		result.blocksRendered = await page.evaluate(() => document.querySelectorAll(".lh-strudel").length);
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "turn") {
		// Start the turn BEFORE loading the page so the page observes the whole turn.
		const res = await fetch(`${BASE}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId: CHAT_ID, input: { type: "text", text: EXTRA.text } }),
		});
		result.turnStart = res.status;
		console.log("turn posted:", res.status, await res.text());
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
		// Poll the server for turn settlement (the page needs no extra signal).
		const d = await waitSettled();
		result.msgCount = d.messages.length;
		result.turnError = d.turnError ?? null;
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "quiz") {
		const d = await chat();
		let quiz = null;
		for (let i = d.messages.length - 1; i >= 0 && !quiz; i -= 1) {
			for (const p of (Array.isArray(d.messages[i].content) ? d.messages[i].content : [])) {
				if (p.type === "toolCall" && p.name === "quiz") quiz = p.arguments;
			}
		}
		if (!quiz) { result.fatal = "no pending quiz toolCall found"; console.log(JSON.stringify(result, null, 2)); process.exit(1); }
		result.quizType = quiz.type;
		result.question = quiz.question;
		const opt = (quiz.options || []).find((o) => o.value === quiz.correctAnswer) || (quiz.options || [])[0];
		result.correctLabel = opt && opt.label;
		// Options render through the markdown/LaTeX pipeline, so "$c5$" becomes
		// "c5" in the DOM. Match on render-aware candidates (exact first).
		const strip = (s) => String(s).replace(/\$([^$]+)\$/g, "$1").replace(/\\([a-zA-Z]+)/g, "").replace(/[*_`]/g, "");
		const candidates = [result.correctLabel, strip(result.correctLabel)].filter(Boolean);
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
		await wait(2500);
		result.revealClicked = await page.evaluate(() => {
			const reveal = document.querySelector('[data-testid="teach-check-reveal"]');
			if (reveal) { reveal.click(); return true; }
			return false;
		});
		await page.waitForFunction((cands) => {
			const dock = document.querySelector('[data-testid="question-dock"]');
			if (!dock) return false;
			return [...dock.querySelectorAll('[role="radio"]')].some((b) => cands.some((c) => b.textContent.trim() === c || b.textContent.includes(c)));
		}, { timeout: 20000 }, candidates);
		result.clickedOption = await page.evaluate((cands) => {
			const dock = document.querySelector('[data-testid="question-dock"]');
			const btns = [...dock.querySelectorAll('[role="radio"]')];
			const exact = btns.find((b) => cands.some((c) => b.textContent.trim() === c));
			const partial = btns.find((b) => cands.some((c) => b.textContent.includes(c)));
			const btn = exact || partial;
			if (!btn) return null;
			btn.click();
			return btn.textContent.trim().slice(0, 140);
		}, candidates);
		await wait(400);
		result.submitClicked = await page.evaluate(() => {
			const sub = [...document.querySelectorAll('[data-testid="question-dock"] button')].find((b) => b.textContent.trim() === "Submit answer" && !b.disabled);
			if (!sub) return null;
			sub.click();
			return true;
		});
		const d2 = await waitSettled();
		result.msgCountAfter = d2.messages.length;
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "play") {
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
		await wait(2500);
		const blocks = await page.evaluate(async () => {
			const out = [];
			const players = [...document.querySelectorAll(".lh-strudel")];
			for (const block of players) {
				const btns = [...block.querySelectorAll("button.lh-strudel-btn")];
				const play = btns.find((b) => b.textContent === "Play");
				const stop = btns.find((b) => b.textContent === "Stop");
				let peak = 0;
				if (play && !play.disabled) {
					play.click();
					for (let i = 0; i < 12; i += 1) {
						await new Promise((r) => setTimeout(r, 250));
						const v = window.__strudelProbe.sample();
						if (v > peak) peak = v;
					}
				}
				const status = (block.querySelector(".lh-strudel-status") || {}).textContent || "";
				if (stop) stop.click();
				await new Promise((r) => setTimeout(r, 300));
				out.push({
					source: (block.querySelector("pre") || {}).textContent || "",
					peak,
					status,
					fallbackPresent: Boolean(block.querySelector(".lh-strudel-fallback")),
					errorText: (block.querySelector(".lh-strudel-error") || {}).textContent || "",
				});
			}
			return out;
		});
		result.blocks = blocks;
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "submit") {
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => Boolean(window.__strudelProbe), { timeout: 90000 });
		await wait(2500);
		const el = '[data-testid="composer"] [contenteditable="true"]';
		const box = await page.$eval(el, (x) => { const r = x.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
		await page.mouse.click(box.x, box.y);
		await wait(300);
		const typed = EXTRA.text;
		// Composer convention: Enter sends, Shift+Enter is a newline — type \n
		// as Shift+Enter so multi-line fenced blocks survive.
		for (const ch of typed) {
			if (ch === "\n") {
				await page.keyboard.down("Shift");
				await page.keyboard.press("Enter");
				await page.keyboard.up("Shift");
			} else {
				await page.keyboard.type(ch, { delay: 5 });
			}
		}
		await wait(200);
		const inBox = await page.$eval(el, (x) => x.innerText);
		await page.evaluate(() => { window.__strudelCaptured = null; });
		await page.keyboard.press("Enter");
		await wait(3000);
		const captured = await page.evaluate(() => window.__strudelCaptured ?? null);
		result.typedLength = typed.length;
		result.inBoxLength = inBox.length;
		result.boxMatchesTyped = inBox === typed;
		result.capturedMatchesTyped = captured === typed;
		result.captured = captured;
		// Let the resulting turn settle so the transcript captures it.
		const d = await waitSettled();
		result.msgCountAfter = d.messages.length;
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "r3") {
		// R3 lifecycle: set the plugin's enabled flag, reload, and report what
		// the page shows (probe, players, host-fallback code blocks, errors).
		const put = await fetch(`${BASE}/api/plugins/strudel`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ enabled: Boolean(EXTRA.enabled) }),
		});
		result.putStatus = put.status;
		result.putBody = await put.text();
		await page.goto(`${BASE}/chat/${CHAT_ID}`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await wait(5000);
		result.state = await page.evaluate(() => ({
			probeInstalled: Boolean(window.__strudelProbe),
			playersRendered: document.querySelectorAll(".lh-strudel").length,
			fallbackCodeBlocks: document.querySelectorAll('code[class*="strudel"], pre code').length,
			fenceTextsVisible: (document.body.innerText.match(/c4 c4 c4 c5/g) || []).length,
		}));
		result.consoleErrors = consoleErrs;
		result.pageErrors = pageErrors;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}

	if (PHASE === "summary") {
		const d = await chat();
		const fences = [];
		const toolCalls = [];
		for (const m of d.messages) {
			if (!Array.isArray(m.content)) continue;
			for (const p of m.content) {
				if (p.type === "toolCall" && p.name === "strudel_play") toolCalls.push(p.arguments);
				if (p.type === "toolResult" && /strudel|Played in a real browser|Peak deviation/i.test(JSON.stringify(p))) toolCalls.push({ result: JSON.stringify(p).slice(0, 300) });
				if (p.type === "text") {
					const fs = p.text.match(/```strudel\n([\s\S]*?)```/g) || [];
					for (const f of fs) fences.push(f.replace(/```strudel\n?|\n?```/g, ""));
				}
			}
		}
		result.messages = d.messages.length;
		result.turnError = d.turnError ?? null;
		result.strudelFences = fences;
		result.strudelPlayCalls = toolCalls;
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	}
} catch (error) {
	result.fatal = String(error);
	console.log(JSON.stringify(result, null, 2));
	process.exit(1);
} finally {
	await browser.close().catch(() => undefined);
}
