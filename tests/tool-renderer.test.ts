/**
 * strudel_play tool-renderer contract, tested against the REAL built bundle.
 *
 * The bug this pins: the backend returns BOTH a readable verification string
 * (content[0].text) and structured details. The host's generic trace used to
 * show only the details, i.e. a raw JSON dump like
 *   {"played":true,"source":"...","peak":46,"freq":440,...}
 * The plugin now registers a tool renderer that presents the text instead.
 *
 * This imports dist/main.js directly, so it verifies the shipped artifact,
 * not a re-implementation. Requires `npm run build` first.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;

/* ------------------------------------------------------------------ */
/* Minimal DOM + Web Audio stand-ins                                   */
/* ------------------------------------------------------------------ */

const makeEl = (tag: string) => {
  const children: any[] = [];
  const el: {
    tagName: string; className: string; textContent: string;
    children: any[]; append(...k: any[]): void; remove(): void;
    innerHTML: string;
  } = {
    tagName: tag,
    className: "",
    textContent: "",
    children,
    append(...kids: any[]) {
      children.push(...kids);
    },
    remove() {},
    // The real renderer clears itself with `container.innerHTML = ""`, so the
    // stub has to actually drop children or the cleanup assertion is meaningless.
    set innerHTML(v: string) {
      if (v === "") children.length = 0;
    },
    get innerHTML() {
      return "";
    },
  };
  return el;
};

globalThis.document = {
  createElement: (tag: string) => makeEl(tag),
  getElementById: () => null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
  body: { clientHeight: 0 },
} as unknown as Document;
globalThis.window = globalThis as unknown as Window & typeof globalThis;
(globalThis as any).addEventListener = () => undefined;
(globalThis as any).removeEventListener = () => undefined;
(globalThis as any).dispatchEvent = () => true;

// Strudel's core does instanceof checks at import time. The renderer path
// never touches audio, so inert stubs are enough.
class AudioNodeStub {
  connect() {}
  disconnect() {}
}
for (const name of [
  "AudioNode", "AudioBuffer", "AudioBufferSourceNode", "AudioDestinationNode",
  "AudioListener", "AudioScheduledSourceNode", "AnalyserNode", "BiquadFilterNode",
  "ChannelMergerNode", "ChannelSplitterNode", "ConstantSourceNode", "ConvolverNode",
  "DelayNode", "DynamicsCompressorNode", "GainNode", "MediaElementAudioSourceNode",
  "MediaStreamAudioDestinationNode", "MediaStreamAudioSourceNode", "MediaStreamTrackAudioSourceNode",
  "OscillatorNode", "PannerNode", "PeriodicWave", "ScriptProcessorNode",
  "StereoPannerNode", "WaveShaperNode", "AudioWorkletNode", "AudioWorkletGlobalScope",
  "BaseAudioContext",
]) {
  if ((globalThis as any)[name] === undefined) (globalThis as any)[name] = class extends AudioNodeStub {};
}
class AudioParamStub {
  value = 0;
  setValueAtTime() { return this; }
  linearRampToValueAtTime() { return this; }
  exponentialRampToValueAtTime() { return this; }
  setTargetAtTime() { return this; }
  cancelScheduledValues() { return this; }
}
(globalThis as any).AudioParam = AudioParamStub;
class AudioContextStub {
  sampleRate = 44100;
  currentTime = 0;
  state = "running";
  destination = new AudioNodeStub();
  audioWorklet = { addModule: async () => undefined };
  createAnalyser() { return new AudioNodeStub(); }
  createGain() { return new AudioNodeStub(); }
  createOscillator() { return new AudioNodeStub(); }
  createBufferSource() { return new AudioNodeStub(); }
  createBiquadFilter() { return new AudioNodeStub(); }
  createDynamicsCompressor() { return new AudioNodeStub(); }
  createStereoPanner() { return new AudioNodeStub(); }
  createDelay() { return new AudioNodeStub(); }
  createConvolver() { return new AudioNodeStub(); }
  createWaveShaper() { return new AudioNodeStub(); }
  createChannelMerger() { return new AudioNodeStub(); }
  createChannelSplitter() { return new AudioNodeStub(); }
  createConstantSource() { return new AudioNodeStub(); }
  createPeriodicWave() { return new AudioNodeStub(); }
  createMediaElementSource() { return new AudioNodeStub(); }
  decodeAudioData() { return Promise.resolve(new AudioNodeStub()); }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}
(globalThis as any).AudioContext = AudioContextStub;
(globalThis as any).OfflineAudioContext = AudioContextStub;
(globalThis as any).AudioWorklet = class {
  addModule() { return Promise.resolve(); }
};

/* ------------------------------------------------------------------ */
/* Activate the real bundle                                            */
/* ------------------------------------------------------------------ */

const captured = {
  toolRenderers: [] as any[],
  codeBlocks: [] as any[],
  interceptors: [] as any[],
};

