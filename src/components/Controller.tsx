'use client';

import { useEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import Link from 'next/link';
import { AlertTriangle, Mic, Plus, Settings, Square, Volume2, VolumeX, Wifi, WifiOff, Circle, Monitor } from 'lucide-react';
import { useBoard, type Board } from '@/hooks/useBoard';
import { useRoomChannel } from '@/hooks/useRoomChannel';
import { useLocalSettings } from '@/lib/local-settings';
import { sendReliable, resolveAck, type Delivery } from '@/lib/delivery';
import { VoiceSender, voiceSupported, type VoiceState } from '@/lib/voice';
import { forgetRoom } from '@/lib/supabase';
import type { Cmd, Sound } from '@/lib/types';
import { cn, getDeviceName, formatCode } from '@/lib/utils';
import { Board as SoundBoard, type TileStatus } from './Board';
import { AddSoundSheet, Field, RecordSheet, Switch } from './sheets';
import { Sheet, Logo, useToast } from './ui';
import { InstallSection } from './Install';
import type { Session } from './RoomSession';

type Notify = (text: string, kind?: 'info' | 'error' | 'ok') => void;

export function ControllerView({ session }: { session: Session }) {
  const notify = useToast();
  const [settings, updateSettings] = useLocalSettings();
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const deviceId = session.deviceId;
  const deviceName = useMemo(() => getDeviceName(), []);

  const sendRef = useRef<((c: Cmd) => Promise<boolean>) | null>(null);
  const notifyOthers = useRef(() => {
    void sendRef.current?.({ type: 'board_changed', from: deviceId });
  }).current;

  const board = useBoard(session.room, session.userId, notifyOthers);
  const { room, sounds, categories, layout, loaded, accessLost } = board;
  const boardRef = useRef(board);
  boardRef.current = board;
  const soundsRef = useRef<Sound[]>([]);
  soundsRef.current = sounds;

  const [tileStatus, setTileStatus] = useState<Record<string, TileStatus>>({});
  const [hostPlaying, setHostPlaying] = useState<Record<string, number>>({});
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const channel = useRoomChannel({
    roomId: room.id,
    role: 'controller',
    deviceId,
    name: deviceName,
    onCmd: (cmd) => handleCmd(cmd),
    onConnected: () => void boardRef.current.refresh(),
  });
  sendRef.current = channel.send;

  const voiceRef = useRef<VoiceSender | null>(null);
  if (!voiceRef.current) {
    voiceRef.current = new VoiceSender(
      deviceId,
      (c) => sendRef.current?.(c) ?? Promise.resolve(false),
      () => {
        setVoiceState(voiceRef.current!.state);
        setVoiceError(voiceRef.current!.error?.message ?? null);
      },
    );
  }

  const hostId = channel.hostId;
  const hostOnline = channel.hostOnline;
  const hostAudioReady = channel.hostAudioReady;

  // If the computer goes away, drop the voice link and clear pending "live" state.
  useEffect(() => {
    if (!hostOnline) {
      voiceRef.current?.close('host left');
      setLive(false);
    }
  }, [hostOnline]);

  useEffect(() => () => voiceRef.current?.close('unmount', false, true), []);

  /* ---------------------------- command handling ---------------------------- */

  function handleCmd(cmd: Cmd) {
    switch (cmd.type) {
      case 'ack':
        resolveAck(cmd.nonce, { ok: cmd.ok, error: cmd.error });
        return;
      case 'rtc':
        void voiceRef.current?.handleSignal(cmd);
        return;
      case 'status':
        setHostPlaying(cmd.playing);
        return;
      case 'board_changed':
        void boardRef.current.refresh();
        return;
      default:
        return;
    }
  }

  /* -------------------------------- playing -------------------------------- */

  const setStatus = (id: string, s: TileStatus) => setTileStatus((prev) => ({ ...prev, [id]: s }));

  const playSound = (sound: Sound) => {
    if (!hostOnline) {
      notify('The computer is not online right now. Open the room on the computer.', 'error');
      setStatus(sound.id, 'failed');
      return;
    }
    if (settings.haptics && navigator.vibrate) navigator.vibrate(8);
    void sendReliable(
      (c) => channel.send(c),
      (nonce) => ({ type: 'play', soundId: sound.id, nonce, from: deviceId }),
      {
        onState: (state: Delivery) => {
          if (state === 'sending') setStatus(sound.id, 'sending');
          else if (state === 'delivered') setStatus(sound.id, 'idle');
          else setStatus(sound.id, 'failed');
        },
      },
    ).then((r) => {
      if (r.delivery === 'delivered') return;
      if (r.error === 'audio_locked') {
        notify('The computer needs one click to turn on sound.', 'error');
      } else if (r.error === 'not_found') {
        notify('That sound was removed. Pull to refresh.', 'error');
        void boardRef.current.refresh();
      } else if (r.delivery === 'offline') {
        notify('No connection right now. Your tap was not sent. Try again.', 'error');
      } else {
        notify('Not confirmed by the computer. The connection may be weak. Tap again.', 'error');
      }
    });
  };

  const stopAll = () => {
    void sendReliable(
      (c) => channel.send(c),
      (nonce) => ({ type: 'stop_all', nonce, from: deviceId }),
    ).then((r) => {
      if (r.delivery !== 'delivered') notify('Stop was not confirmed. Tap again.', 'error');
    });
  };

  const onMaster = (volume: number, muted: boolean) => {
    void board.updateRoom({ master_volume: volume, muted }, { silent: true }).catch(() => undefined);
    void sendReliable(
      (c) => channel.send(c),
      (nonce) => ({ type: 'master', volume, muted, from: deviceId }),
      { attempts: 3 },
    );
  };

  /* ------------------------------ push to talk ------------------------------ */

  const pressTalk = () => {
    if (!hostId || !hostOnline) {
      notify('The computer is not online, so voice cannot be sent.', 'error');
      return;
    }
    if (!voiceSupported()) {
      notify('Live voice is not supported in this browser. Try Safari or Chrome.', 'error');
      return;
    }
    if (settings.haptics && navigator.vibrate) navigator.vibrate(15);
    setLive(true);
    const v = voiceRef.current!;
    // Starts the microphone inside this tap (iOS requires that), then opens the link.
    v.open(hostId).catch(() => {
      setLive(false);
    });
    v.setTalking(true);
  };

  const releaseTalk = () => {
    const v = voiceRef.current!;
    if (!v.active && !live) return;
    setLive(false);
    v.setTalking(false);
    v.releaseSoon(settings.pttKeepWarmSec);
  };

  const talkPointer = {
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* not all browsers allow capture here */
      }
      if (settings.pttMode === 'toggle') {
        if (live) releaseTalk();
        else pressTalk();
      } else {
        pressTalk();
      }
    },
    onPointerUp: () => {
      if (settings.pttMode === 'hold') releaseTalk();
    },
    onPointerCancel: () => {
      if (settings.pttMode === 'hold') releaseTalk();
    },
    onLostPointerCapture: () => {
      if (settings.pttMode === 'hold') releaseTalk();
    },
  };

  /* ------------------------------------ UI ------------------------------------ */

  const talkLabel = (() => {
    if (voiceState === 'failed') return voiceError ?? 'Voice link lost. Press to reconnect.';
    if (voiceState === 'unsupported') return 'Voice is not supported in this browser';
    if (live && voiceState === 'talking') return 'LIVE · release to stop';
    if (live && voiceState === 'requesting') return 'Allow the microphone…';
    if (live) return 'Connecting…';
    if (voiceState === 'ready') return settings.pttMode === 'toggle' ? 'Tap to talk' : 'Hold to talk';
    return settings.pttMode === 'toggle' ? 'Tap to talk' : 'Hold to talk';
  })();

  const connection = channel.status;
  const connectionOk = connection === 'connected';

  if (accessLost) {
    return (
      <div className="min-h-dvh grid place-items-center p-6 text-center">
        <div>
          <p className="text-lg font-semibold">You are no longer in this room</p>
          <Link href="/" className="btn btn-primary mt-4" onClick={() => forgetRoom('controller')}>Back to start</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--bg)]">
      {/* header */}
      <header className="safe-top sticky top-0 z-30 px-4 pb-3 pt-3 backdrop-blur-xl bg-[rgba(7,7,11,0.7)] border-b border-[var(--border)]">
        <div className="flex items-center gap-3">
          <Logo size={32} />
          <div className="min-w-0 flex-1">
            <p className="m-0 font-semibold truncate leading-tight">{room.name}</p>
            <p className="m-0 text-[11px] text-[var(--text-3)] font-mono tracking-wider">{formatCode(room.code)}</p>
          </div>
          <span className="pill !py-1.5 !px-2.5 !text-xs" aria-live="polite">
            {connectionOk ? <Wifi size={13} /> : <WifiOff size={13} />}
            {connectionOk ? (hostOnline ? (hostAudioReady ? 'Computer ready' : 'Needs a click') : 'Computer off') : connection === 'offline' ? 'Offline' : 'Reconnecting'}
          </span>
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings"><Settings size={20} /></button>
        </div>
      </header>

      {/* status banners */}
      <div className="px-4 pt-3 flex flex-col gap-2">
        {!connectionOk && (
          <Banner tone="warn" title={connection === 'offline' ? 'You are offline' : 'Reconnecting to the room…'} body="Taps are retried for a few seconds, and you are told if one does not get through." action={<button className="btn !min-h-[34px] text-xs" onClick={() => channel.reconnect()}>Retry now</button>} />
        )}
        {connectionOk && !hostOnline && (
          <Banner tone="warn" title="The computer is not connected" body="Open this room on the computer to start playing sounds." />
        )}
        {connectionOk && hostOnline && !hostAudioReady && (
          <Banner tone="warn" title="The computer needs one click" body="Ask someone at the computer to tap “Turn on sound”." />
        )}
      </div>

      {/* board */}
      <main className="flex-1 px-4 pt-4 pb-[calc(230px+env(safe-area-inset-bottom))]">
        {!loaded ? (
          <div className="grid place-items-center py-24 text-[var(--text-2)] text-sm">Loading sounds…</div>
        ) : (
          <SoundBoard
            sounds={sounds}
            categories={categories}
            layout={{ ...layout, columnsDesktop: layout.columnsMobile }}
            playing={hostPlaying}
            statusOf={(id) => tileStatus[id] ?? 'idle'}
            onPress={(s) => playSound(s)}
            onEdit={undefined}
            triggerOn={settings.triggerOn}
            onRelease={(s) => playSound(s)}
            onAdd={() => setAddOpen(true)}
            dense
          />
        )}
        {loaded && sounds.length === 0 && (
          <div className="card p-6 text-center mt-4 fade-in">
            <p className="font-semibold m-0">No sounds yet</p>
            <p className="text-sm text-[var(--text-2)] mt-2">Upload from your Photos, or record one with the microphone.</p>
            <div className="mt-4 flex gap-2 justify-center">
              <button className="btn btn-primary" onClick={() => setAddOpen(true)}><Plus size={16} /> Add sound</button>
            </div>
          </div>
        )}
      </main>

      {/* dock: volume, push to talk, record, stop */}
      <div className="fixed bottom-0 inset-x-0 z-30 safe-bottom px-3 pt-3 pb-3 bg-[linear-gradient(to_top,var(--bg)_70%,transparent)]">
        <div className="max-w-xl mx-auto flex flex-col gap-3">
          <div className="card px-3 py-2 flex items-center gap-3 !rounded-2xl">
            <button className={cn('icon-btn !w-9 !h-9', room.muted && 'text-[var(--danger)]')} onClick={() => onMaster(room.master_volume, !room.muted)} aria-label={room.muted ? 'Unmute' : 'Mute'}>
              {room.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={room.master_volume}
              style={{ ['--fill' as string]: `${room.master_volume * 100}%` }}
              onChange={(e) => board.updateRoom({ master_volume: Number(e.target.value) }, { silent: true }).catch(() => undefined)}
              onPointerUp={(e) => onMaster(Number((e.target as HTMLInputElement).value), room.muted)}
              onKeyUp={(e) => onMaster(Number((e.target as HTMLInputElement).value), room.muted)}
              aria-label="Volume"
            />
            <span className="font-mono text-xs w-9 text-right tabular-nums text-[var(--text-2)]">{room.muted ? 'mute' : Math.round(room.master_volume * 100)}</span>
          </div>

          <div className="flex items-stretch gap-2">
            <button
              {...talkPointer}
              className={cn('ptt flex-1 no-select', live && 'is-live')}
              aria-pressed={live}
              aria-label="Push to talk"
              disabled={!hostOnline}
            >
              {live && <span className="ptt-ring" aria-hidden />}
              <Mic size={22} />
              <span className="text-base">{talkLabel}</span>
            </button>
            <div className="flex flex-col gap-2 justify-between">
              <button className="btn btn-icon !w-[52px] !min-h-[52px] !rounded-2xl" onClick={() => setRecordOpen(true)} aria-label="Record a sound">
                <Circle size={18} className="text-[#f87171]" fill="#f87171" />
              </button>
              <button className="btn btn-icon !w-[52px] !min-h-[52px] !rounded-2xl" onClick={() => setAddOpen(true)} aria-label="Add a sound">
                <Plus size={20} />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-[var(--text-3)] px-1">
            <button className="flex items-center gap-1.5 hover:text-[var(--text)]" onClick={stopAll}>
              <Square size={12} fill="currentColor" /> Stop all sounds
            </button>
            <span className="flex items-center gap-1.5">
              <Monitor size={12} /> {channel.controllers.length + (hostOnline ? 1 : 0)} device{channel.controllers.length + (hostOnline ? 1 : 0) === 1 ? '' : 's'} in room
            </span>
          </div>
        </div>
      </div>

      <AddSoundSheet open={addOpen} onClose={() => setAddOpen(false)} board={board as Board} notify={notify} onRecord={() => { setAddOpen(false); setRecordOpen(true); }} />
      <RecordSheet open={recordOpen} onClose={() => setRecordOpen(false)} board={board as Board} notify={notify} />
      <ControllerSettings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        update={updateSettings}
        board={board as Board}
        notify={notify}
        leaving={leaving}
        setLeaving={setLeaving}
      />
    </div>
  );
}

