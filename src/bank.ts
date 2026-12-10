/**
 * Strudel bank: offline, fully synthesized drum and bass voices.
 *
 * Registered through the engine's own public `registerSound` API — the same
 * path the built-in voices (saw, sine, sbd, white, ...) take. No audio
 * assets, no sample licensing, fully offline.
 *
 * Voices:
 *  - kick  : 808-style sine drop (160 Hz -> 42 Hz) with a short transient
 *  - snare : high-passed noise burst plus a short 190 Hz body
 *  - hats  : short high-passed noise tick (closed hi-hat)
 *  - bass  : note-aware sawtooth pluck with a low-pass envelope
 *  - sub   : note-aware sine with a slight downward pitch glide
 *
 * The note-aware voices read the step's note from the pattern (golden form:
 * note("c2 e2").s("bass").play()); a missing or invalid note falls back to
 * c2 (~65 Hz). Drums ignore notes.
 */

export interface BankValue {
  s?: string;
  note?: unknown;
  freq?: unknown;
  n?: unknown;
  duration?: unknown;
  clip?: unknown;
  attack?: unknown;
  decay?: unknown;
  sustain?: unknown;
  release?: unknown;
}

export interface BankVoiceResult {
  node: AudioNode;
  stop?: (endTime: number) => void;
}

export type BankTrigger = (t: number, value: BankValue, onended: () => void) => BankVoiceResult;

/**
 * Minimal slice of the @strudel/web namespace the bank needs — the same
 * public helpers the engine uses to register its built-in voices. The
 * frontend passes the real module; the backend passes the blob-imported
 * namespace (identical exports).
 */
export interface BankEngine {
  registerSound(name: string, onTrigger: BankTrigger, data?: Record<string, unknown>): void;
  getAudioContext(): AudioContext;
  getFrequencyFromValue(value: { note?: unknown; freq?: unknown }, defaultNote?: number): number;
  getADSRValues(
    params: Array<number | undefined>,
    curve: string,
    defaults: [number, number, number, number],
  ): [number, number, number, number];
  getParamADSR(
    param: AudioParam,
    attack: number,
    decay: number,
    sustain: number,
    release: number,
    min: number,
    max: number,
    begin: number,
    end: number,
    curve: string,
  ): void;
  webAudioTimeout(ctx: AudioContext, onComplete: () => void, startTime: number, stopTime: number): unknown;
  gainNode(value: number): GainNode;
}

function midiHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function toNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function noteFreq(strudel: BankEngine, value: BankValue, defaultMidi: number): number {
  const freq = toNumber(value.freq);
  if (freq !== undefined && freq > 20 && freq < 20000) return freq;
  const note = value.note;
  if ((typeof note === "string" && note.length > 0) || (typeof note === "number" && Number.isFinite(note))) {
    const f = strudel.getFrequencyFromValue({ note }, defaultMidi);
    if (Number.isFinite(f) && f > 20 && f < 20000) return f;
  }
  return midiHz(defaultMidi);
}

const noiseCache = new WeakMap<AudioContext, AudioBuffer>();
function whiteNoise(ctx: AudioContext): AudioBuffer {
  let buffer = noiseCache.get(ctx);
  if (!buffer) {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.35));
    buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseCache.set(ctx, buffer);
  }
  return buffer;
}

/**
 * Wire the voice's output node, schedule its self-cleanup slightly after the
 * last source stops, and expose stop() so the engine's polyphony eviction can
 * cut the voice short (it ramps node.gain to 0 and calls stop(when)).
 */
function finishVoice(
  strudel: BankEngine,
  ctx: AudioContext,
  out: GainNode,
  t: number,
  end: number,
  onended: () => void,
  sources: Array<{ stop(time: number): void }>,
): BankVoiceResult {
  strudel.webAudioTimeout(ctx, () => {
    try {
      out.disconnect();
    } catch {
      // already disconnected
    }
    onended();
  }, t, end + 0.05);
  return {
    node: out,
    stop: (endTime: number) => {
      for (const source of sources) {
        try {
          source.stop(endTime);
        } catch {
          // already stopped
        }
      }
    },
  };
}

function stepDuration(value: BankValue, fallback: number): number {
  const duration = toNumber(value.duration);
  return duration !== undefined && duration > 0 ? duration : fallback;
}

