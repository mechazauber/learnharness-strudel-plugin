/**
 * The agent must emit a ```strudel fence to present a verified block. A player
 * only mounts for such a fence (main.ts registers registerCodeBlock for
 * language "strudel"), so pasting the strudel_play tool output instead renders
 * as plain monospace text with no Play button — the block is never presented.
 *
 * These tests pin that the shipped backend instructions say so explicitly.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const BACKEND = new URL("../dist/backend.cjs", import.meta.url);
const bundle = readFileSync(BACKEND, "utf8");

/**
 * Pull one instruction string out of the built bundle by a unique phrase.
 * The bundler emits these as template literals, so scan back for the opening
 * backtick rather than assuming a double quote — the instruction text itself
 * contains escaped double quotes, which would truncate a naive scan.
 */
function instruction(phrase: string): string {
	const at = bundle.indexOf(phrase);
	assert.notEqual(at, -1, `instruction containing ${JSON.stringify(phrase)} is missing from the bundle`);
	const start = bundle.lastIndexOf("`", at);
	assert.notEqual(start, -1, `no opening backtick before ${JSON.stringify(phrase)}`);
	let i = start + 1;
	let out = "";
	while (i < bundle.length) {
		const c = bundle[i];
		if (c === "\\") {
			out += bundle[i]! + bundle[i + 1]!;
			i += 2;
			continue;
		}
		if (c === "`") break;
		out += c;
		i += 1;
	}
	assert.ok(out.length > phrase.length, "extracted instruction is truncated");
	return out;
}

describe("agent instructions: presenting a verified block", () => {
	it("tells the agent a fence is what mounts a player", () => {
		const text = instruction("PRESENTING A VERIFIED BLOCK");
		assert.match(text, /player only mounts for a fenced block/);
		assert.match(text, /three\s+backticks followed by strudel/i);
	});

	it("forbids pasting the tool output as the block", () => {
		// The "NEVER PASTE" instruction is now separate from "PRESENTING A VERIFIED BLOCK"
		const text = instruction("NEVER PASTE VERIFICATION OUTPUT");
		assert.match(text, /must NOT appear in your reply/);
		assert.match(text, /NOT a strudel block/);
	});

	it("names the failure mode observed in the field", () => {
		const text = instruction("PRESENTING A VERIFIED BLOCK");
		// The agent said "Safe to present" but emitted no fence.
		assert.match(text, /Safe to present/);
		assert.match(text, /you did not present it/);
	});

	it("still requires verification before presenting", () => {
		const text = instruction("VERIFICATION, NOT PLAYBACK");
		assert.match(text, /peak > 10/);
		assert.match(text, /fix the line and re-verify/);
		// Playback is the learner pressing Play, never the tool.
		assert.match(text, /Never claim you played it for them/);
	});

	it("bans sine/cosine .range() as a filter argument (frozen cutoff)", () => {
		const text = instruction("SILENT TRAPS");
		assert.match(text, /sine\.range\(200, 4000\)/);
		assert.match(text, /cutoff does NOT move/);
		assert.match(text, /@strudel\/web 1\.4\.0/);
		// Verified sweep forms are taught instead of the bare signal pattern.
		assert.match(text, /sine\.segment\(16\)\.range\(200, 4000\)/);
		assert.match(text, /\.lfo\(\)/);
	});

	it("teaches continuous vs stepped and the lfo params", () => {
		const text = instruction("CONTINUOUS vs STEPPED");
		assert.match(text, /sampled ONCE PER EVENT/);
		assert.match(text, /\.seg\(16\)/);
		assert.match(text, /depthabs/);
		assert.match(text, /dcoffset/);
	});

	it("keeps the presentation step out of the verification sentence", () => {
		// The two concerns are separate instructions now, so neither is lost
		// when one is edited.
		const verify = instruction("VERIFICATION, NOT PLAYBACK");
		assert.doesNotMatch(verify, /PRESENTING A VERIFIED BLOCK/);
		assert.match(instruction("PRESENTING A VERIFIED BLOCK"), /Play button/);
	});
});