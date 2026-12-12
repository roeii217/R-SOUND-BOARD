import { soundUrl } from './supabase';
import type { Category, Layout, PlaybackMode, Room, Sound } from './types';

/** Portable soundboard file. Audio is either embedded (data URL) or referenced by public URL. */
export interface BackupFile {
  app: 'cue';
  version: 1;
  exportedAt: string;
  room: { name: string; layout: Partial<Layout> };
  categories: Array<{ key: string; name: string; color: string }>;
  sounds: Array<{
    name: string;
    emoji: string | null;
    color: string | null;
    category: string | null;
    volume: number;
    loop: boolean;
    playback_mode: PlaybackMode;
    hotkey: string | null;
    mime_type: string;
    duration_ms: number;
    audio: { dataUrl?: string; url?: string };
  }>;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(blob);
  });
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

export async function buildBackup(
  room: Room,
  categories: Category[],
  sounds: Sound[],
  includeAudio: boolean,
  onProgress?: (done: number, total: number) => void,
): Promise<BackupFile> {
  const out: BackupFile = {
    app: 'cue',
    version: 1,
    exportedAt: new Date().toISOString(),
    room: { name: room.name, layout: room.layout ?? {} },
    categories: categories.map((c) => ({ key: c.id, name: c.name, color: c.color })),
    sounds: [],
  };
  let done = 0;
  for (const s of sounds) {
    const url = soundUrl(s.storage_path);
    const audio: BackupFile['sounds'][number]['audio'] = {};
    if (includeAudio) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not download "${s.name}" (HTTP ${res.status})`);
      audio.dataUrl = await blobToDataUrl(await res.blob());
    } else {
      audio.url = url;
    }
    out.sounds.push({
      name: s.name,
      emoji: s.emoji,
      color: s.color,
      category: s.category_id,
      volume: s.volume,
      loop: s.loop,
      playback_mode: s.playback_mode,
      hotkey: s.hotkey,
      mime_type: s.mime_type,
      duration_ms: s.duration_ms,
      audio,
    });
    onProgress?.(++done, sounds.length);
  }
  return out;
}

export function parseBackup(text: string): BackupFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const b = data as Partial<BackupFile>;
  if (!b || b.app !== 'cue' || b.version !== 1 || !Array.isArray(b.sounds) || !Array.isArray(b.categories)) {
    throw new Error('This does not look like a Cue soundboard export.');
  }
  return b as BackupFile;
}
