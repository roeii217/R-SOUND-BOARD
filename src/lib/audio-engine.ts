import { decodeArrayBuffer, getAudioContextCtor } from './audio-utils';
import { soundUrl } from './supabase';
import { clamp } from './utils';
import type { Sound } from './types';

export type LoadState = 'loading' | 'ready' | 'error';

interface Voice {
  soundId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * Low latency playback on the computer.
 *
 * Every sound is fetched and decoded into an AudioBuffer ahead of time, so a remote
 * "play" only has to start a buffer source. The AudioContext must be unlocked once
 * by a click (unlock()).
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private meterData: Uint8Array<ArrayBuffer> | null = null;
  private buffers = new Map<string, { path: string; buffer: AudioBuffer }>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private loadStates = new Map<string, LoadState>();
  private voices = new Map<string, Voice[]>();
  private counters = new Map<string, number>();
  private listeners = new Set<() => void>();
  private volume = 1;
  private muted = false;
  private version = 0;

  /** true once the context is running and can make sound */
  ready = false;

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  getVersion() {
    return this.version;
  }

  private ensureContext(): AudioContext {
    if (this.ctx && this.ctx.state !== 'closed') return this.ctx;
    const ctx = new (getAudioContextCtor())({ latencyHint: 'interactive' });
    const master = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    master.connect(analyser);
    analyser.connect(ctx.destination);
    this.ctx = ctx;
    this.master = master;
    this.analyser = analyser;
    this.meterData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    this.applyMaster(true);
    ctx.onstatechange = () => {
      const running = ctx.state === 'running';
      if (running !== this.ready) {
        this.ready = running;
        this.emit();
      }
    };
    return ctx;
  }

