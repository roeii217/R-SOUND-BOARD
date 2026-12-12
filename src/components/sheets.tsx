'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Circle, Film, Mic, Pause, Play, Square, Trash2, Upload, RotateCcw } from 'lucide-react';
import { Sheet, Spinner } from './ui';
import { ACCEPT_ATTR, ImportError, importMedia, isVideoFile, MAX_FILE_BYTES, type ImportProgress, type ImportResult } from '@/lib/media-import';
import { encodeWav } from '@/lib/audio-utils';
import { SoundRecorder, MicError } from '@/lib/recorder';
import type { Board, NewSoundInput, SoundPatch } from '@/hooks/useBoard';
import type { Category, PlaybackMode, Sound } from '@/lib/types';
import { DEFAULT_SOUND_COLOR, EMOJI_SUGGESTIONS, PALETTE, cn, fileBaseName, formatDuration, humanSize } from '@/lib/utils';

type Notify = (text: string, kind?: 'info' | 'error' | 'ok') => void;

/* ============================== Add / upload ============================== */

type ImportState =
  | { step: 'idle' }
  | { step: 'working'; progress: ImportProgress; name: string }
  | { step: 'ready'; result: ImportResult; name: string; fileSize: number; sourceName: string }
  | { step: 'error'; message: string };