function Banner({ tone, title, body, action }: { tone: 'warn' | 'info'; title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="card px-4 py-3 flex items-start gap-3 fade-in !rounded-2xl border-[rgba(250,204,21,0.25)]" role="status">
      <AlertTriangle size={18} className="text-[var(--warn)] shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="m-0 text-sm font-semibold">{title}</p>
        <p className="m-0 text-xs text-[var(--text-2)] mt-0.5">{body}</p>
      </div>
      {action}
    </div>
  );
}

function ControllerSettings({
  open,
  onClose,
  settings,
  update,
  board,
  notify,
  leaving,
  setLeaving,
}: {
  open: boolean;
  onClose: () => void;
  settings: ReturnType<typeof useLocalSettings>[0];
  update: ReturnType<typeof useLocalSettings>[1];
  board: Board;
  notify: Notify;
  leaving: boolean;
  setLeaving: (v: boolean) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Phone settings">
      <Field label="Trigger a sound on">
        <div className="grid grid-cols-2 gap-2">
          {(['press', 'release'] as const).map((v) => (
            <button key={v} onClick={() => update({ triggerOn: v })} aria-pressed={settings.triggerOn === v} className={cn('rounded-2xl p-3 text-sm font-semibold border', settings.triggerOn === v ? 'border-[var(--accent)] bg-[rgba(139,124,255,0.12)]' : 'border-[var(--border)] bg-[var(--surface)]')}>
              {v === 'press' ? 'Touch down' : 'Lift finger'}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Push to talk">
        <div className="grid grid-cols-2 gap-2">
          {(['hold', 'toggle'] as const).map((v) => (
            <button key={v} onClick={() => update({ pttMode: v })} aria-pressed={settings.pttMode === v} className={cn('rounded-2xl p-3 text-sm font-semibold border', settings.pttMode === v ? 'border-[var(--accent)] bg-[rgba(139,124,255,0.12)]' : 'border-[var(--border)] bg-[var(--surface)]')}>
              {v === 'hold' ? 'Hold to talk' : 'Tap on / off'}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Keep voice ready after release">
        <div className="grid grid-cols-4 gap-2">
          {[0, 15, 45, 120].map((s) => (
            <button key={s} onClick={() => update({ pttKeepWarmSec: s })} aria-pressed={settings.pttKeepWarmSec === s} className={cn('rounded-xl py-2 text-sm font-semibold border', settings.pttKeepWarmSec === s ? 'border-[var(--accent)] bg-[rgba(139,124,255,0.12)]' : 'border-[var(--border)] bg-[var(--surface)]')}>
              {s === 0 ? 'Off' : s >= 60 ? `${s / 60}m` : `${s}s`}
            </button>
          ))}
        </div>
        <span className="block text-xs text-[var(--text-3)] mt-2">Keeps the microphone connection warm so the next press starts instantly.</span>
      </Field>

      <div className="flex items-center justify-between card p-4">
        <div>
          <p className="m-0 font-medium">Haptic feedback</p>
          <p className="m-0 text-xs text-[var(--text-3)]">Short vibration on press (Android; iPhone ignores this)</p>
        </div>
        <Switch checked={settings.haptics} onChange={(v) => update({ haptics: v })} label="Haptic feedback" />
      </div>

      <InstallSection />

      <div className="mt-2">
        <button
          className="btn btn-danger w-full"
          disabled={leaving}
          onClick={async () => {
            setLeaving(true);
            try {
              await board.leaveRoom();
              forgetRoom('controller');
              window.location.href = '/';
            } catch (e) {
              notify(`Could not leave: ${e instanceof Error ? e.message : 'error'}`, 'error');
              setLeaving(false);
            }
          }}
        >
          Leave this room
        </button>
      </div>
    </Sheet>
  );
}
