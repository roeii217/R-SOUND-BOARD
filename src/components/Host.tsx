'use client';

import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, Mic, MicOff, Monitor, Plus, Power, Settings, Volume2, VolumeX, ArrowDownUp, Radio } from 'lucide-react';
import { AudioEngine } from '@/lib/audio-engine';
import { useBoard, type Board } from '@/hooks/useBoard';
import { useRoomChannel } from '@/hooks/useRoomChannel';
import { useWakeLock } from '@/hooks/useWakeLock';
import { VoiceReceiver } from '@/lib/voice';
import { useLocalSettings } from '@/lib/local-settings';
import type { Cmd, Room, Sound } from '@/lib/types';
import { copyText, formatCode, cn, getDeviceName } from '@/lib/utils';
import { Board as SoundBoard, type TileStatus } from './Board';
import { AddSoundSheet, ArrangeSheet, EditSoundSheet, RecordSheet } from './sheets';
import { HostSettingsSheet } from './settings';
import { useToast, Spinner, Logo } from './ui';
import type { Session } from './RoomSession';

/** One engine per computer window. */
function useEngine() {
  const ref = useRef<AudioEngine | null>(null);
  if (!ref.current && typeof window !== 'undefined') ref.current = new AudioEngine();
  useEffect(() => () => ref.current?.dispose(), []);
  return ref.current!;
}

