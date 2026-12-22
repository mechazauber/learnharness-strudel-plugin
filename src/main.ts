import type { PluginFrontendContext, PluginToolRenderProps } from "learnharness-plugin-api";
import { registerBank, type BankEngine } from "./bank.ts";
import { createStrudelInterceptor } from "./submission.ts";

/**
 * Strudel plugin (frontend).
 *
 *  - R4: renders every ```strudel fence in agent content (questions AND
 *    answers) as an auditable player: the source is always visible, with a
 *    Play control (no autoplay — audio only starts on the Play gesture,
 *    satisfying the browser autoplay policy), a Stop control, a status
 *    line, and a readable source + error fallback on parse/eval failure.
 *  - Shared engine: every block on the page uses the one Strudel context,
 *    so starting a block supersedes (and re-labels) any block that was
 *    playing; Stop fully silences the shared engine.
 *  - R5/R6: lossless learner-input interceptor (pass-through by
 *    construction; see submission.ts).
 *
 * G2 probe: a diagnostic master-bus tap. We wrap AudioNode.prototype.connect
 * so that any node in Strudel's AudioContext that connects to the context
 * destination is additionally routed through an AnalyserNode. This is safe
 * and scoped: the wrapper (a) only acts on nodes whose target is
 * `node.context.destination`, (b) never mutates the audio path, and
 * (c) is fully try/catch-guarded so it can never break real audio.
 * window.__strudelProbe.sample() reports the max time-domain deviation from
 * 128 (silence is ~0) of the shared graph.
 *
 * Playback uses the official @strudel/web API: initStrudel() at activation,
 * then evaluate(source, true) on the Play gesture (the mousedown triggers
 * Strudel's own initAudioOnFirstClick, registering the inline audio worklet
 * on that same context).
 */

interface StrudelProbe {
  sample(): number;
}

interface CapturedContext {
  context: AudioContext;
  analyser: AnalyserNode;
  data: Uint8Array<ArrayBuffer>;
  tapped: Set<AudioNode>;
  resumed: boolean;
}

declare global {
  interface Window {
    __strudelProbe?: StrudelProbe;
    __strudelCapture?: (ctx: AudioContext) => CapturedContext;
  }
}

type StrudelModule = typeof import("@strudel/web");

let captured: CapturedContext[] = [];
let installed = false;
let activePlayer: { markSuperseded(): void } | null = null;

function getCapture(ctx: AudioContext): CapturedContext {
  let rec = captured.find(c => c.context === ctx);
  if (!rec) {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    const data = new Uint8Array(analyser.frequencyBinCount);
    rec = { context: ctx, analyser, data, tapped: new Set(), resumed: false };
    captured.push(rec);
  }
  return rec;
}

function installTap(): void {
  if (installed) return;
  installed = true;
  // Capture the original method (NOT .bind — binding to the prototype would
  // break `this` on real nodes). We keep the original function reference and
  // always call it with the real `this`.
  type ConnectFn = (target: AudioNode | AudioParam, output?: number, input?: number) => AudioNode;
  const original = (AudioNode.prototype.connect as unknown) as ConnectFn;
  const wrapped: ConnectFn = function (
    this: AudioNode,
    target: AudioNode | AudioParam,
    output?: number,
    input?: number,
  ): AudioNode {
    try {
      const ctx: BaseAudioContext | undefined = (this as AudioNode).context;
      const destCtx = ctx as AudioContext | undefined;
      if (destCtx && target === destCtx.destination && this !== destCtx.destination) {
        const rec = getCapture(destCtx);
        if (!rec.tapped.has(this)) {
          rec.tapped.add(this);
          try {
            // Extra output to our analyser. Original is UNBOUND: we call it
            // with the real `this` so routing stays correct.
            original.call(this, rec.analyser);
          } catch {
            // diagnostic tap must never break audio
          }
        }
      }
    } catch {
      // never let the tap throw
    }
    // Pass through exactly the arguments we received — do NOT forward
    // undefined output/input explicitly: Chrome rejects
    // connect(audioParam, undefined, undefined) ("parameter 1 is not of
    // type 'AudioNode'"), which breaks LFO/envelope connections to
    // AudioParams on the first Play press.
    if (output !== undefined && input !== undefined) {
      return original.call(this, target, output, input);
    }
    return original.call(this, target);
  };
  (AudioNode.prototype as unknown as { connect: ConnectFn }).connect = wrapped;
  window.__strudelProbe = {
    sample() {
      let max = 0;
      for (const rec of captured) {
        rec.analyser.getByteTimeDomainData(rec.data);
        for (let i = 0; i < rec.data.length; i += 1) {
          // Annotated so this is clean under both the plugin tsconfig and the
          // root tsconfig (noUncheckedIndexedAccess makes rec.data[i] possibly
          // undefined there). A missing sample counts as silence (deviation 0).
          const v: number | undefined = rec.data[i];
          const d = v === undefined ? 0 : Math.abs(v - 128);
          if (d > max) max = d;
        }
      }
      return max;
    },
  };
  window.__strudelCapture = getCapture;
}

