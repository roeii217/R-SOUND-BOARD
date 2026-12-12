'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildBackup, dataUrlToBlob, parseBackup, type BackupFile } from '@/lib/backup';
import { generateStarterSounds } from '@/lib/audio-utils';
import { getSupabase, SOUND_BUCKET } from '@/lib/supabase';
import { DEFAULT_LAYOUT, type Category, type Layout, type PlaybackMode, type Room, type Sound } from '@/lib/types';
import { DEFAULT_SOUND_COLOR, extFromMime, uuid } from '@/lib/utils';

export interface NewSoundInput {
  blob: Blob;
  name: string;
  mime: string;
  durationMs: number;
  emoji?: string | null;
  color?: string | null;
  categoryId?: string | null;
}

export type SoundPatch = Partial<
  Pick<Sound, 'name' | 'emoji' | 'color' | 'category_id' | 'volume' | 'loop' | 'playback_mode' | 'hotkey'>
>;

export type RoomPatch = Partial<Pick<Room, 'name' | 'master_volume' | 'muted'>> & { layout?: Partial<Layout> };

function fail(error: { message: string } | null | undefined, fallback = 'Something went wrong'): void {
  if (error) throw new Error(error.message || fallback);
}

export function useBoard(initialRoom: Room, userId: string, notifyOthers: () => void) {
  const [room, setRoom] = useState<Room>(initialRoom);
  const [categories, setCategories] = useState<Category[]>([]);
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [accessLost, setAccessLost] = useState(false);

  const roomRef = useRef(room);
  roomRef.current = room;
  const soundsRef = useRef(sounds);
  soundsRef.current = sounds;
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const notifyRef = useRef(notifyOthers);
  notifyRef.current = notifyOthers;

  const inflight = useRef(false);
  const dirty = useRef(false);

  const refresh = useCallback(async () => {
    if (inflight.current) {
      dirty.current = true;
      return;
    }
    inflight.current = true;
    try {
      const sb = getSupabase();
      do {
        dirty.current = false;
        const id = roomRef.current.id;
        const [r, c, s] = await Promise.all([
          sb.from('rooms').select('*').eq('id', id).maybeSingle(),
          sb.from('categories').select('*').eq('room_id', id).order('sort_order').order('created_at'),
          sb.from('sounds').select('*').eq('room_id', id).order('sort_order').order('created_at'),
        ]);
        if (r.error || c.error || s.error) throw new Error((r.error ?? c.error ?? s.error)?.message);
        if (!r.data) {
          setAccessLost(true);
          break;
        }
        setRoom(r.data as Room);
        setCategories((c.data ?? []) as Category[]);
        setSounds((s.data ?? []) as Sound[]);
        setLoaded(true);
      } while (dirty.current);
    } catch {
      /* keep what we have; the channel triggers another refresh on reconnect */
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /* ------------------------------ sounds ------------------------------ */

  const addSound = useCallback(async (input: NewSoundInput): Promise<Sound> => {
    const sb = getSupabase();
    const mime = input.mime.split(';')[0] || 'audio/mpeg';
    const id = uuid();
    const path = `${roomRef.current.id}/${id}.${extFromMime(mime)}`;

    const up = await sb.storage.from(SOUND_BUCKET).upload(path, input.blob, {
      contentType: mime,
      cacheControl: '31536000',
      upsert: false,
    });
    fail(up.error, 'Upload failed');

    const sortOrder = soundsRef.current.reduce((m, s) => Math.max(m, s.sort_order), -1) + 1;
    const row = {
      id,
      room_id: roomRef.current.id,
      category_id: input.categoryId ?? null,
      name: input.name.trim().slice(0, 60) || 'Sound',
      emoji: input.emoji ?? null,
      color: input.color ?? null,
      storage_path: path,
      mime_type: mime,
      size_bytes: input.blob.size,
      duration_ms: Math.round(input.durationMs),
      volume: 1,
      loop: false,
      playback_mode: 'restart' as PlaybackMode,
      hotkey: null,
      sort_order: sortOrder,
    };
    const { data, error } = await sb.from('sounds').insert(row).select().single();
    if (error) {
      await sb.storage.from(SOUND_BUCKET).remove([path]);
      throw new Error(error.message);
    }
    setSounds((prev) => [...prev, data as Sound]);
    notifyRef.current();
    return data as Sound;
  }, []);

  const updateSound = useCallback(
    async (id: string, patch: SoundPatch) => {
      setSounds((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
      const { error } = await getSupabase().from('sounds').update(patch).eq('id', id);
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      notifyRef.current();
    },
    [refresh],
  );

  const deleteSound = useCallback(
    async (id: string) => {
      const sound = soundsRef.current.find((s) => s.id === id);
      setSounds((prev) => prev.filter((s) => s.id !== id));
      const sb = getSupabase();
      const { error } = await sb.from('sounds').delete().eq('id', id);
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      if (sound) await sb.storage.from(SOUND_BUCKET).remove([sound.storage_path]);
      notifyRef.current();
    },
    [refresh],
  );

  const reorderSounds = useCallback(
    async (orderedIds: string[]) => {
      const pos = new Map(orderedIds.map((id, i) => [id, i]));
      setSounds((prev) =>
        prev
          .map((s) => (pos.has(s.id) ? { ...s, sort_order: pos.get(s.id)! } : s))
          .sort((a, b) => a.sort_order - b.sort_order),
      );
      const { error } = await getSupabase().rpc('reorder_sounds', { p_room: roomRef.current.id, p_ids: orderedIds });
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      notifyRef.current();
    },
    [refresh],
  );

  /* ---------------------------- categories ---------------------------- */

  const addCategory = useCallback(async (name: string, color: string): Promise<Category> => {
    const sortOrder = categoriesRef.current.reduce((m, c) => Math.max(m, c.sort_order), -1) + 1;
    const { data, error } = await getSupabase()
      .from('categories')
      .insert({ room_id: roomRef.current.id, name: name.trim().slice(0, 40), color, sort_order: sortOrder })
      .select()
      .single();
    fail(error);
    setCategories((prev) => [...prev, data as Category]);
    notifyRef.current();
    return data as Category;
  }, []);

  const updateCategory = useCallback(
    async (id: string, patch: Partial<Pick<Category, 'name' | 'color'>>) => {
      setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      const { error } = await getSupabase().from('categories').update(patch).eq('id', id);
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      notifyRef.current();
    },
    [refresh],
  );

  const deleteCategory = useCallback(
    async (id: string) => {
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setSounds((prev) => prev.map((s) => (s.category_id === id ? { ...s, category_id: null } : s)));
      const { error } = await getSupabase().from('categories').delete().eq('id', id);
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      notifyRef.current();
    },
    [refresh],
  );

  /* ------------------------------- room ------------------------------- */

  const updateRoom = useCallback(
    async (patch: RoomPatch, opts?: { silent?: boolean }) => {
      const merged: Partial<Room> = { ...patch } as Partial<Room>;
      if (patch.layout) merged.layout = { ...(roomRef.current.layout ?? {}), ...patch.layout };
      setRoom((prev) => ({ ...prev, ...merged }));
      const { error } = await getSupabase().from('rooms').update(merged).eq('id', roomRef.current.id);
      if (error) {
        void refresh();
        throw new Error(error.message);
      }
      if (!opts?.silent) notifyRef.current();
    },
    [refresh],
  );

  const rotateCode = useCallback(async (): Promise<string> => {
    const { data, error } = await getSupabase().rpc('rotate_room_code', { p_room: roomRef.current.id });
    fail(error);
    setRoom((prev) => ({ ...prev, code: String(data) }));
    return String(data);
  }, []);

  const deleteRoom = useCallback(async () => {
    const sb = getSupabase();
    const paths = soundsRef.current.map((s) => s.storage_path);
    for (let i = 0; i < paths.length; i += 100) {
      await sb.storage.from(SOUND_BUCKET).remove(paths.slice(i, i + 100));
    }
    const { error } = await sb.rpc('delete_room', { p_room: roomRef.current.id });
    fail(error);
  }, []);

  const leaveRoom = useCallback(async () => {
    const { error } = await getSupabase()
      .from('room_members')
      .delete()
      .eq('room_id', roomRef.current.id)
      .eq('user_id', userId);
    fail(error);
  }, [userId]);

  /* ------------------------ starter / backup ------------------------- */

  const addStarterSounds = useCallback(async () => {
    const starters = await generateStarterSounds();
    for (const s of starters) {
      await addSound({ blob: s.blob, mime: 'audio/wav', name: s.name, emoji: s.emoji, color: s.color, durationMs: s.durationMs });
    }
  }, [addSound]);

  const exportBackup = useCallback(
    (includeAudio: boolean, onProgress?: (done: number, total: number) => void): Promise<BackupFile> =>
      buildBackup(roomRef.current, categoriesRef.current, soundsRef.current, includeAudio, onProgress),
    [],
  );

  const importBackup = useCallback(
    async (text: string, mode: 'merge' | 'replace', onProgress?: (done: number, total: number) => void) => {
      const backup = parseBackup(text);
      const sb = getSupabase();

      if (mode === 'replace') {
        const paths = soundsRef.current.map((s) => s.storage_path);
        for (let i = 0; i < paths.length; i += 100) {
          await sb.storage.from(SOUND_BUCKET).remove(paths.slice(i, i + 100));
        }
        let r = await sb.from('sounds').delete().eq('room_id', roomRef.current.id);
        fail(r.error);
        r = await sb.from('categories').delete().eq('room_id', roomRef.current.id);
        fail(r.error);
        setSounds([]);
        setCategories([]);
        soundsRef.current = [];
        categoriesRef.current = [];
        await updateRoom({ layout: backup.room?.layout ?? {} }, { silent: true });
      }

      const keyToId = new Map<string, string>();
      for (const c of backup.categories) {
        const existing = categoriesRef.current.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
        if (existing) {
          keyToId.set(c.key, existing.id);
        } else {
          const created = await addCategory(c.name, c.color || DEFAULT_SOUND_COLOR);
          categoriesRef.current = [...categoriesRef.current, created];
          keyToId.set(c.key, created.id);
        }
      }

      let added = 0;
      let skipped = 0;
      let done = 0;
      for (const s of backup.sounds) {
        try {
          let blob: Blob;
          if (s.audio?.dataUrl) blob = await dataUrlToBlob(s.audio.dataUrl);
          else if (s.audio?.url) {
            const res = await fetch(s.audio.url);
            if (!res.ok) throw new Error('download failed');
            blob = await res.blob();
          } else throw new Error('no audio');

          const created = await addSound({
            blob,
            mime: s.mime_type || blob.type || 'audio/mpeg',
            name: s.name,
            emoji: s.emoji,
            color: s.color,
            categoryId: s.category ? (keyToId.get(s.category) ?? null) : null,
            durationMs: s.duration_ms || 0,
          });
          await updateSound(created.id, {
            volume: s.volume ?? 1,
            loop: Boolean(s.loop),
            playback_mode: s.playback_mode ?? 'restart',
            hotkey: s.hotkey ?? null,
          });
          added++;
        } catch {
          skipped++;
        }
        onProgress?.(++done, backup.sounds.length);
      }
      notifyRef.current();
      await refresh();
      return { added, skipped };
    },
    [addCategory, addSound, refresh, updateRoom, updateSound],
  );

  const layout: Layout = useMemo(() => ({ ...DEFAULT_LAYOUT, ...(room.layout ?? {}) }), [room.layout]);

  return {
    room,
    layout,
    categories,
    sounds,
    loaded,
    accessLost,
    refresh,
    addSound,
    updateSound,
    deleteSound,
    reorderSounds,
    addCategory,
    updateCategory,
    deleteCategory,
    updateRoom,
    rotateCode,
    deleteRoom,
    leaveRoom,
    addStarterSounds,
    exportBackup,
    importBackup,
  };
}

export type Board = ReturnType<typeof useBoard>;
