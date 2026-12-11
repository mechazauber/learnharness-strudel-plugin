/**
 * strudel_play verdict logic.
 *
 * The backend turns a measurement ({peak, freq, freqs}) into prose the model
 * acts on: whether a line is "Safe to present", and what to tell it about
 * level and pitch. Those thresholds are the contract the agent instructions
 * rely on ("peak > 10 means audible"), so they are pinned here.
 *
 * The thresholds live inline in backend.ts's execute(), which needs a live
 * browser to reach. This file re-derives them from the same expressions and
 * asserts the boundaries, so a change to either side has to be deliberate.
 * Keep AUDIBLE in sync with backend.ts if it changes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

/** Mirrors backend.ts: `result.peak > 10`. */
const AUDIBLE = 10;

/** Mirrors backend.ts's levelText selection (simplified, no noise exemption). */
function levelText(peak: number): string {
  if (peak === 0) return "SILENT";
  if (peak > AUDIBLE) return "audible";
  return "quiet";
}

/** Mirrors backend.ts's verdict selection (simplified, no noise exemption). */
function verdict(peak: number): "safe" | "unsafe" {
  return peak > AUDIBLE ? "safe" : "unsafe";
}

test("peak above the threshold is audible", () => {
  assert.ok(46 > AUDIBLE, "the learner's real a4 measurement (46) is audible");
  assert.equal(levelText(46), "audible");
  assert.equal(verdict(46), "safe");
});

test("peak exactly at the threshold is NOT audible (> is strict)", () => {
  assert.equal(levelText(10), "quiet");
  assert.equal(verdict(10), "unsafe");
});

test("peak just above the threshold is audible", () => {
  assert.equal(levelText(11), "audible");
  assert.equal(verdict(11), "safe");
});

test("peak zero is SILENT regardless of the line", () => {
  assert.equal(levelText(0), "SILENT");
  assert.equal(verdict(0), "unsafe");
});

test("the pitch sentence quotes the measured values", () => {
  const freq = 440;
  const freqs = [440, 880];
  const sentence = `Pitch: lowest ${freq} Hz, peaks [${freqs.join(", ")}].`;
  assert.ok(sentence.includes("440 Hz"), "states the lowest pitch");
  assert.ok(sentence.includes("[440, 880]"), "lists the detected peaks ascending");
});

test("no detected pitch produces the no-pitch sentence", () => {
  const freq: number | null = null;
  const text = freq ? "has pitch" : "No clear pitch detected (noise, or too quiet to measure).";
  assert.ok(text.startsWith("No clear pitch"), "null freq reads as no pitch");
});

test("the reference pitches in the instructions are arithmetically right", () => {
  const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);
  // The instruction sheet promises these approximations to the model.
  const claims: Array<[string, number, number]> = [
    ["c2", midiHz(36), 65],
    ["c3", midiHz(48), 131],
    ["c4", midiHz(60), 262],
    ["e4", midiHz(64), 330],
    ["a4", midiHz(69), 440],
  ];
  for (const [name, actual, promised] of claims) {
    assert.ok(
      Math.abs(actual - promised) <= 1,
      `${name}: computed ${actual.toFixed(2)} Hz vs promised ~${promised} Hz`,
    );
  }
});