  /** Call from a user gesture (click / key). */
  async unlock(): Promise<boolean> {
    try {
      const ctx = this.ensureContext();
      if (ctx.state !== 'running') await ctx.resume();
      // A silent sample inside the gesture; Safari needs this to fully unlock.
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, 22050);
      s.connect(ctx.destination);
      s.start(0);
      this.ready = ctx.state === 'running';
    } catch {
      this.ready = false;
    }
    this.emit();
    return this.ready;
  }

  /* ----------------------------- loading ----------------------------- */

  getLoadState(id: string): LoadState | undefined {
    return this.loadStates.get(id);
  }

  loadProgress(sounds: Sound[]): { done: number; total: number; failed: number } {
    let done = 0;
    let failed = 0;
    for (const s of sounds) {
      const st = this.loadStates.get(s.id);
      if (st === 'ready') done++;
      if (st === 'error') failed++;
    }
    return { done, total: sounds.length, failed };
  }

  ensureLoaded(sound: Sound): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(sound.id);
    if (cached && cached.path === sound.storage_path) return Promise.resolve(cached.buffer);

    const key = `${sound.id}:${sound.storage_path}`;
    const inflight = this.loading.get(key);
    if (inflight) return inflight;

    this.loadStates.set(sound.id, 'loading');
    this.emit();
    const p = (async () => {
      try {
        const res = await fetch(soundUrl(sound.storage_path), { cache: 'force-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buffer = await decodeArrayBuffer(await res.arrayBuffer(), false);
        this.buffers.set(sound.id, { path: sound.storage_path, buffer });
        this.loadStates.set(sound.id, 'ready');
        return buffer;
      } catch {
        this.loadStates.set(sound.id, 'error');
        return null;
      } finally {
        this.loading.delete(key);
        this.emit();
      }
    })();
    this.loading.set(key, p);
    return p;
  }

  /** Preload every sound (4 at a time) and drop buffers of sounds that no longer exist. */
  async sync(sounds: Sound[]): Promise<void> {
    const ids = new Set(sounds.map((s) => s.id));
    for (const id of [...this.buffers.keys()]) {
      if (!ids.has(id)) {
        this.buffers.delete(id);
        this.loadStates.delete(id);
        this.stop(id);
      }
    }
    const todo = sounds.filter((s) => {
      const c = this.buffers.get(s.id);
      return !c || c.path !== s.storage_path;
    });
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const s = todo[i++];
        await this.ensureLoaded(s);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  retryFailed(sounds: Sound[]) {
    for (const s of sounds) if (this.loadStates.get(s.id) === 'error') this.loadStates.delete(s.id);
    return this.sync(sounds);
  }

  /* ----------------------------- playback ----------------------------- */

  play(sound: Sound): { ok: boolean; error?: string } {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') {
      void ctx?.resume().then(() => {
        this.ready = ctx.state === 'running';
        this.emit();
      });
      return { ok: false, error: 'audio_locked' };
    }
    const cached = this.buffers.get(sound.id);
    if (!cached || cached.path !== sound.storage_path) {
      void this.ensureLoaded(sound).then((buf) => {
        if (buf) this.start(sound, buf);
      });
      return { ok: true };
    }
    this.start(sound, cached.buffer);
    return { ok: true };
  }

  private start(sound: Sound, buffer: AudioBuffer) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;

    const existing = this.voices.get(sound.id) ?? [];
    const mode = sound.loop && sound.playback_mode === 'overlap' ? 'toggle' : sound.playback_mode;
    if (existing.length > 0) {
      if (mode === 'toggle') {
        this.stop(sound.id);
        return;
      }
      if (mode === 'restart') this.stop(sound.id);
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = sound.loop;
    const gain = ctx.createGain();
    gain.gain.value = clamp(sound.volume, 0, 1);
    source.connect(gain).connect(this.master);

    const voice: Voice = { soundId: sound.id, source, gain };
    source.onended = () => {
      const list = this.voices.get(sound.id) ?? [];
      const next = list.filter((v) => v !== voice);
      if (next.length) this.voices.set(sound.id, next);
      else this.voices.delete(sound.id);
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        /* already disconnected */
      }
      this.emit();
    };
    source.start();

    const list = this.voices.get(sound.id) ?? [];
    list.push(voice);
    this.voices.set(sound.id, list);
    this.counters.set(sound.id, (this.counters.get(sound.id) ?? 0) + 1);
    this.emit();
  }

  private fadeOut(v: Voice) {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setValueAtTime(v.gain.gain.value, t);
      v.gain.gain.linearRampToValueAtTime(0, t + 0.02);
      v.source.stop(t + 0.03);
    } catch {
      /* already stopped */
    }
  }

  stop(soundId: string) {
    for (const v of this.voices.get(soundId) ?? []) this.fadeOut(v);
  }

  stopAll() {
    for (const list of this.voices.values()) for (const v of list) this.fadeOut(v);
  }

  isPlaying(soundId: string) {
    return (this.voices.get(soundId)?.length ?? 0) > 0;
  }

  /** soundId -> play counter, for sounds that currently have at least one voice. */
  playingSnapshot(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const id of this.voices.keys()) out[id] = this.counters.get(id) ?? 1;
    return out;
  }

  /* ----------------------------- master ----------------------------- */

  setMaster(volume: number, muted: boolean) {
    this.volume = clamp(volume, 0, 1);
    this.muted = muted;
    this.applyMaster(false);
  }

  private applyMaster(immediate: boolean) {
    if (!this.master || !this.ctx) return;
    const target = this.muted ? 0 : this.volume * this.volume;
    if (immediate) this.master.gain.value = target;
    else this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  /** 0..1 output level, for the level meter. */
  getLevel(): number {
    if (!this.analyser || !this.meterData) return 0;
    this.analyser.getByteTimeDomainData(this.meterData);
    let sum = 0;
    for (let i = 0; i < this.meterData.length; i++) {
      const v = (this.meterData[i] - 128) / 128;
      sum += v * v;
    }
    return clamp(Math.sqrt(sum / this.meterData.length) * 2.2, 0, 1);
  }

  /* ------------------------- output device ------------------------- */

  get canPickOutput(): boolean {
    return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    try {
      const ctx = this.ensureContext() as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (!ctx.setSinkId) return false;
      await ctx.setSinkId(deviceId === 'default' ? '' : deviceId);
      return true;
    } catch {
      return false;
    }
  }

  /* ------------------- live voice (push-to-talk) ------------------- */

  private voiceNodes = new Map<string, { el: HTMLAudioElement; src: MediaStreamAudioSourceNode; gain: GainNode }>();
  private voiceEnabled = true;

  /**
   * Play a remote microphone stream (from a phone) through the same master bus as the
   * sounds, so master volume, mute and the chosen output device all apply.
   */
  attachVoice(id: string, stream: MediaStream) {
    this.detachVoice(id);
    const ctx = this.ensureContext();
    // Chrome only delivers remote WebRTC audio to Web Audio if the stream is also attached
    // to a media element. That element stays muted; the sound comes from the graph.
    const el = new Audio();
    el.srcObject = stream;
    el.muted = true;
    void el.play().catch(() => undefined);
    const src = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    gain.gain.value = this.voiceEnabled ? 1 : 0;
    src.connect(gain).connect(this.master!);
    this.voiceNodes.set(id, { el, src, gain });
    this.emit();
  }

  detachVoice(id: string) {
    const n = this.voiceNodes.get(id);
    if (!n) return;
    try {
      n.src.disconnect();
      n.gain.disconnect();
    } catch {
      /* already disconnected */
    }
    n.el.srcObject = null;
    this.voiceNodes.delete(id);
    this.emit();
  }

  setVoiceEnabled(enabled: boolean) {
    this.voiceEnabled = enabled;
    for (const n of this.voiceNodes.values()) n.gain.gain.value = enabled ? 1 : 0;
  }

  dispose() {
    for (const id of [...this.voiceNodes.keys()]) this.detachVoice(id);
    this.stopAll();
    this.listeners.clear();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.ready = false;
  }
}