export function AddSoundSheet({
  open,
  onClose,
  board,
  notify,
  onRecord,
  defaultCategoryId,
}: {
  open: boolean;
  onClose: () => void;
  board: Board;
  notify: Notify;
  onRecord: () => void;
  defaultCategoryId?: string | null;
}) {
  const [state, setState] = useState<ImportState>({ step: 'idle' });
  const [emoji, setEmoji] = useState<string | null>('🔊');
  const [color, setColor] = useState<string>(DEFAULT_SOUND_COLOR);
  const [categoryId, setCategoryId] = useState<string | null>(defaultCategoryId ?? null);
  const [saving, setSaving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setState({ step: 'idle' });
      setSaving(false);
    }
  }, [open]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setState({ step: 'error', message: 'That file is larger than 500 MB. Trim it on your phone first.' });
      return;
    }
    const ac = new AbortController();
    abortRef.current = ac;
    const name = fileBaseName(file.name);
    setState({ step: 'working', progress: { phase: 'reading', fraction: 0, label: 'Reading file' }, name });
    try {
      const result = await importMedia(file, (progress) => setState((s) => (s.step === 'working' ? { ...s, progress } : s)), ac.signal);
      setState({ step: 'ready', result, name, fileSize: file.size, sourceName: file.name });
      if (result.truncated) notify('Only the first 3 minutes of this video were kept.', 'info');
    } catch (e) {
      if (ac.signal.aborted) return;
      const message = e instanceof ImportError || e instanceof Error ? e.message : 'Could not read that file.';
      setState({ step: 'error', message });
    }
  };

  const cancelWork = () => {
    abortRef.current?.abort();
    setState({ step: 'idle' });
  };

  const save = async () => {
    if (state.step !== 'ready') return;
    setSaving(true);
    try {
      const { result } = state;
      // Keep the original file when it is plain audio (no quality loss). Videos and
      // anything the browser had to re-decode become a mono WAV, which stays small.
      const blob = result.original && result.original.size < 20 * 1024 * 1024
        ? result.original
        : encodeWav(result.buffer, 0, result.buffer.duration, false, result.isVideo ? 1 : undefined);
      const mime = result.original && result.original.size < 20 * 1024 * 1024 ? result.originalMime : 'audio/wav';
      await board.addSound({
        blob,
        mime,
        name: state.name.trim() || 'Sound',
        durationMs: result.buffer.duration * 1000,
        emoji,
        color,
        categoryId,
      });
      notify('Sound added', 'ok');
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Upload failed';
      notify(msg.toLowerCase().includes('size') ? 'That sound is too large to store (25 MB limit).' : `Could not save: ${msg}`, 'error');
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add a sound"
      footer={
        state.step === 'ready' ? (
          <button className="btn btn-primary w-full" onClick={save} disabled={saving}>
            {saving ? <Spinner /> : null}
            {saving ? 'Saving…' : 'Add to soundboard'}
          </button>
        ) : state.step === 'working' ? (
          <button className="btn w-full" onClick={cancelWork}>Cancel</button>
        ) : null
      }
    >
      {state.step === 'idle' || state.step === 'error' ? (
        <>
          <button
            className="card p-5 flex items-center gap-4 text-left active:scale-[0.99] transition-transform"
            onClick={() => fileRef.current?.click()}
          >
            <span className="grid place-items-center w-12 h-12 rounded-2xl bg-[rgba(139,124,255,0.16)] text-[#c4bbff]">
              <Upload size={22} />
            </span>
            <span className="flex-1">
              <span className="block font-semibold">Choose from Photos or Files</span>
              <span className="block text-sm text-[var(--text-2)] mt-0.5">
                Audio (MP3, M4A, WAV, OGG…) or video (MP4, MOV…). Videos are converted to audio automatically.
              </span>
            </span>
            <Film size={18} className="text-[var(--text-3)] shrink-0" />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPT_ATTR}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = ''; // allows picking the same file again
              void onFile(f);
            }}
          />
          <button className="card p-5 flex items-center gap-4 text-left active:scale-[0.99] transition-transform" onClick={onRecord}>
            <span className="grid place-items-center w-12 h-12 rounded-2xl bg-[rgba(248,113,113,0.14)] text-[#fca5a5]">
              <Mic size={22} />
            </span>
            <span className="flex-1">
              <span className="block font-semibold">Record with the microphone</span>
              <span className="block text-sm text-[var(--text-2)] mt-0.5">Record, pause, preview and save.</span>
            </span>
          </button>
          {state.step === 'error' && (
            <div role="alert" className="rounded-2xl p-4 text-sm border border-[rgba(248,113,113,0.4)] bg-[rgba(248,113,113,0.08)] text-[#fecaca]">
              {state.message}
            </div>
          )}
          <p className="text-xs text-[var(--text-3)] m-0 leading-relaxed">
            On iPhone, choose “Photos” to pick a video or a voice memo, or “Files” for audio. Large videos can take a little while.
          </p>
        </>
      ) : state.step === 'working' ? (
        <div className="flex flex-col gap-4 py-2 fade-in">
          <div className="flex items-center gap-3">
            <Spinner className="!w-5 !h-5" />
            <div>
              <p className="m-0 font-semibold">{state.progress.label}</p>
              <p className="m-0 text-xs text-[var(--text-3)]">Keep this screen open until it finishes.</p>
            </div>
          </div>
          <div className={cn('progress', state.progress.fraction == null && 'indeterminate')}>
            <div style={{ width: `${Math.round((state.progress.fraction ?? 0) * 100)}%` }} />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 fade-in">
          <div className="rounded-2xl p-4 bg-[var(--surface)] border border-[var(--border)] flex items-center gap-3">
            <span className="text-2xl">{state.result.isVideo ? '🎬' : '🎵'}</span>
            <div className="min-w-0 flex-1">
              <p className="m-0 font-medium truncate">{state.sourceName}</p>
              <p className="m-0 text-xs text-[var(--text-3)]">
                {humanSize(state.fileSize)} · {formatDuration(state.result.buffer.duration * 1000)}
                {state.result.isVideo ? ' · audio extracted' : ''}
              </p>
            </div>
            <PreviewButton result={state.result} />
          </div>

          <Field label="Name">
            <input className="input" value={state.name} maxLength={60} onChange={(e) => setState({ ...state, name: e.target.value })} />
          </Field>

          <EmojiColorPicker emoji={emoji} color={color} setEmoji={setEmoji} setColor={setColor} />
          <CategoryPicker categories={board.categories} value={categoryId} onChange={setCategoryId} />
        </div>
      )}
    </Sheet>
  );
}

function PreviewButton({ result }: { result: ImportResult }) {
  const [playing, setPlaying] = useState(false);
  const ref = useRef<{ ctx: AudioContext; src: AudioBufferSourceNode } | null>(null);
  const toggle = async () => {
    if (playing) {
      ref.current?.src.stop();
      return;
    }
    const ctx = new AudioContext();
    const src = ctx.createBufferSource();
    src.buffer = result.buffer;
    src.connect(ctx.destination);
    src.onended = () => {
      setPlaying(false);
      void ctx.close();
    };
    src.start();
    ref.current = { ctx, src };
    setPlaying(true);
  };
  useEffect(() => () => {
    ref.current?.src.stop();
    void ref.current?.ctx.close().catch(() => undefined);
  }, []);
  return (
    <button className="icon-btn !bg-[var(--surface-2)] !text-[var(--text)]" onClick={toggle} aria-label={playing ? 'Stop preview' : 'Preview'}>
      {playing ? <Square size={16} /> : <Play size={18} />}
    </button>
  );
}

