import { decodeArrayBuffer, decodeBlob, getDecodeContext } from './audio-utils';
import { pickRecorderMime } from './recorder';
import { resolveMime } from './utils';

const VIDEO_EXT = /\.(mp4|mov|m4v|3gp|mkv|webm)$/i;
const isVideoName = (name: string) => VIDEO_EXT.test(name);

/** Hard limits, chosen so mobile Safari does not run out of memory. */
export const MAX_FILE_BYTES = 500 * 1024 * 1024;
/** Above this size we do not decode the whole file in memory. */
export const MAX_DECODE_BYTES = 150 * 1024 * 1024;
/** Real-time capture fallback is limited to this many seconds. */
export const MAX_CAPTURE_SEC = 180;

export interface ImportResult {
  buffer: AudioBuffer;
  isVideo: boolean;
  /** the file as picked, when it can be uploaded unchanged (a small audio file) */
  original: Blob | null;
  originalMime: string;
  method: 'decode' | 'capture';
  /** capture fallback stopped at MAX_CAPTURE_SEC */
  truncated: boolean;
}

export interface ImportProgress {
  phase: 'reading' | 'decoding' | 'capturing';
  /** 0..1, or null when unknown */
  fraction: number | null;
  label: string;
}

export class ImportError extends Error {
  code: 'too_large' | 'no_audio' | 'unsupported' | 'aborted' | 'locked' | 'failed';
  constructor(code: ImportError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** Accept list for the file picker. Includes the Photos / gallery video types. */
export const ACCEPT_ATTR =
  'audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.aif,.aiff,.mp4,.mov,.m4v,.webm,.3gp,.mkv';

export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return !file.type.startsWith('audio/') && isVideoName(file.name);
}

/** Read a file with progress. Falls back to arrayBuffer() where streams are unavailable. */
async function readFile(file: File, onProgress: (p: ImportProgress) => void, signal?: AbortSignal): Promise<ArrayBuffer> {
  const label = 'Reading file';
  onProgress({ phase: 'reading', fraction: 0, label });
  if (typeof file.stream !== 'function') {
    const buf = await file.arrayBuffer();
    onProgress({ phase: 'reading', fraction: 1, label });
    return buf;
  }
  const out = new Uint8Array(file.size);
  const reader = file.stream().getReader();
  let offset = 0;
  for (;;) {
    if (signal?.aborted) {
      void reader.cancel();
      throw new ImportError('aborted', 'Cancelled');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > out.length) throw new ImportError('failed', 'The file changed while it was being read.');
    out.set(value, offset);
    offset += value.length;
    onProgress({ phase: 'reading', fraction: file.size ? offset / file.size : null, label });
  }
  return out.buffer;
}

/**
 * Turn a picked file (audio or video) into decoded audio.
 *
 * Fast path: decodeAudioData. Browsers decode the audio track of MP4 / MOV / WebM
 * directly, which covers nearly every phone video.
 * Fallback: play the video in a hidden element and record its audio in real time.
 */
export async function importMedia(
  file: File,
  onProgress: (p: ImportProgress) => void,
  signal?: AbortSignal,
): Promise<ImportResult> {
  if (file.size === 0) throw new ImportError('failed', 'That file is empty.');
  if (file.size > MAX_FILE_BYTES) {
    throw new ImportError('too_large', 'That file is larger than 500 MB. Trim it on your phone first.');
  }
  const isVideo = isVideoFile(file);
  const mime = resolveMime(file);

  if (file.size <= MAX_DECODE_BYTES) {
    try {
      const data = await readFile(file, onProgress, signal);
      onProgress({ phase: 'decoding', fraction: null, label: isVideo ? 'Extracting audio' : 'Decoding audio' });
      const buffer = await decodeArrayBuffer(data, !isVideo);
      if (buffer.duration < 0.05) throw new ImportError('no_audio', 'That file has no audible audio.');
      return { buffer, isVideo, original: isVideo ? null : file, originalMime: mime, method: 'decode', truncated: false };
    } catch (e) {
      if (e instanceof ImportError && e.code !== 'failed') throw e;
      if (signal?.aborted) throw new ImportError('aborted', 'Cancelled');
      if (!isVideo) {
        throw new ImportError('unsupported', 'This browser could not read that audio format. Try MP3, M4A or WAV.');
      }
      // a video the decoder refused: fall through to real-time capture
    }
  } else if (!isVideo) {
    throw new ImportError('too_large', 'That audio file is too large to process on this device (limit 150 MB).');
  }

  return captureFromVideo(file, onProgress, signal);
}

/** Slow path: play the video into a MediaRecorder and decode the recording. */
async function captureFromVideo(
  file: File,
  onProgress: (p: ImportProgress) => void,
  signal?: AbortSignal,
): Promise<ImportResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new ImportError('unsupported', 'This browser cannot extract audio from that video.');
  }
  const mimeType = pickRecorderMime();
  const ctx = getDecodeContext();
  try {
    if (ctx.state !== 'running') await ctx.resume();
  } catch {
    /* the play attempt below reports the problem */
  }

  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  video.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px;opacity:0';
  document.body.appendChild(video);

  const cleanup = () => {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
  };

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new ImportError('unsupported', 'This browser cannot open that video.'));
    });

    const duration = Number.isFinite(video.duration) ? video.duration : MAX_CAPTURE_SEC;
    const limit = Math.min(duration, MAX_CAPTURE_SEC);
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createMediaElementSource(video);
    src.connect(dest); // intentionally not connected to the speakers

    const rec = new MediaRecorder(dest.stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const finished = new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
    });

    rec.start(1000);
    try {
      await video.play();
    } catch {
      rec.stop();
      src.disconnect();
      throw new ImportError('locked', 'Your browser blocked automatic playback. Tap "Add sound" again.');
    }

    await new Promise<void>((resolve, reject) => {
      const tick = setInterval(() => {
        if (signal?.aborted) {
          clearInterval(tick);
          reject(new ImportError('aborted', 'Cancelled'));
          return;
        }
        onProgress({
          phase: 'capturing',
          fraction: limit ? Math.min(1, video.currentTime / limit) : null,
          label: 'Extracting audio in real time. Keep this screen open.',
        });
        if (video.ended || video.currentTime >= limit) {
          clearInterval(tick);
          resolve();
        }
      }, 250);
    });

    rec.stop();
    await finished;
    src.disconnect();

    const blob = new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' });
    onProgress({ phase: 'decoding', fraction: null, label: 'Finishing' });
    const buffer = await decodeBlob(blob);
    if (buffer.duration < 0.05) throw new ImportError('no_audio', 'That video has no audio track.');
    return {
      buffer,
      isVideo: true,
      original: null,
      originalMime: 'audio/wav',
      method: 'capture',
      truncated: duration > MAX_CAPTURE_SEC,
    };
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError('failed', 'Could not extract audio from that video.');
  } finally {
    cleanup();
  }
}