function registerKick(strudel: BankEngine): void {
  strudel.registerSound(
    "kick",
    (t, _value, onended) => {
      const ctx = strudel.getAudioContext();
      const end = t + 0.45;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(160, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.08);
      const body = strudel.gainNode(1);
      body.gain.setValueAtTime(0.9, t);
      body.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
      const click = ctx.createOscillator();
      click.type = "square";
      click.frequency.setValueAtTime(900, t);
      const clickGain = strudel.gainNode(1);
      clickGain.gain.setValueAtTime(0.2, t);
      clickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.02);
      osc.start(t);
      osc.stop(end);
      click.start(t);
      click.stop(t + 0.03);
      const out = strudel.gainNode(1);
      osc.connect(body).connect(out);
      click.connect(clickGain).connect(out);
      return finishVoice(strudel, ctx, out, t, end, onended, [osc, click]);
    },
    { type: "synth" },
  );
}

function registerSnare(strudel: BankEngine): void {
  strudel.registerSound(
    "snare",
    (t, _value, onended) => {
      const ctx = strudel.getAudioContext();
      const end = t + 0.25;
      const noise = ctx.createBufferSource();
      noise.buffer = whiteNoise(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1600;
      hp.Q.value = 0.7;
      const noiseGain = strudel.gainNode(1);
      noiseGain.gain.setValueAtTime(0.7, t);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      const body = ctx.createOscillator();
      body.type = "triangle";
      body.frequency.value = 190;
      const bodyGain = strudel.gainNode(1);
      bodyGain.gain.setValueAtTime(0.5, t);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      noise.start(t);
      noise.stop(t + 0.2);
      body.start(t);
      body.stop(t + 0.09);
      const out = strudel.gainNode(1);
      noise.connect(hp).connect(noiseGain).connect(out);
      body.connect(bodyGain).connect(out);
      return finishVoice(strudel, ctx, out, t, end, onended, [noise, body]);
    },
    { type: "synth" },
  );
}

function registerHats(strudel: BankEngine): void {
  strudel.registerSound(
    "hats",
    (t, _value, onended) => {
      const ctx = strudel.getAudioContext();
      const end = t + 0.08;
      const noise = ctx.createBufferSource();
      noise.buffer = whiteNoise(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 7500;
      const gain = strudel.gainNode(1);
      gain.gain.setValueAtTime(0.45, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      noise.start(t);
      noise.stop(t + 0.06);
      const out = strudel.gainNode(1);
      noise.connect(hp).connect(gain).connect(out);
      return finishVoice(strudel, ctx, out, t, end, onended, [noise]);
    },
    { type: "synth" },
  );
}

function registerBass(strudel: BankEngine): void {
  strudel.registerSound(
    "bass",
    (t, value, onended) => {
      const ctx = strudel.getAudioContext();
      const freq = noteFreq(strudel, value, 36);
      const duration = stepDuration(value, 0.25);
      const [attack, decay, sustain, release] = strudel.getADSRValues(
        [toNumber(value.attack), toNumber(value.decay), toNumber(value.sustain), toNumber(value.release)],
        "linear",
        [0.002, 0.15, 0.55, 0.08],
      );
      const holdEnd = t + duration;
      const end = holdEnd + release + 0.05;
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = freq;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 2;
      filter.frequency.setValueAtTime(Math.min(freq * 8, 4000), t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(freq * 2, 300), t + Math.min(0.3, duration));
      osc.start(t);
      osc.stop(end);
      const out = strudel.gainNode(1);
      osc.connect(filter).connect(out);
      strudel.getParamADSR(out.gain, attack, decay, sustain, release, 0.001, 0.8, t, holdEnd, "exponential");
      return finishVoice(strudel, ctx, out, t, end, onended, [osc]);
    },
    { type: "synth" },
  );
}

function registerSub(strudel: BankEngine): void {
  strudel.registerSound(
    "sub",
    (t, value, onended) => {
      const ctx = strudel.getAudioContext();
      const freq = noteFreq(strudel, value, 36);
      const duration = stepDuration(value, 0.3);
      const [attack, decay, sustain, release] = strudel.getADSRValues(
        [toNumber(value.attack), toNumber(value.decay), toNumber(value.sustain), toNumber(value.release)],
        "linear",
        [0.004, 0.18, 0.6, 0.1],
      );
      const holdEnd = t + duration;
      const end = holdEnd + release + 0.05;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.detune.setValueAtTime(18, t);
      osc.detune.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.start(t);
      osc.stop(end);
      const out = strudel.gainNode(1);
      osc.connect(out);
      strudel.getParamADSR(out.gain, attack, decay, sustain, release, 0.001, 0.9, t, holdEnd, "exponential");
      return finishVoice(strudel, ctx, out, t, end, onended, [osc]);
    },
    { type: "synth" },
  );
}

let registered = false;

/** Register the offline bank on a Strudel engine (idempotent). */
export function registerBank(strudel: BankEngine): void {
  if (registered) return;
  registered = true;
  registerKick(strudel);
  registerSnare(strudel);
  registerHats(strudel);
  registerBass(strudel);
  registerSub(strudel);
}