async function resumeContexts(): Promise<void> {
  // Strudel's default context is created before any user gesture, so it
  // starts suspended. Resume on the Play gesture (a real user activation).
  for (const rec of captured) {
    if (rec.resumed) continue;
    rec.resumed = true;
    if (rec.context.state === "suspended") {
      try {
        await rec.context.resume();
      } catch {
        // ignore
      }
    }
  }
}

async function mountPlayer(
  container: HTMLElement,
  source: string,
  signal: AbortSignal,
  strudel: StrudelModule,
): Promise<() => void> {
  const root = document.createElement("div");
  root.className = "lh-strudel";

  const row = document.createElement("div");
  row.className = "lh-strudel-row";
  const play = document.createElement("button");
  play.className = "lh-strudel-btn";
  play.type = "button";
  play.textContent = "Play";
  const stop = document.createElement("button");
  stop.className = "lh-strudel-btn";
  stop.type = "button";
  stop.textContent = "Stop";
  const status = document.createElement("span");
  status.className = "lh-strudel-status";
  row.append(play, stop, status);
  const srcPre = document.createElement("pre");
  srcPre.className = "lh-strudel-src";
  srcPre.textContent = source;
  root.append(row, srcPre);
  container.append(root);

  let playing = false;

  function setStatus(text: string) {
    status.textContent = text;
  }
  function refreshButtons() {
    play.disabled = playing;
    stop.disabled = !playing;
  }
  // All players share one Strudel context: evaluate() on one block replaces
  // the shared sequence, so a newly started block supersedes the previous
  // one. Supersede is a UI-only relabel (no hush — the new pattern is
  // already the shared engine's).
  const handle = {
    markSuperseded() {
      if (!playing) return;
      playing = false;
      refreshButtons();
      setStatus("superseded by another block");
    },
  };
  refreshButtons();
  function renderFallback(error: unknown) {
    const fallback = document.createElement("div");
    fallback.className = "lh-strudel-fallback";
    const pre = document.createElement("pre");
    pre.textContent = source;
    const message = document.createElement("div");
    message.className = "lh-strudel-error";
    message.textContent = `Strudel did not start: ${error instanceof Error ? error.message : String(error)}`;
    fallback.append(pre, message);
    root.append(fallback);
  }

  play.addEventListener("click", async () => {
    if (playing || signal.aborted) return;
    playing = true;
    setStatus("starting");
    // Strudel logs evaluation errors on a 'strudel.log' CustomEvent rather
    // than throwing; surface them as the readable source+error fallback.
    let evalError: string | null = null;
    const onLog = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; type?: string }>).detail;
      const msg = detail?.message;
      if (!msg) return;
      // Eval-time errors carry type "error"; runtime trigger errors (e.g.
      // an unknown sound name) arrive with NO type at all — catch both,
      // but never the typeless "[eval] code updated" success log.
      const isError = detail?.type === "error" || (detail?.type === undefined && /error/i.test(msg));
      if (isError) evalError = msg.replace(/^\[[\w-]+\] error:\s*/, "");
    };
    document.addEventListener("strudel.log", onLog);
    const clearLog = window.setTimeout(() => document.removeEventListener("strudel.log", onLog), 4000);
    try {
      // Explicit, deterministic init on the real user gesture: resume any
      // suspended context and register the (inline) audio worklet on it.
      // Re-open the context here (not only in activate) so initAudio()
      // registers the worklet on the context that will actually play,
      // regardless of whether initAudioOnFirstClick already fired on the
      // mousedown for this gesture.
      strudel.setAudioContext(new AudioContext());
      await resumeContexts();
      await strudel.initAudio();
      // autoplay=true: the pattern starts now, behind the Play gesture.
      await strudel.evaluate(source, true);
      stop.disabled = false;
      // Give Strudel a beat to report an eval error, then decide.
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (evalError) {
        playing = false;
        refreshButtons();
        setStatus(`error: ${evalError}`);
        renderFallback(new Error(evalError));
      } else {
        const previous = activePlayer;
        activePlayer = handle;
        if (previous && previous !== handle) previous.markSuperseded();
        setStatus("playing");
      }
    } catch (error) {
      playing = false;
      refreshButtons();
      setStatus(`error: ${error instanceof Error ? error.message : String(error)}`);
      renderFallback(error);
    } finally {
      window.clearTimeout(clearLog);
      document.removeEventListener("strudel.log", onLog);
    }
  });

  stop.addEventListener("click", () => {
    if (!playing) return;
    try {
      strudel.hush();
    } catch {
      // hush() is best-effort
    }
    playing = false;
    if (activePlayer === handle) activePlayer = null;
    refreshButtons();
    setStatus("stopped");
  });

  const onAbort = () => {
    try {
      strudel.hush();
    } catch {
      // ignore
    }
    playing = false;
    refreshButtons();
    setStatus("stopped");
  };
  signal.addEventListener("abort", onAbort);

  return () => {
    signal.removeEventListener("abort", onAbort);
    if (activePlayer === handle) activePlayer = null;
    try {
      strudel.hush();
    } catch {
      // ignore
    }
    root.remove();
  };
}