/* ================================ Record ================================ */

export function RecordSheet({
  open,
  onClose,
  board,
  notify,
  defaultCategoryId,
}: {
  open: boolean;
  onClose: () => void;
  board: Board;
  notify: Notify;
  defaultCategoryId?: string | null;
}) {
  const recRef = useRef<SoundRecorder | null>(null);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'paused' | 'review' | 'saving'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [bars, setBars] = useState<number[]>(() => Array(16).fill(0.05));
  const [error, setError] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [name, setName] = useState('New recording');
  const [emoji, setEmoji] = useState<string | null>('🎤');
  const [color, setColor] = useState<string>('#f87171');
  const [categoryId, setCategoryId] = useState<string | null>(defaultCategoryId ?? null);
  const [playingPreview, setPlayingPreview] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const discard = () => {
    recRef.current?.cancel();
    recRef.current = null;
    setPhase('idle');
    setElapsed(0);
    setBlob(null);
    setError(null);
    setPlayingPreview(false);
    setPreviewUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return null;
    });
  };

  // Reset whenever the sheet closes; stop the mic even if the page is hidden.
  useEffect(() => {
    if (!open) discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden' && recRef.current?.state === 'recording') {
        recRef.current.pause();
        setPhase('paused');
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      recRef.current?.cancel();
    };
  }, []);

  // ticker: elapsed time and the level meter
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') return;
    const id = window.setInterval(() => {
      const r = recRef.current;
      if (!r) return;
      setElapsed(r.elapsedMs);
      setBars((prev) => prev.map((_, i) => Math.max(0.06, r.level * (0.55 + 0.45 * Math.abs(Math.sin(Date.now() / 110 + i))))));
    }, 100);
    return () => window.clearInterval(id);
  }, [phase]);

  const start = async () => {
    setError(null);
    setPhase('starting');
    const rec = new SoundRecorder();
    recRef.current = rec;
    try {
      // getUserMedia is called synchronously inside this click, which iOS requires.
      await rec.start();
      setPhase('recording');
    } catch (e) {
      recRef.current = null;
      setPhase('idle');
      setError(e instanceof MicError ? e.message : 'Could not start the microphone.');
    }
  };

  const pause = () => {
    recRef.current?.pause();
    setPhase('paused');
  };
  const resume = () => {
    recRef.current?.resume();
    setPhase('recording');
  };

  const stop = async () => {
    const rec = recRef.current;
    if (!rec) return;
    try {
      const b = await rec.stop();
      recRef.current = null;
      if (b.size < 800) {
        setError('That was too short to keep. Record a little longer.');
        setPhase('idle');
        return;
      }
      setBlob(b);
      setPreviewUrl(URL.createObjectURL(b));
      setElapsed(rec.elapsedMs);
      setPhase('review');
    } catch {
      setError('Nothing was recorded. Try again.');
      setPhase('idle');
    }
  };

  const togglePreview = () => {
    const a = audioRef.current;
    if (!a || !previewUrl) return;
    if (playingPreview) {
      a.pause();
      setPlayingPreview(false);
    } else {
      void a.play().then(() => setPlayingPreview(true)).catch(() => setError('Tap play again to hear the preview.'));
    }
  };

  const save = async () => {
    if (!blob) return;
    setPhase('saving');
    try {
      const mime = (blob.type || 'audio/mp4').split(';')[0];
      await board.addSound({
        blob,
        mime,
        name: name.trim() || 'Recording',
        durationMs: elapsed,
        emoji,
        color,
        categoryId,
      });
      notify('Recording saved to your soundboard', 'ok');
      onClose();
    } catch (e) {
      setPhase('review');
      notify(`Could not save: ${e instanceof Error ? e.message : 'upload failed'}`, 'error');
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => {
        discard();
        onClose();
      }}
      title="Record a sound"
      footer={
        phase === 'review' || phase === 'saving' ? (
          <div className="flex gap-2">
            <button className="btn flex-1" onClick={discard} disabled={phase === 'saving'}>
              <RotateCcw size={16} /> Re-record
            </button>
            <button className="btn btn-primary flex-[1.4]" onClick={save} disabled={phase === 'saving'}>
              {phase === 'saving' && <Spinner />} {phase === 'saving' ? 'Saving…' : 'Save'}
            </button>
          </div>
        ) : null
      }
    >
      {(phase === 'idle' || phase === 'starting' || phase === 'recording' || phase === 'paused') && (
        <div className="flex flex-col items-center gap-6 py-2">
          <div className="meter h-16" aria-hidden>
            {bars.map((b, i) => (
              <span key={i} style={{ height: `${Math.round(b * 100)}%`, background: phase === 'paused' ? 'var(--text-3)' : undefined }} />
            ))}
          </div>
          <p className="font-mono text-4xl tabular-nums m-0" aria-live="off">
            {formatClock(elapsed)}
          </p>
          <p className="text-sm text-[var(--text-2)] m-0 flex items-center gap-2">
            {phase === 'recording' && <span className="dot live" />}
            {phase === 'idle' && 'Tap the red button to start'}
            {phase === 'starting' && 'Starting microphone…'}
            {phase === 'recording' && 'Recording'}
            {phase === 'paused' && 'Paused'}
          </p>

          <div className="flex items-center gap-4">
            {(phase === 'recording' || phase === 'paused') && (
              <button className="btn btn-icon h-14 w-14 !min-h-0" onClick={stop} aria-label="Stop">
                <Square size={18} />
              </button>
            )}
            {phase === 'idle' && (
              <button className="grid place-items-center w-20 h-20 rounded-full bg-[#ef4444] text-white shadow-[0_0_0_6px_rgba(239,68,68,0.18)] active:scale-95 transition-transform" onClick={start} aria-label="Start recording">
                <Circle size={26} fill="currentColor" />
              </button>
            )}
            {phase === 'starting' && <Spinner className="!w-8 !h-8" />}
            {phase === 'recording' && (
              <button className="btn btn-icon h-14 w-14 !min-h-0" onClick={pause} aria-label="Pause">
                <Pause size={20} />
              </button>
            )}
            {phase === 'paused' && (
              <button className="grid place-items-center w-20 h-20 rounded-full bg-[#ef4444] text-white active:scale-95 transition-transform" onClick={resume} aria-label="Resume">
                <Circle size={26} fill="currentColor" />
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-[#fecaca] text-center m-0">{error}</p>
          )}
          <p className="text-xs text-[var(--text-3)] text-center m-0 max-w-xs">
            Your microphone is only used while this sheet is open. On iPhone, keep the screen on while recording.
          </p>
        </div>
      )}

      {(phase === 'review' || phase === 'saving') && previewUrl && (
        <div className="flex flex-col gap-4 fade-in">
          <div className="rounded-2xl p-4 bg-[var(--surface)] border border-[var(--border)] flex items-center gap-4">
            <button className="btn btn-primary !min-h-[52px] !w-[52px] !px-0 !rounded-full" onClick={togglePreview} aria-label={playingPreview ? 'Pause preview' : 'Play preview'}>
              {playingPreview ? <Pause size={20} /> : <Play size={20} />}
            </button>
            <div>
              <p className="m-0 font-medium">Preview</p>
              <p className="m-0 text-xs text-[var(--text-3)] font-mono">{formatClock(elapsed)} · {blob ? humanSize(blob.size) : ''}</p>
            </div>
            <audio
              ref={audioRef}
              src={previewUrl}
              preload="auto"
              playsInline
              onEnded={() => setPlayingPreview(false)}
              className="hidden"
            />
          </div>
          <Field label="Name">
            <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <EmojiColorPicker emoji={emoji} color={color} setEmoji={setEmoji} setColor={setColor} />
          <CategoryPicker categories={board.categories} value={categoryId} onChange={setCategoryId} />
          {error && <p role="alert" className="text-sm text-[#fecaca] m-0">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

function formatClock(ms: number) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const t = Math.floor((ms % 1000) / 100);
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}.${t}`;
}

/* ================================ Edit ================================ */

export function EditSoundSheet({
  sound,
  onClose,
  board,
  notify,
}: {
  sound: Sound | null;
  onClose: () => void;
  board: Board;
  notify: Notify;
}) {
  const [draft, setDraft] = useState<Sound | null>(sound);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setDraft(sound);
    setConfirmDelete(false);
  }, [sound]);

  if (!draft) return null;
  const set = (patch: Partial<Sound>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const persist = async (patch: SoundPatch) => {
    try {
      await board.updateSound(draft.id, patch);
    } catch (e) {
      notify(`Could not save: ${e instanceof Error ? e.message : 'error'}`, 'error');
    }
  };

  const modes: Array<{ v: PlaybackMode; label: string; hint: string }> = [
    { v: 'restart', label: 'Restart', hint: 'Each press starts it from the beginning' },
    { v: 'overlap', label: 'Overlap', hint: 'Each press adds another copy on top' },
    { v: 'toggle', label: 'Toggle', hint: 'Press once to start, again to stop' },
  ];

  return (
    <Sheet open={Boolean(sound)} onClose={onClose} title="Edit sound">
      <Field label="Name">
        <input
          className="input"
          value={draft.name}
          maxLength={60}
          onChange={(e) => set({ name: e.target.value })}
          onBlur={() => draft.name.trim() && persist({ name: draft.name.trim() })}
        />
      </Field>

      <EmojiColorPicker
        emoji={draft.emoji}
        color={draft.color ?? DEFAULT_SOUND_COLOR}
        setEmoji={(e) => {
          set({ emoji: e });
          void persist({ emoji: e });
        }}
        setColor={(c) => {
          set({ color: c });
          void persist({ color: c });
        }}
      />

      <CategoryPicker
        categories={board.categories}
        value={draft.category_id}
        onChange={(id) => {
          set({ category_id: id });
          void persist({ category_id: id });
        }}
      />

      <Field label={`Volume · ${Math.round(draft.volume * 100)}%`}>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={draft.volume}
          style={{ ['--fill' as string]: `${draft.volume * 100}%` }}
          onChange={(e) => set({ volume: Number(e.target.value) })}
          onPointerUp={(e) => persist({ volume: Number((e.target as HTMLInputElement).value) })}
          onKeyUp={(e) => persist({ volume: Number((e.target as HTMLInputElement).value) })}
          aria-label="Sound volume"
        />
      </Field>

      <div className="flex items-center justify-between card p-4">
        <div>
          <p className="m-0 font-medium">Loop</p>
          <p className="m-0 text-xs text-[var(--text-3)]">Repeats until stopped</p>
        </div>
        <Switch
          checked={draft.loop}
          onChange={(v) => {
            set({ loop: v });
            void persist({ loop: v });
          }}
          label="Loop"
        />
      </div>

      <Field label="When pressed">
        <div className="grid grid-cols-3 gap-2">
          {modes.map((m) => (
            <button
              key={m.v}
              onClick={() => {
                set({ playback_mode: m.v });
                void persist({ playback_mode: m.v });
              }}
              className={cn('rounded-2xl p-3 text-left border transition-colors', draft.playback_mode === m.v ? 'border-[var(--accent)] bg-[rgba(139,124,255,0.12)]' : 'border-[var(--border)] bg-[var(--surface)]')}
              aria-pressed={draft.playback_mode === m.v}
            >
              <span className="block text-sm font-semibold">{m.label}</span>
              <span className="block text-[11px] text-[var(--text-3)] leading-snug mt-1">{m.hint}</span>
            </button>
          ))}
        </div>
      </Field>

      <div className="text-xs text-[var(--text-3)] flex gap-4">
        <span>{formatDuration(draft.duration_ms)}</span>
        <span>{humanSize(draft.size_bytes)}</span>
        <span className="uppercase">{draft.mime_type.replace('audio/', '')}</span>
      </div>

      <div className="mt-2">
        {!confirmDelete ? (
          <button className="btn btn-danger w-full" onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} /> Delete sound
          </button>
        ) : (
          <div className="flex gap-2 fade-in">
            <button className="btn flex-1" onClick={() => setConfirmDelete(false)}>Keep it</button>
            <button
              className="btn btn-danger flex-1"
              onClick={async () => {
                try {
                  await board.deleteSound(draft.id);
                  notify('Sound deleted', 'ok');
                  onClose();
                } catch (e) {
                  notify(`Could not delete: ${e instanceof Error ? e.message : 'error'}`, 'error');
                }
              }}
            >
              Yes, delete
            </button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/* ================================ Arrange ================================ */

export function ArrangeSheet({ open, onClose, board, notify }: { open: boolean; onClose: () => void; board: Board; notify: Notify }) {
  const ordered = useMemo(() => [...board.sounds].sort((a, b) => a.sort_order - b.sort_order), [board.sounds]);

  const move = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= ordered.length) return;
    const ids = ordered.map((s) => s.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      await board.reorderSounds(ids);
    } catch (e) {
      notify(`Could not reorder: ${e instanceof Error ? e.message : 'error'}`, 'error');
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Arrange buttons">
      <p className="text-sm text-[var(--text-2)] m-0">Move buttons up or down. The order is shared with every device in the room.</p>
      <ol className="flex flex-col gap-2 m-0 p-0 list-none">
        {ordered.map((s, i) => (
          <li key={s.id} className="flex items-center gap-3 card p-3">
            <span className="text-xl w-8 text-center">{s.emoji ?? '🔊'}</span>
            <span className="flex-1 truncate font-medium">{s.name}</span>
            <button className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${s.name} up`}>
              <ArrowUp size={18} />
            </button>
            <button className="icon-btn" onClick={() => move(i, 1)} disabled={i === ordered.length - 1} aria-label={`Move ${s.name} down`}>
              <ArrowDown size={18} />
            </button>
          </li>
        ))}
      </ol>
    </Sheet>
  );
}

