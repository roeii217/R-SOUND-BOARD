/* Decoding, waveform peaks, WAV encoding (trim + normalize) and built-in starter sounds. */

let decodeCtx: AudioContext | null = null;

type AudioContextCtor = typeof AudioContext;

export function getAudioContextCtor(): AudioContextCtor {
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  const C = w.AudioContext ?? w.webkitAudioContext;
  if (!C) throw new Error('Web Audio is not supported in this browser.');
  return C;
}

/** One shared context used only for decoding. Decoding works while it is suspended. */
export function getDecodeContext(): AudioContext {
  if (!decodeCtx || decodeCtx.state === 'closed') {
    decodeCtx = new (getAudioContextCtor())();
  }
  return decodeCtx;
}

/**
 * decodeAudioData detaches its input, so by default it gets a copy. Pass copy=false
 * for very large buffers (video files) to avoid doubling memory use.
 */
export async function decodeArrayBuffer(data: ArrayBuffer, copy = true): Promise<AudioBuffer> {
  return getDecodeContext().decodeAudioData(copy ? data.slice(0) : data);
}

export async function decodeBlob(blob: Blob): Promise<AudioBuffer> {
  return decodeArrayBuffer(await blob.arrayBuffer(), false);
}

export function waveformPeaks(buffer: AudioBuffer, buckets: number): Float32Array {
  const peaks = new Float32Array(buckets);
  const ch = buffer.getChannelData(0);
  const other = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const step = Math.max(1, Math.floor(ch.length / buckets));
  for (let i = 0; i < buckets; i++) {
    let max = 0;
    const from = i * step;
    const to = Math.min(ch.length, from + step);
    for (let j = from; j < to; j += Math.max(1, Math.floor(step / 64))) {
      const v = Math.abs(ch[j]);
      if (v > max) max = v;
      if (other) {
        const w = Math.abs(other[j]);
        if (w > max) max = w;
      }
    }
    peaks[i] = max;
  }
  return peaks;
}

/** Encode a slice of an AudioBuffer as 16 bit PCM WAV (mono or stereo). */
export function encodeWav(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  normalize: boolean,
  channels?: 1 | 2,
): Blob {
  const sr = buffer.sampleRate;
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const s1 = Math.min(buffer.length, Math.ceil(endSec * sr));
  const len = Math.max(1, s1 - s0);
  const chs = Math.min(channels ?? 2, buffer.numberOfChannels, 2);
  const data: Float32Array[] = [];
  if (channels === 1 && buffer.numberOfChannels > 1) {
    const l = buffer.getChannelData(0);
    const r = buffer.getChannelData(1);
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) mono[i] = (l[s0 + i] + r[s0 + i]) / 2;
    data.push(mono);
  } else {
    for (let c = 0; c < chs; c++) data.push(buffer.getChannelData(c).subarray(s0, s0 + len));
  }

  let gain = 1;
  if (normalize) {
    let peak = 0;
    for (const d of data) for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    if (peak > 0.0001) gain = 0.97 / peak;
  }

  const outChs = data.length;
  const bytesPerSample = 2;
  const dataSize = len * outChs * bytesPerSample;
  const view = new DataView(new ArrayBuffer(44 + dataSize));
  const writeStr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, outChs, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * outChs * bytesPerSample, true);
  view.setUint16(32, outChs * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let o = 44;
  // 3 ms fade in/out so trimmed edges never click
  const fade = Math.min(Math.floor(sr * 0.003), Math.floor(len / 2));
  for (let i = 0; i < len; i++) {
    let f = 1;
    if (i < fade) f = i / fade;
    else if (i > len - fade) f = (len - i) / fade;
    for (let c = 0; c < outChs; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i] * gain * f));
      view.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/* ---------------------------------------------------------------------------
 * Starter sounds, synthesized in the browser so a new room is usable instantly.
 * ------------------------------------------------------------------------- */

export interface StarterSound {
  name: string;
  emoji: string;
  color: string;
  blob: Blob;
  durationMs: number;
}