/** The tool's own readable verification text (what the model reads and what
 *  the learner should see), or null when the result carries no text.
 *  Never fabricates a payload: a missing result falls through to the host's
 *  generic trace. */
function resultText(tool: PluginToolRenderProps): string | null {
  const block = tool.result?.content?.[0];
  return block && block.type === "text" ? block.text : null;
}

/** Present the strudel_play verification result as readable prose: the
 *  backend returns BOTH a text verification and structured details; the
 *  generic host trace would show the details as a raw JSON dump, so this
 *  renderer shows the tool's own text instead. Non-text or missing results
 *  keep the host's generic card (never a fabricated JSON block). */
function mountToolResult(container: HTMLElement, tool: PluginToolRenderProps): (() => void) | void {
  if (tool.state === "output-error" || tool.errorText) {
    const pre = document.createElement("pre");
    pre.className = "lh-strudel-tool-error";
    pre.textContent = tool.errorText ?? "strudel_play failed.";
    container.append(pre);
    return () => { container.innerHTML = ""; };
  }
  if (tool.state !== "output-available") return; // running…: host's generic card
  const text = resultText(tool);
  if (text == null) return; // no readable text: host's generic card
  const pre = document.createElement("pre");
  pre.className = "lh-strudel-tool-result";
  pre.textContent = text;
  container.append(pre);
  return () => { container.innerHTML = ""; };
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  const state = { calls: 0 };
  const unregisterInterceptor = ctx.registerSubmissionInterceptor(createStrudelInterceptor(state));
  const strudel = (await import("@strudel/web")) as StrudelModule;
  // Install the diagnostic tap BEFORE Strudel creates/uses its context.
  installTap();
  // Initialise Strudel (registers the inline audio worklet, prebakes synth
  // sounds). This also attaches initAudioOnFirstClick's mousedown listener,
  // so the first Play gesture registers the worklet on the right context.
  await strudel.initStrudel();
  // @strudel/web 1.4: initStrudel's webaudioRepl calls
  // setAudioContext(getAudioContext()), which closes the context it just
  // got — so the first-click initAudio would resume a closed context.
  // Re-open a fresh context; the first Play gesture then resumes it.
  strudel.setAudioContext(new AudioContext());
  // Register the offline synthesized bank (kick, snare, hats, bass, sub)
  // through the engine's own registerSound API (see bank.ts).
  registerBank(strudel as unknown as BankEngine);
  const unregisterCodeBlock = ctx.registerCodeBlock({
    language: "strudel",
    mount(container, block) {
      // Async mount allowed; a failure leaves the host's readable source
      // fallback in place (contract: failed renderers fall back).
      void mountPlayer(container, block.source, block.signal, strudel).catch(error => {
        console.error("strudel renderer mount failed", error);
      });
    },
  });
  // strudel_play returns BOTH readable verification text and structured
  // details. The host's generic trace would render the details as a raw
  // JSON dump, so this tool renderer presents the text instead. Any
  // non-text result falls through to the host's generic card.
  const unregisterToolRenderer = ctx.registerToolRenderer({
    toolName: "strudel_play",
    mount(container, tool) {
      return mountToolResult(container, tool);
    },
  });

  const dispose = () => {
    unregisterInterceptor();
    unregisterCodeBlock();
    unregisterToolRenderer();
    try {
      strudel.hush();
    } catch {
      // ignore
    }
  };
  ctx.cleanup(dispose);
  return dispose;
}
