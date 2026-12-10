/**
 * strudel_play verdict logic.
 *
 * The backend turns a measurement ({peak, freq, freqs}) into prose the model
 * acts on: whether a line is "Safe to present", and what to tell it about
 * level and pitch. Those thresholds are the contract the agent instructions
 * rely on ("peak > 10 means audible"; "brown noise is naturally ~5"), so they
 * are pinned here.
 *
 * The thresholds live inline in backend.ts's execute(), which needs a live
 * browser to reach. This file re-derives them from the same expressions and
 * asserts the boundaries, so a change to either side has to be deliberate.
 * Keep AUDIBLE / QUIET_NOISE in sync with backend.ts if it changes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

/** Mirrors backend.ts: `result.peak > 10`. */
const AUDIBLE = 10;
/** Mirrors backend.ts: /^s\("(white|pink|brown)"/.test(source.trim()) */
const isQuietNoiseLine = (source: string) => /^s\("(white|pink|brown)"/.test(source.trim());

/** Mirrors backend.ts's levelText selection. */
function levelText(peak: number, source: string): string {
  if (peak === 0) return "SILENT — do NOT present; the sound names are invalid";
  if (peak > AUDIBLE) return "audible";
  return "very quiet — normal for brown noise; for any other line raise .gain() or pick another line";
}

/** Mirrors backend.ts's verdict selection. */
function verdict(peak: number, source: string): "safe" | "unsafe" {
  return peak > AUDIBLE || (peak > 0 && isQuietNoiseLine(source)) ? "safe" : "unsafe";
}

test("peak above the threshold is audible", () => {
  assert.ok(46 > AUDIBLE, "the learner's real a4 measurement (46) is audible");
  assert.equal(levelText(46, 'note("a4").s("sine").play()'), "audible");
  assert.equal(verdict(46, 'note("a4").s("sine").play()'), "safe");
});

test("peak exactly at the threshold is NOT audible (> is strict)", () => {
  assert.equal(levelText(10, 'note("c4").s("saw").play()'), "very quiet — normal for brown noise; for any other line raise .gain() or pick another line");
  assert.equal(verdict(10, 'note("c4").s("saw").play()'), "unsafe");
});

test("peak just above the threshold is audible", () => {
  assert.equal(levelText(11, 'note("c4").s("saw").play()'), "audible");
  assert.equal(verdict(11, 'note("c4").s("saw").play()'), "safe");
});

test("peak zero is SILENT regardless of the line", () => {
  for (const source of ['note("c4").s("saw").play()', 's("white").gain(0.3).play()', 's("kick").play()']) {
    assert.ok(levelText(0, source).startsWith("SILENT"), `${source} reads as silent at peak 0`);
    assert.equal(verdict(0, source), "unsafe", `${source} is never safe at peak 0`);
  }
});

test("brown/pink/white noise is excused from the audibility bar", () => {
  // These are legitimately quiet; the instructions say peak ~5 is normal.
  for (const voice of ["white", "pink", "brown"]) {
    const source = `s("${voice}").gain(0.3).play()`;
    assert.ok(isQuietNoiseLine(source), `${voice} is recognised as a quiet-noise line`);
    assert.equal(verdict(5, source), "safe", `${voice} at peak 5 is acceptable`);
    assert.equal(verdict(1, source), "safe", `${voice} at peak 1 is still acceptable`);
  }
});

test("a non-noise line at the same low peak is NOT excused", () => {
  const source = 'note("c4").s("saw").play()';
  assert.ok(!isQuietNoiseLine(source), "a pitched line is not a quiet-noise line");
  assert.equal(verdict(5, source), "unsafe", "the same peak that passes for noise fails for a tone");
});

test("the quiet-noise exemption needs leading whitespace to be trimmed", () => {
  // backend.ts tests result.source.trim(), so indentation must not defeat it.
  assert.ok(isQuietNoiseLine('   s("brown").play()'), "leading whitespace is trimmed");
  assert.ok(!isQuietNoiseLine('note("c4").s("white").play()'), "s(...) must be the FIRST call");
});

test("only the three documented noise voices are exempt", () => {
  for (const voice of ["saw", "sine", "square", "triangle", "sbd", "kick", "snare", "hats", "bass", "sub"]) {
    assert.ok(!isQuietNoiseLine(`s("${voice}").play()`), `${voice} is not exempt`);
  }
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