type Recipe = {
  name: string;
  emoji: string;
  color: string;
  dur: number;
  build: (ctx: OfflineAudioContext, dur: number) => void;
};

const SR = 44100;

function env(ctx: OfflineAudioContext, peak: number, attack: number, dur: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(peak, attack);
  g.gain.exponentialRampToValueAtTime(0.0001, dur);
  g.connect(ctx.destination);
  return g;
}

const RECIPES: Recipe[] = [
  {
    name: 'Ding', emoji: '🔔', color: '#facc15', dur: 1.4,
    build: (ctx, dur) => {
      const g = env(ctx, 0.6, 0.005, dur);
      for (const [f, a] of [[880, 1], [1760, 0.35], [2640, 0.15]] as const) {
        const o = ctx.createOscillator();
        const og = ctx.createGain();
        og.gain.value = a;
        o.frequency.value = f;
        o.connect(og).connect(g);
        o.start(0);
        o.stop(dur);
      }
    },
  },
  {
    name: 'Buzzer', emoji: '🚨', color: '#f87171', dur: 0.8,
    build: (ctx, dur) => {
      const g = env(ctx, 0.35, 0.01, dur);
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = 140;
      o.connect(g);
      o.start(0);
      o.stop(dur);
    },
  },
  {
    name: 'Laser', emoji: '🔫', color: '#38bdf8', dur: 0.5,
    build: (ctx, dur) => {
      const g = env(ctx, 0.4, 0.004, dur);
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(2000, 0);
      o.frequency.exponentialRampToValueAtTime(120, 0.4);
      o.connect(g);
      o.start(0);
      o.stop(dur);
    },
  },
  {
    name: 'Kick', emoji: '🥁', color: '#fb923c', dur: 0.6,
    build: (ctx, dur) => {
      const g = env(ctx, 0.9, 0.003, dur);
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(160, 0);
      o.frequency.exponentialRampToValueAtTime(42, 0.25);
      o.connect(g);
      o.start(0);
      o.stop(dur);
    },
  },
  {
    name: 'Snare', emoji: '🪘', color: '#c084fc', dur: 0.4,
    build: (ctx, dur) => {
      const g = env(ctx, 0.5, 0.002, dur);
      const buf = ctx.createBuffer(1, Math.floor(SR * dur), SR);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1500;
      src.connect(hp).connect(g);
      src.start(0);
    },
  },
  {
    name: 'Rise', emoji: '🚀', color: '#2dd4bf', dur: 1.6,
    build: (ctx, dur) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, 0);
      g.gain.exponentialRampToValueAtTime(0.4, dur * 0.85);
      g.gain.exponentialRampToValueAtTime(0.0001, dur);
      g.connect(ctx.destination);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(200, 0);
      f.frequency.exponentialRampToValueAtTime(5000, dur * 0.9);
      f.connect(g);
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(110, 0);
      o.frequency.exponentialRampToValueAtTime(440, dur);
      o.connect(f);
      o.start(0);
      o.stop(dur);
    },
  },
  {
    name: 'Coin', emoji: '🪙', color: '#4ade80', dur: 0.7,
    build: (ctx, dur) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.3, 0);
      g.gain.setValueAtTime(0.3, 0.09);
      g.gain.exponentialRampToValueAtTime(0.0001, dur);
      g.connect(ctx.destination);
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.setValueAtTime(988, 0);
      o.frequency.setValueAtTime(1319, 0.09);
      o.connect(g);
      o.start(0);
      o.stop(dur);
    },
  },
];

export async function generateStarterSounds(): Promise<StarterSound[]> {
  const out: StarterSound[] = [];
  for (const r of RECIPES) {
    const ctx = new OfflineAudioContext(1, Math.floor(SR * r.dur), SR);
    r.build(ctx, r.dur);
    const buffer = await ctx.startRendering();
    out.push({
      name: r.name,
      emoji: r.emoji,
      color: r.color,
      blob: encodeWav(buffer, 0, buffer.duration, false),
      durationMs: Math.round(buffer.duration * 1000),
    });
  }
  return out;
}