export function HostView({ session }: { session: Session }) {
  const notify = useToast();
  const engine = useEngine();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [settings] = useLocalSettings();
  const deviceId = session.deviceId;
  const deviceName = useMemo(() => `${getDeviceName()} (computer)`, []);

  // Stable indirection: the board needs to broadcast through the channel, which needs the board.
  const sendRef = useRef<((c: Cmd) => Promise<boolean>) | null>(null);
  const notifyOthers = useRef(() => {
    void sendRef.current?.({ type: 'board_changed', from: deviceId });
  }).current;

  const board = useBoard(session.room, session.userId, notifyOthers);
  const { room, sounds, categories, layout, loaded, accessLost } = board;

  const voiceRef = useRef<VoiceReceiver | null>(null);
  const seenRef = useRef(new Map<string, boolean>());
  const soundsRef = useRef<Sound[]>([]);
  soundsRef.current = sounds;
  const boardRef = useRef(board);
  boardRef.current = board;

  const [talkers, setTalkers] = useState<Record<string, { name: string; until: number }>>({});
  const [voiceOn, setVoiceOn] = useState(true);
  const [voiceLinks, setVoiceLinks] = useState<string[]>([]);
  const [levelBars, setLevelBars] = useState<number[]>(() => Array(18).fill(0.05));
  const [editing, setEditing] = useState<Sound | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [arrangeOpen, setArrangeOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);

  const channel = useRoomChannel({
    roomId: room.id,
    role: 'host',
    deviceId,
    name: deviceName,
    onCmd: (cmd) => handleCmd(cmd),
    onPeerJoin: () => {
      // a phone just joined: tell it what we are playing and our volume
      sendStatus();
    },
    onConnected: () => {
      void boardRef.current.refresh();
      sendStatus();
    },
  });
  sendRef.current = channel.send;

  /* ---------------------- voice (phones talking in) ---------------------- */

  if (!voiceRef.current) {
    voiceRef.current = new VoiceReceiver(deviceId, engine, (c) => sendRef.current?.(c) ?? Promise.resolve(false), (ids) => setVoiceLinks(ids));
  }
  useEffect(
    () =>
      engine.subscribe(() => {
        bump();
        setAudioReady(engine.ready);
      }),
    [engine],
  );

  useEffect(() => {
    voiceRef.current?.setEnabled(voiceOn);
    channel.setMeta({ voiceEnabled: voiceOn });
    // channel.setMeta is stable for a given role and identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceOn]);

  // Phones that leave presence must release their voice link.
  useEffect(() => {
    const present = new Set(channel.controllers.map((p) => p.deviceId));
    for (const id of voiceLinks) if (!present.has(id)) voiceRef.current?.peerLeft(id);
  }, [channel.controllers, voiceLinks]);

  useEffect(() => {
    channel.setMeta({ audioReady });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioReady]);

  // Talkers expire on their own: if a phone loses connection while holding the button,
  // its indicator clears after a few seconds instead of staying stuck on.
  useEffect(() => {
    const id = window.setInterval(() => {
      setTalkers((prev) => {
        const now = Date.now();
        const next = Object.fromEntries(Object.entries(prev).filter(([, v]) => v.until > now));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  /* ------------------------------ audio ------------------------------ */

  // master volume and mute, from the room row (and live updates from phones)
  useEffect(() => {
    engine.setMaster(room.master_volume, room.muted);
  }, [engine, room.master_volume, room.muted]);

  // preload every sound whenever the board changes
  useEffect(() => {
    if (!loaded) return;
    void engine.sync(sounds);
  }, [engine, sounds, loaded]);

  // output device (if the browser supports choosing one)
  useEffect(() => {
    if (settings.outputDeviceId && settings.outputDeviceId !== 'default' && engine.canPickOutput) {
      void engine.setOutputDevice(settings.outputDeviceId);
    }
  }, [engine, settings.outputDeviceId]);

  useWakeLock(settings.keepAwake);

  // level meter for the sidebar
  useEffect(() => {
    if (!audioReady) return;
    const id = window.setInterval(() => {
      const l = engine.getLevel();
      setLevelBars((prev) => prev.map((_, i) => Math.max(0.05, l * (0.5 + 0.5 * Math.abs(Math.sin(Date.now() / 120 + i * 0.9))))));
    }, 90);
    return () => window.clearInterval(id);
  }, [engine, audioReady]);

  // tell phones what is playing, but only when it changes
  const lastStatus = useRef('');
  const sendStatus = () => {
    const payload: Cmd = {
      type: 'status',
      playing: engine.playingSnapshot(),
      volume: room.master_volume,
      muted: room.muted,
    };
    const key = JSON.stringify([Object.keys(payload.playing).sort(), room.master_volume, room.muted]);
    if (key === lastStatus.current) return;
    lastStatus.current = key;
    void sendRef.current?.(payload);
  };
  useEffect(() => {
    const unsub = engine.subscribe(() => sendStatus());
    return unsub;
    // sendStatus reads only refs and engine; room values are read at call time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, room.master_volume, room.muted]);

  /* -------------------------- command handling -------------------------- */

  function handleCmd(cmd: Cmd) {
    if (cmd.type === 'rtc') {
      void voiceRef.current?.handleSignal(cmd);
      return;
    }
    if (cmd.type === 'ptt') {
      setTalkers((prev) => {
        const next = { ...prev };
        if (cmd.active) next[cmd.from] = { name: channel.peers.find((p) => p.deviceId === cmd.from)?.name ?? 'Phone', until: Date.now() + 2500 };
        else delete next[cmd.from];
        return next;
      });
      return;
    }
    if (cmd.type === 'board_changed') {
      void boardRef.current.refresh();
      return;
    }
    if (cmd.type === 'master') {
      // a phone changed the volume: apply now; the phone already saved it to the room
      engine.setMaster(cmd.volume, cmd.muted);
      return;
    }
    if (cmd.type === 'play' || cmd.type === 'stop' || cmd.type === 'stop_all') {
      const replyTo = cmd.from;
      // a retried command (same nonce) must play at most once, but must always be acknowledged
      let ok: boolean;
      let error: string | undefined;
      if (seenRef.current.has(cmd.nonce)) {
        ok = seenRef.current.get(cmd.nonce)!;
      } else {
        if (cmd.type === 'play') {
          const sound = soundsRef.current.find((s) => s.id === cmd.soundId);
          if (!sound) {
            ok = false;
            error = 'not_found';
          } else {
            const r = engine.play(sound);
            ok = r.ok;
            error = r.error;
          }
        } else if (cmd.type === 'stop') {
          engine.stop(cmd.soundId);
          ok = true;
        } else {
          engine.stopAll();
          ok = true;
        }
        seenRef.current.set(cmd.nonce, ok);
        if (seenRef.current.size > 500) seenRef.current.delete(seenRef.current.keys().next().value as string);
      }
      void sendRef.current?.({ type: 'ack', nonce: cmd.nonce, ok, error, to: replyTo });
    }
  }

  /* ------------------------------ UI bits ------------------------------ */

  const joinUrl = useMemo(() => {
    const base = process.env.NEXT_PUBLIC_SITE_URL || (typeof window !== 'undefined' ? window.location.origin : '');
    return `${base.replace(/\/$/, '')}/c/${room.code}`;
  }, [room.code]);

  const playing = engine.playingSnapshot();
  const statusOf = (id: string): TileStatus => (engine.getLoadState(id) === 'loading' ? 'loading' : 'idle');

  const unlock = async () => {
    const ok = await engine.unlock();
    notify(ok ? 'Sound is on. Phones can now play here.' : 'Could not turn on sound. Try again.', ok ? 'ok' : 'error');
    if (ok) void engine.sync(soundsRef.current);
  };

  const onMasterChange = (vol: number) => {
    engine.setMaster(vol, room.muted);
    void board.updateRoom({ master_volume: vol }, { silent: true });
    void sendRef.current?.({ type: 'master', volume: vol, muted: room.muted, from: deviceId });
  };
  const toggleMute = () => {
    const muted = !room.muted;
    engine.setMaster(room.master_volume, muted);
    void board.updateRoom({ muted }, { silent: true });
    void sendRef.current?.({ type: 'master', volume: room.master_volume, muted, from: deviceId });
  };

  // keyboard hotkeys on the computer (set per sound in its editor)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === ' ') {
        e.preventDefault();
        engine.stopAll();
        return;
      }
      const sound = soundsRef.current.find((s) => s.hotkey && s.hotkey.toLowerCase() === e.key.toLowerCase());
      if (sound) engine.play(sound);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine]);

  const activeTalkers = Object.values(talkers);
  const phoneCount = channel.controllers.length;

  return (
    <div className="min-h-dvh lg:h-dvh lg:overflow-hidden flex flex-col lg:flex-row">
      {/* sidebar: control room */}
      <aside className="lg:w-[340px] lg:shrink-0 lg:h-dvh lg:overflow-y-auto border-b lg:border-b-0 lg:border-r border-[var(--border)] safe-top p-5 flex flex-col gap-5 bg-[rgba(7,7,11,0.6)] backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <Logo size={36} />
          <div className="min-w-0 flex-1">
            <p className="m-0 font-semibold truncate">{room.name}</p>
            <p className="m-0 text-xs text-[var(--text-3)]">Computer · speaker</p>
          </div>
          <Link href="/" className="icon-btn" aria-label="Leave to home"><Power size={18} /></Link>
        </div>

        {/* pairing */}
        <div className="card p-5 flex flex-col items-center gap-4 text-center">
          <p className="eyebrow m-0">Connect a phone</p>
          <div className="rounded-2xl bg-white p-3 shadow-[0_20px_60px_-20px_rgba(139,124,255,0.6)]">
            <QRCodeSVG value={joinUrl} size={176} level="M" bgColor="#ffffff" fgColor="#0b0b12" />
          </div>
          <div>
            <p className="font-mono text-3xl font-bold tracking-[0.18em] m-0">{formatCode(room.code)}</p>
            <p className="text-xs text-[var(--text-3)] m-0 mt-1">Scan with the phone camera, or enter this code in Cue</p>
          </div>
          <button
            className="btn !min-h-[38px] text-sm"
            onClick={async () => {
              const ok = await copyText(joinUrl);
              setCodeCopied(ok);
              notify(ok ? 'Link copied' : 'Could not copy the link', ok ? 'ok' : 'error');
              window.setTimeout(() => setCodeCopied(false), 1800);
            }}
          >
            {codeCopied ? <Check size={16} /> : <Copy size={16} />} Copy link
          </button>
        </div>

        {/* status */}
        <div className="flex flex-col gap-2">
          <StatusRow ok={channel.status === 'connected'} label="Room connection" value={channel.status === 'connected' ? 'Live' : channel.status === 'offline' ? 'Offline' : 'Reconnecting…'} />
          <StatusRow ok={audioReady} label="Sound" value={audioReady ? 'On' : 'Off · click to enable'} onClick={!audioReady ? unlock : undefined} />
          <StatusRow ok={phoneCount > 0} label="Phones connected" value={String(phoneCount)} />
        </div>

        {!audioReady && (
          <button className="btn btn-primary w-full !min-h-[52px]" onClick={unlock}>
            <Volume2 size={18} /> Turn on sound
          </button>
        )}

        {/* master */}
        <div className="card p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <p className="eyebrow m-0">Master volume</p>
            <div className="flex items-center gap-3">
              <div className="meter h-6" aria-hidden>
                {levelBars.map((b, i) => (
                  <span key={i} style={{ height: `${Math.round((room.muted ? 0.05 : b) * 100)}%`, width: 3 }} />
                ))}
              </div>
              <span className="font-mono text-sm w-10 text-right tabular-nums">{room.muted ? 'mute' : `${Math.round(room.master_volume * 100)}`}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button className={cn('icon-btn !w-11 !h-11', room.muted && 'text-[var(--danger)]')} onClick={toggleMute} aria-label={room.muted ? 'Unmute' : 'Mute'}>
              {room.muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={room.master_volume}
              style={{ ['--fill' as string]: `${room.master_volume * 100}%` }}
              onChange={(e) => onMasterChange(Number(e.target.value))}
              aria-label="Master volume"
            />
          </div>
        </div>

        {/* voice */}
        <div className="card p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="m-0 font-semibold flex items-center gap-2">
                <Radio size={16} className="text-[var(--accent-2)]" /> Voice from phones
              </p>
              <p className="m-0 text-xs text-[var(--text-3)] mt-1">Push-to-talk audio plays through this computer</p>
            </div>
            <button
              role="switch"
              aria-checked={voiceOn}
              onClick={() => setVoiceOn((v) => !v)}
              className={cn('relative h-7 w-12 rounded-full shrink-0 transition-colors', voiceOn ? 'bg-[var(--accent)]' : 'bg-[var(--surface-2)] border border-[var(--border)]')}
              aria-label="Accept voice from phones"
            >
              <span className={cn('absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white transition-transform duration-200', voiceOn && 'translate-x-5')} />
            </button>
          </div>
          {activeTalkers.length > 0 ? (
            <div className="rounded-2xl px-4 py-3 bg-[rgba(239,68,68,0.14)] border border-[rgba(239,68,68,0.4)] flex items-center gap-3 fade-in" role="status">
              <span className="dot live" />
              <span className="text-sm font-semibold">LIVE · {activeTalkers.map((t) => t.name).join(', ')}</span>
            </div>
          ) : (
            <p className="text-xs text-[var(--text-3)] m-0 flex items-center gap-2">
              {voiceLinks.length > 0 ? <Mic size={14} /> : <MicOff size={14} />}
              {voiceLinks.length > 0 ? `${voiceLinks.length} phone link${voiceLinks.length > 1 ? 's' : ''} ready` : 'No phone is talking'}
            </p>
          )}
        </div>

        {/* room tools */}
        <div className="grid grid-cols-2 gap-2 mt-auto">
          <button className="btn" onClick={() => setSettingsOpen(true)}><Settings size={16} /> Settings</button>
          <button className="btn" onClick={() => setArrangeOpen(true)}><ArrowDownUp size={16} /> Arrange</button>
        </div>
      </aside>

      {/* main board */}
      <main className="flex-1 lg:h-dvh lg:overflow-y-auto p-4 md:p-8 flex flex-col gap-6 pb-28">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="eyebrow m-0 flex items-center gap-2"><Monitor size={14} /> Soundboard</p>
            <h1 className="text-2xl md:text-3xl font-semibold m-0 truncate">{room.name}</h1>
          </div>
          <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
            <Plus size={18} /> Add sound
          </button>
        </header>

        {accessLost && (
          <div role="alert" className="card p-4 border-[rgba(248,113,113,0.4)] text-sm">
            You no longer have access to this room. <Link className="underline" href="/">Go home</Link>
          </div>
        )}

        {!loaded ? (
          <div className="grid place-items-center py-24 text-[var(--text-2)] gap-3">
            <Spinner className="!w-7 !h-7" />
            <span className="text-sm">Loading sounds…</span>
          </div>
        ) : (
          <SoundBoard
            sounds={sounds}
            categories={categories}
            layout={layout}
            playing={playing}
            statusOf={statusOf}
            onPress={(s) => {
              if (!engine.ready) {
                notify('Turn on sound first', 'error');
                return;
              }
              engine.play(s);
            }}
            onEdit={setEditing}
            onAdd={() => setAddOpen(true)}
          />
        )}

        {loaded && sounds.length === 0 && (
          <div className="card p-8 text-center fade-in">
            <p className="text-lg font-semibold m-0">Your board is empty</p>
            <p className="text-[var(--text-2)] text-sm mt-2">Add sounds from this computer or from a phone. Starter sounds are a quick way to try it out.</p>
            <div className="mt-5 flex gap-2 justify-center flex-wrap">
              <button className="btn btn-primary" onClick={() => setAddOpen(true)}><Plus size={16} /> Add a sound</button>
              <button className="btn" onClick={() => boardRef.current.addStarterSounds().then(() => notify('Starter sounds added', 'ok')).catch((e) => notify(String(e.message ?? e), 'error'))}>
                Add starter sounds
              </button>
            </div>
          </div>
        )}

        {engine && <LoadBar engine={engine} sounds={sounds} />}
      </main>

      <AddSoundSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        board={board}
        notify={notify}
        onRecord={() => {
          setAddOpen(false);
          setRecordOpen(true);
        }}
      />
      <RecordSheet open={recordOpen} onClose={() => setRecordOpen(false)} board={board} notify={notify} />
      <EditSoundSheet sound={editing} onClose={() => setEditing(null)} board={board} notify={notify} />
      <ArrangeSheet open={arrangeOpen} onClose={() => setArrangeOpen(false)} board={board} notify={notify} />
      <HostSettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} board={board as Board} notify={notify} joinUrl={joinUrl} />

      {/* "sound is off" gate covers the board until the user clicks once */}
      {!audioReady && loaded && sounds.length > 0 && (
        <button
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 btn btn-primary !min-h-[52px] px-7 shadow-2xl"
          onClick={unlock}
        >
          <Volume2 size={18} /> Tap to turn on sound
        </button>
      )}

    </div>
  );
}

function StatusRow({ ok, label, value, onClick }: { ok: boolean; label: string; value: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className={cn('dot', ok ? 'ok' : 'warn')} />
      <span className="flex-1 text-sm text-[var(--text-2)]">{label}</span>
      <span className="text-sm font-medium">{value}</span>
    </>
  );
  return onClick ? (
    <button onClick={onClick} className="card px-4 py-3 flex items-center gap-3 text-left">{inner}</button>
  ) : (
    <div className="card px-4 py-3 flex items-center gap-3">{inner}</div>
  );
}

function LoadBar({ engine, sounds }: { engine: AudioEngine; sounds: Sound[] }) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => engine.subscribe(force), [engine]);
  const p = engine.loadProgress(sounds);
  if (!sounds.length || (p.done + p.failed === p.total)) {
    if (p.failed > 0) {
      return (
        <p className="text-xs text-[var(--danger)] m-0">
          {p.failed} sound{p.failed > 1 ? 's' : ''} could not load.{' '}
          <button className="underline" onClick={() => void engine.retryFailed(sounds)}>Retry</button>
        </p>
      );
    }
    return null;
  }
  return (
    <div className="text-xs text-[var(--text-3)]">
      <div className="progress mb-2"><div style={{ width: `${(p.done / p.total) * 100}%` }} /></div>
      Preparing sounds {p.done}/{p.total}
    </div>
  );
}