/* ============================ shared form pieces ============================ */

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn('relative h-7 w-12 rounded-full transition-colors shrink-0', checked ? 'bg-[var(--accent)]' : 'bg-[var(--surface-2)] border border-[var(--border)]')}
    >
      <span className={cn('absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-200', checked && 'translate-x-5')} />
    </button>
  );
}

export function EmojiColorPicker({
  emoji,
  color,
  setEmoji,
  setColor,
}: {
  emoji: string | null;
  color: string;
  setEmoji: (e: string | null) => void;
  setColor: (c: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <span className="label">Icon</span>
        <div className="flex gap-2 flex-wrap">
          {EMOJI_SUGGESTIONS.map((e) => (
            <button
              key={e}
              onClick={() => setEmoji(e)}
              className={cn('w-10 h-10 rounded-xl text-xl grid place-items-center border transition-colors', emoji === e ? 'border-[var(--accent)] bg-[rgba(139,124,255,0.14)]' : 'border-[var(--border)] bg-[var(--surface)]')}
              aria-label={`Use ${e}`}
              aria-pressed={emoji === e}
            >
              {e}
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="label">Color</span>
        <div className="flex gap-2 flex-wrap">
          {PALETTE.map((c) => (
            <button
              key={c}
              onClick={() => setColor(c)}
              className={cn('w-8 h-8 rounded-full border-2 transition-transform', color === c ? 'scale-110 border-white' : 'border-transparent')}
              style={{ background: c }}
              aria-label={`Color ${c}`}
              aria-pressed={color === c}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function CategoryPicker({
  categories,
  value,
  onChange,
}: {
  categories: Category[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  if (!categories.length) return null;
  return (
    <div>
      <span className="label">Category</span>
      <div className="flex gap-2 flex-wrap">
        <button className={cn('pill', value === null && '!text-white !border-[var(--accent)]')} onClick={() => onChange(null)} aria-pressed={value === null}>
          None
        </button>
        {categories.map((c) => (
          <button
            key={c.id}
            className={cn('pill', value === c.id && '!text-white')}
            style={value === c.id ? { borderColor: c.color, background: `${c.color}26` } : undefined}
            onClick={() => onChange(c.id)}
            aria-pressed={value === c.id}
          >
            <span className="dot" style={{ background: c.color }} />
            {c.name}
          </button>
        ))}
      </div>
    </div>
  );
}

export { isVideoFile, MicError };
