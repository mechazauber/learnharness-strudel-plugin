// R7 proof: the REAL built frontend bundle registers a strudel_play tool
// renderer and presents the backend's readable verification text instead of
// the raw JSON details dump. Imports the actual dist/main.js (file URL) with
// a DOM stand-in. Usage: node tests/tool-renderer.mjs
import fs from "node:fs";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;

// Minimal DOM stand-in sufficient for the tool renderer (no audio path).
function makeDom() {
  const elements = [];
  function makeEl(tag) {
    const el = {
      tagName: tag, className: "", textContent: "", children: [],
      append(...kids) { this.children.push(...kids); },
      remove() {},
      set innerHTML(v) { if (v === "") this.children.length = 0; },
      get innerHTML() { return ""; },
    };
    elements.push(el);
    return el;
  }
  return { makeEl, elements };
}

const dom = makeDom();
globalThis.document = {
  createElement: (tag) => dom.makeEl(tag),
  getElementById: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  body: { clientHeight: 0 },
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = () => true;

// Web Audio API stubs: Strudel's core does instanceof checks (e.g. AudioNode)
// at import/activation time. The tool-renderer path never touches audio.
class AudioNodeStub { constructor() {} connect() {} disconnect() {} }
for (const name of [
  "AudioNode", "AudioParam", "AudioBuffer", "AudioBufferSourceNode", "AudioDestinationNode",
  "AudioListener", "AudioScheduledSourceNode", "AnalyserNode", "BiquadFilterNode",
  "ChannelMergerNode", "ChannelSplitterNode", "ConstantSourceNode", "ConvolverNode",
  "DelayNode", "DynamicsCompressorNode", "GainNode", "MediaElementAudioSourceNode",
  "MediaStreamAudioDestinationNode", "MediaStreamAudioSourceNode", "MediaStreamTrackAudioSourceNode",
  "OscillatorNode", "PannerNode", "PeriodicWave", "ScriptProcessorNode", "StereoPannerNode",
  "WaveShaperNode", "AudioWorkletNode", "AudioWorkletGlobalScope", "BaseAudioContext",
]) {
  if (globalThis[name] === undefined) globalThis[name] = class extends AudioNodeStub {};
}
class AudioParamStub { constructor() { this.value = 0; } setValueAtTime() { return this; } linearRampToValueAtTime() { return this; } exponentialRampToValueAtTime() { return this; } setTargetAtTime() { return this; } cancelScheduledValues() { return this; } }
if (globalThis.AudioParam === undefined) globalThis.AudioParam = AudioParamStub;
class AudioContextStub {
  constructor() {
    this.sampleRate = 44100; this.currentTime = 0; this.state = "running";
    this.destination = new AudioNodeStub();
    this.audioWorklet = { addModule: async () => {} };
  }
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
if (globalThis.AudioContext === undefined) globalThis.AudioContext = AudioContextStub;
if (globalThis.OfflineAudioContext === undefined) globalThis.OfflineAudioContext = AudioContextStub;
if (globalThis.AudioWorklet === undefined) globalThis.AudioWorklet = class { addModule() { return Promise.resolve(); } };

// Capture registrations exactly like the host's plugin-manager does.
const captured = { toolRenderers: [], codeBlocks: [], interceptors: [], cleanup: [] };
const ctx = {
  manifest: { id: "strudel", name: "Strudel", version: "0.1.0" },
  signal: new AbortController().signal,
  registerSubmissionInterceptor(def) { captured.interceptors.push(def); return () => {}; },
  registerCodeBlock(renderer) { captured.codeBlocks.push(renderer); return () => {}; },
  registerToolRenderer(renderer) { captured.toolRenderers.push(renderer); return () => {}; },
  cleanup(fn) { captured.cleanup.push(fn); },
  call: async () => { throw new Error("not used"); },
  documents: { toMarkdown: async () => { throw new Error("not used"); } },
  onNotification: () => () => {},
  onAppEvent: () => () => {},
  onResync: () => () => {},
  app: { pathname: () => "/", openHome() {}, openSession() {}, openView() {}, openSettings() {} },
  ui: {},
};

// Import the REAL bundle. If activation fails, print the cause and exit 1.
const mainUrl = new URL(`file://${ROOT}dist/main.js`);
let activateError = null;
try {
  const mod = await import(mainUrl.href);
  await mod.activate(ctx);
} catch (e) {
  activateError = String(e);
}
if (activateError) {
  console.error("ACTIVATE_FAILED:", activateError.slice(0, 500));
  process.exit(1);
}

assert.ok(captured.toolRenderers.length >= 1, "expected a tool renderer registration");
const reg = captured.toolRenderers.find(r => r.toolName === "strudel_play");
assert.ok(reg, "expected a strudel_play tool renderer");

// Mount against the REAL stored result shape from the learner's chat:
// content[0].text = readable verification, details = structured JSON.
const container = dom.makeEl("div");
const realResult = {
  content: [{ type: "text", text: "Verified in a headless browser (the learner does NOT hear this): note(\"a4\").s(\"sine\").play()\nLevel: peak 46 (audible).\nPitch: lowest 440 Hz, peaks [440]. Expected: c2≈65, c3≈131, c4≈262, e4≈330, a4=440 Hz — a single note should match the note you wrote; a melody should show one of its notes (usually the first). If the pitch is ≈65 when you meant another note, the note was not applied.\nSafe to present; invite the learner to press the block's Play button. Duration 2325 ms." }],
  details: { played: true, source: "note(\"a4\").s(\"sine\").play()", peak: 46, freq: 440, freqs: [440], durationMs: 2325 },
  isError: false,
};
const cleanup = reg.mount(container, {
  toolName: "strudel_play", toolCallId: "call_test", input: { code: "note(\"a4\").s(\"sine\").play()" },
  state: "output-available", output: realResult.details, result: realResult, signal: new AbortController().signal,
});

const pres = container.children.filter(c => c.tagName === "pre");
assert.equal(pres.length, 1, "expected exactly one <pre> with the verification text");
assert.ok(pres[0].textContent.includes("Verified in a headless browser"), "expected readable verification text");
assert.ok(pres[0].textContent.includes("peak 46"), "expected the level line");
assert.ok(!pres[0].textContent.includes("\"played\""), "must NOT contain raw JSON details");
assert.ok(!pres[0].textContent.includes("{"), "must NOT contain a JSON object dump");
assert.equal(typeof cleanup, "function", "expected a cleanup function");
cleanup();
assert.equal(container.children.length, 0, "cleanup must empty the container");

// Error state renders the error text, never a JSON dump.
const errContainer = dom.makeEl("div");
reg.mount(errContainer, {
  toolName: "strudel_play", toolCallId: "call_test2", input: { code: "bad(" },
  state: "output-error", errorText: "Strudel eval error: unknown sound", result: undefined, signal: new AbortController().signal,
});
assert.ok(errContainer.children.some(c => c.textContent.includes("unknown sound")), "expected readable error text");

// Missing result: no fabricated payload; host's generic card takes over.
const emptyContainer = dom.makeEl("div");
reg.mount(emptyContainer, {
  toolName: "strudel_play", toolCallId: "call_test3", input: {}, state: "input-available", signal: new AbortController().signal,
});
assert.equal(emptyContainer.children.length, 0, "missing result must not fabricate anything");

console.log("TOOL_RENDERER_OK: strudel_play renderer registered; readable text presented; no JSON dump; error + empty states safe");