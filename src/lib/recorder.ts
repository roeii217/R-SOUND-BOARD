import { getAudioContextCtor } from './audio-utils';

/**
 * Pick a recording container the browser can produce.
 * iOS Safari records AAC in MP4; Chrome / Android record Opus in WebM. Both decode on the
 * computer, so either is fine.
 */
export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  const candidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c)) ?? '';
}

export type MicErrorKind = 'denied' | 'no_device' | 'busy' | 'insecure' | 'unsupported' | 'unknown';

export class MicError extends Error {
  kind: MicErrorKind;
  constructor(kind: MicErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function micSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export function explainMicError(e: unknown): MicError {
  if (e instanceof MicError) return e;
  const name = e instanceof DOMException ? e.name : '';
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return new MicError('insecure', 'The microphone needs a secure (https) connection.');
  }
  if (!micSupported()) return new MicError('unsupported', 'This browser does not support microphone access.');
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return new MicError(
        'denied',
        isIOS()
          ? 'Microphone access is blocked. Open Settings, then Safari, and allow the microphone. Then reload.'
          : 'Microphone access is blocked. Tap the lock icon in the address bar, allow the microphone, then reload.',
      );
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return new MicError('no_device', 'No microphone was found on this device.');
    case 'NotReadableError':
    case 'AbortError':
    case 'TrackStartError':
      return new MicError('busy', 'The microphone is in use by another app or a call. Close it and try again.');
    default:
      return new MicError('unknown', e instanceof Error ? e.message : 'Could not start the microphone.');
  }
}

/** Ask for the microphone. On iOS this must run inside a user gesture. */
export async function openMic(opts: { voice: boolean }): Promise<MediaStream> {
  if (typeof window !== 'undefined' && !window.isSecureContext) throw explainMicError(null);
  if (!micSupported()) throw new MicError('unsupported', 'This browser does not support microphone access.');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        // voice: clean speech. Recordings: capture exactly what the microphone hears.
        echoCancellation: opts.voice,
        noiseSuppression: opts.voice,
        autoGainControl: opts.voice,
        channelCount: 1,
      },
    });
  } catch (e) {
    throw explainMicError(e);
  }
}

export type RecState = 'idle' | 'recording' | 'paused' | 'stopped';

/** MediaRecorder wrapper with pause / resume, elapsed time and a live level. */
export class SoundRecorder {
  state: RecState = 'idle';
  mime = '';
  private stream: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private startedAt = 0;
  private accumulated = 0;

  async start(): Promise<void> {
    if (typeof MediaRecorder === 'undefined') {
      throw new MicError('unsupported', 'Recording is not supported in this browser. Update iOS or your browser.');
    }
    this.stream = await openMic({ voice: false });
    const mimeType = pickRecorderMime();
    try {
      this.rec = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    } catch {
      this.rec = new MediaRecorder(this.stream);
    }
    this.mime = this.rec.mimeType || mimeType || 'audio/mp4';
    this.chunks = [];
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    try {
      this.ctx = new (getAudioContextCtor())();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.data = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
      src.connect(this.analyser);
    } catch {
      this.analyser = null;
    }
    this.rec.start(500);
    this.startedAt = performance.now();
    this.accumulated = 0;
    this.state = 'recording';
  }

  pause() {
    if (this.state !== 'recording' || !this.rec) return;
    this.rec.pause();
    this.accumulated += performance.now() - this.startedAt;
    this.state = 'paused';
  }

  resume() {
    if (this.state !== 'paused' || !this.rec) return;
    this.rec.resume();
    this.startedAt = performance.now();
    this.state = 'recording';
  }

  get elapsedMs(): number {
    return this.accumulated + (this.state === 'recording' ? performance.now() - this.startedAt : 0);
  }

  get level(): number {
    if (!this.analyser || !this.data || this.state !== 'recording') return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const v = (this.data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / this.data.length) * 3);
  }

  stop(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const rec = this.rec;
      if (!rec || this.state === 'idle' || this.state === 'stopped') {
        reject(new Error('Not recording'));
        return;
      }
      if (this.state === 'recording') this.accumulated += performance.now() - this.startedAt;
      rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: this.mime });
        this.state = 'stopped';
        this.release();
        if (blob.size === 0) reject(new Error('Nothing was recorded.'));
        else resolve(blob);
      };
      rec.stop();
    });
  }

  /** Free the microphone. Safe to call at any time. */
  release() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.analyser = null;
  }

  cancel() {
    try {
      if (this.rec && this.rec.state !== 'inactive') {
        this.rec.onstop = null;
        this.rec.stop();
      }
    } catch {
      /* ignore */
    }
    this.release();
    this.state = 'idle';
    this.chunks = [];
  }
}

/** Running from the home screen (iOS standalone or Android display-mode). */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true;
}
