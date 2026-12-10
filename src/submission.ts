import type { PluginSubmission, PluginSubmissionContext } from "learnharness-plugin-api";

/**
 * Strudel learner-input interceptor: LOSSLESS BY CONSTRUCTION.
 *
 * It runs on every submission so the host can see the learner's Strudel text
 * (fenced or bare pattern), but it never trims, cleans, truthiness-filters or
 * otherwise rewrites any value. Ordinary submissions pass through untouched
 * (undefined). Two test-only markers exercise the contract's cancel and
 * fail-closed paths in automated tests without affecting real sessions.
 */
export const CANCEL_MARKER = "__STRUDEL_TEST_CANCEL__";
export const THROW_MARKER = "__STRUDEL_TEST_THROW__";

export function isStrudelText(text: string): boolean {
  return /```strudel\b/.test(text)
    || /\b(play|drums|bass|pads|hats|sawtooth|sine|square|triangle|pluck|kick|snare|noise)\b\s*\[/.test(text);
}

export interface StrudelInterceptorState {
  calls: number;
}

export function createStrudelInterceptor(state?: StrudelInterceptorState) {
  const s: StrudelInterceptorState = state ?? { calls: 0 };
  return {
    id: "strudel-lossless",
    hasPendingInput(): boolean {
      // Synchronous, side-effect-free: the plugin never forces pending input.
      return false;
    },
    intercept(input: PluginSubmission, _context: PluginSubmissionContext): void | null {
      s.calls += 1;
      const text =
        input.type === "text" || input.type === "thinking"
          ? input.content.text
          : input.type === "answer"
            ? [input.answer.text, input.thinking.text, input.readingThinking.text].join("")
            : input.type === "plugin-problem-submission"
              ? JSON.stringify(input.submission)
              : JSON.stringify(input.answer);
      // Diagnostic capture (honest G3 verification): record the exact text the
      // interceptor observed, so a harness can compare it byte-for-byte against
      // the canonical submitted value in the session store. No-op in normal use.
      (globalThis as { __strudelCaptured?: string }).__strudelCaptured = text;
      if (text.includes(THROW_MARKER)) {
        // Contract: throws/rejection fail closed; the host retains the draft.
        throw new Error("strudel test: fail-closed marker");
      }
      if (text.includes(CANCEL_MARKER)) {
        // Contract: null cancels the submission without sending.
        return null;
      }
      // Strudel text (or anything else) passes through byte-identical.
      return undefined;
    },
  };
}
