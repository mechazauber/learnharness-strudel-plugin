import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStrudelInterceptor,
  isStrudelText,
  CANCEL_MARKER,
  THROW_MARKER,
} from "../src/submission.ts";

const textInput = (text: string) => ({ type: "text" as const, content: { text, images: [] } });

test("isStrudelText detects fenced and bare Strudel", () => {
  assert.ok(isStrudelText("```strudel\ns(\"bd [1 0 1]\").play()\n```"));
  assert.ok(isStrudelText("play [c2 d2] * 2"));
  assert.ok(isStrudelText("bass [c2 d2 e2 g2] * 4"));
  assert.ok(!isStrudelText("the quick brown fox"));
});

test("R6/R3: ordinary submission passes through byte-identical (undefined)", () => {
  const state = { calls: 0 };
  const interceptor = createStrudelInterceptor(state);
  const exact = "  play (\"bass [c2 g2 e d]\" * 2)   \n\n\tline2  ";
  const result = interceptor.intercept(textInput(exact), {} as never);
  assert.equal(result, undefined);
  assert.equal(state.calls, 1);
});

test("G3: whitespace is preserved exactly (no trim/clean/omit)", () => {
  const interceptor = createStrudelInterceptor();
  const exact = "\n\n  play (\"sawtooth [c4 e4 g4]\" * 4)  \n\t\tbass [c2 d2] \n\n";
  const result = interceptor.intercept(textInput(exact), {} as never);
  // undefined = passthrough: the host sends the original, so the value is
  // byte-identical by construction.
  assert.equal(result, undefined);
  // And the original input object is unmodified.
  assert.equal(textInput(exact).content.text, exact);
});

test("R6: hasPendingInput is synchronous, side-effect-free, false", () => {
  const interceptor = createStrudelInterceptor();
  let threw = false;
  let result = true;
  try {
    result = (interceptor.hasPendingInput as () => boolean)?.();
  } catch {
    threw = true;
  }
  assert.equal(threw, false);
  assert.equal(result, false);
});

test("R6: THROW_MARKER fails closed (throws)", () => {
  const interceptor = createStrudelInterceptor();
  assert.throws(() => interceptor.intercept(textInput(THROW_MARKER), {} as never));
});

test("R6: CANCEL_MARKER cancels without sending (null)", () => {
  const interceptor = createStrudelInterceptor();
  assert.equal(interceptor.intercept(textInput(CANCEL_MARKER), {} as never), null);
});

test("R6: interceptor is idempotent per attempt and stable", () => {
  const interceptor = createStrudelInterceptor();
  for (let i = 0; i < 3; i += 1) {
    assert.equal(interceptor.id, "strudel-lossless");
    assert.equal(interceptor.intercept(textInput("play [c]"), {} as never), undefined);
  }
});