const ctx = {
  manifest: { id: "strudel", name: "Strudel", version: "0.1.0" },
  signal: new AbortController().signal,
  registerSubmissionInterceptor(def: any) {
    captured.interceptors.push(def);
    return () => undefined;
  },
  registerCodeBlock(renderer: any) {
    captured.codeBlocks.push(renderer);
    return () => undefined;
  },
  registerToolRenderer(renderer: any) {
    captured.toolRenderers.push(renderer);
    return () => undefined;
  },
  cleanup: () => undefined,
  call: async () => {
    throw new Error("not used");
  },
  documents: {
    toMarkdown: async () => {
      throw new Error("not used");
    },
  },
  onNotification: () => () => undefined,
  onAppEvent: () => () => undefined,
  onResync: () => () => undefined,
  app: { pathname: () => "/", openHome() {}, openSession() {}, openView() {}, openSettings() {} },
  ui: {},
} as any;

const bundlePath = `${ROOT}dist/main.js`;
if (!fs.existsSync(bundlePath)) {
  throw new Error(`dist/main.js missing — run \`npm run build\` first (${bundlePath})`);
}

let activated = false;
let activateError: string | null = null;
try {
  const mod = await import(new URL(`file://${bundlePath}`).href);
  await mod.activate(ctx);
  activated = true;
} catch (e) {
  activateError = String(e);
}

const renderer = captured.toolRenderers.find((r) => r.toolName === "strudel_play");

/** The real stored result shape: readable text AND structured details. */
const realResult = {
  content: [
    {
      type: "text",
      text:
        'Verified in a headless browser (the learner does NOT hear this): note("a4").s("sine").play()\n' +
        "Level: peak 46 (audible).\n" +
        "Pitch: lowest 440 Hz, peaks [440]. Expected: c2\u224865, c3\u2248131, c4\u2248262, e4\u2248330, a4=440 Hz.\n" +
        "Safe to present; invite the learner to press the block's Play button. Duration 2325 ms.",
    },
  ],
  details: { played: true, source: 'note("a4").s("sine").play()', peak: 46, freq: 440, freqs: [440], durationMs: 2325 },
  isError: false,
};

const mount = (state: string, extra: Record<string, unknown> = {}) => {
  const container = makeEl("div");
  const cleanup = renderer!.mount(container, {
    toolName: "strudel_play",
    toolCallId: "call_test",
    input: { code: 'note("a4").s("sine").play()' },
    state,
    signal: new AbortController().signal,
    ...extra,
  });
  return { container, cleanup };
};

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test("the built bundle activates and registers a strudel_play renderer", () => {
  assert.equal(activateError, null, `activate() failed: ${activateError}`);
  assert.ok(activated, "activate() returned");
  assert.ok(captured.toolRenderers.length >= 1, "a tool renderer was registered");
  assert.ok(renderer, "the renderer is for strudel_play specifically");
});

test("the built bundle registers the strudel code block", () => {
  const block = captured.codeBlocks.find((b) => b.language === "strudel");
  assert.ok(block, 'a ```strudel code block renderer was registered');
  assert.equal(typeof block.mount, "function");
});

test("a completed result shows the readable text, not a JSON dump", () => {
  const { container, cleanup } = mount("output-available", { result: realResult });
  const pres = container.children.filter((c) => c.tagName === "pre");
  assert.equal(pres.length, 1, "exactly one <pre> holds the verification");
  const text = pres[0].textContent;
  assert.ok(text.includes("Verified in a headless browser"), "shows the verification line");
  assert.ok(text.includes("peak 46"), "shows the measured level");
  assert.ok(text.includes("440 Hz"), "shows the detected pitch");
  // The whole point of the fix: no structured-details dump.
  assert.ok(!text.includes('"played"'), "must not contain the raw JSON keys");
  assert.ok(!text.includes("{"), "must not contain a JSON object");
  assert.equal(typeof cleanup, "function", "returns a cleanup function");
  cleanup();
});

test("cleanup empties the container", () => {
  const { container, cleanup } = mount("output-available", { result: realResult });
  assert.ok(container.children.length > 0, "mounted something");
  cleanup();
  assert.equal(container.children.length, 0, "cleanup empties it");
});

test("an error result shows readable error text, never a dump", () => {
  const { container } = mount("output-error", { errorText: "Strudel eval error: unknown sound" });
  const text = container.children.map((c) => c.textContent).join("\n");
  assert.ok(text.includes("unknown sound"), "surfaces the error");
  assert.ok(!text.includes("{"), "no JSON dump in the error path either");
});

test("output-error without errorText still renders something readable", () => {
  const { container } = mount("output-error", {});
  const text = container.children.map((c) => c.textContent).join("\n");
  assert.ok(text.length > 0, "renders a fallback message rather than nothing");
});

test("a still-running state renders nothing (host's generic card takes over)", () => {
  const { container } = mount("input-available", {});
  assert.equal(container.children.length, 0, "must not fabricate a payload while running");
});

test("output-available with no result renders nothing", () => {
  const { container } = mount("output-available", {});
  assert.equal(container.children.length, 0, "no result means no invented output");
});

test("a result whose content is not text falls through instead of crashing", () => {
  const nonText = {
    content: [{ type: "image", data: "..." }],
    details: { played: true },
  };
  const { container } = mount("output-available", { result: nonText });
  assert.equal(container.children.length, 0, "non-text content is left to the host");
});

test("a result with an empty content array does not crash", () => {
  const { container } = mount("output-available", { result: { content: [], details: {} } });
  assert.equal(container.children.length, 0, "empty content falls through safely");
});