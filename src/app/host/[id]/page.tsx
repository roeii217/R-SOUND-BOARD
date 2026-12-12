'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'next/navigation';
import confetti from 'canvas-confetti';
import { Volume2, WifiOff } from 'lucide-react';
import {
  Sound,
  Category,
  DevicePresence,
  PlaybackMode,
  ScheduledSound,
  ConnectionStatus,
} from '../../../lib/types/soundboard';
import { AudioEngine } from '../../../lib/audio/audio-engine';
import { RealtimeManager } from '../../../lib/supabase/realtime';
import { DEFAULT_CATEGORIES, getDefaultSounds } from '../../../lib/presets/default-sounds';
import { HostHeader } from '../../../components/host/HostHeader';
import { AudioVisualizer } from '../../../components/host/AudioVisualizer';
import { SoundGrid } from '../../../components/host/SoundGrid';
import { ScheduledQueue } from '../../../components/host/ScheduledQueue';
import { DelaySelector } from '../../../components/ui/DelaySelector';
import { QRCodeModal } from '../../../components/host/QRCodeModal';
import { SoundboardManagerModal } from '../../../components/host/SoundboardManagerModal';
import { InstallGuideModal } from '../../../components/pwa/InstallGuideModal';

function getStableHostDeviceId(roomId: string): string {
  if (typeof window !== 'undefined') {
    try {
      const key = `echoboard_host_id_${roomId}`;
      let id = sessionStorage.getItem(key);
      if (!id) {
        id = `host-${Math.random().toString(36).substring(2, 9)}`;
        sessionStorage.setItem(key, id);
      }
      return id;
    } catch {}
  }
  return `host-${Math.random().toString(36).substring(2, 9)}`;
}

export default function HostScreen() {
  const params = useParams();
  const roomId = (params?.id as string)?.toUpperCase() || 'ECHO-DEFAULT';

  // Room State
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [categories, setCategories] = useState<Category[]>(DEFAULT_CATEGORIES);
  const [devices, setDevices] = useState<DevicePresence[]>([]);
  const [activeSoundIds, setActiveSoundIds] = useState<Set<string>>(new Set());
  const [scheduledQueue, setScheduledQueue] = useState<ScheduledSound[]>([]);
  const [selectedDelay, setSelectedDelay] = useState<number>(0);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState<boolean>(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');

  // Audio Controls State
  const [volume, setVolume] = useState<number>(0.8);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('polyphonic');

  // Modals
  const [showQRModal, setShowQRModal] = useState<boolean>(false);
  const [showManagerModal, setShowManagerModal] = useState<boolean>(false);
  const [showInstallGuide, setShowInstallGuide] = useState<boolean>(false);

  // References (always keep fresh soundsRef for Realtime callbacks)
  const soundsRef = useRef<Sound[]>(sounds);
  soundsRef.current = sounds;

  const realtimeRef = useRef<RealtimeManager | null>(null);
  const activeSoundTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const markActive = useCallback((soundId: string, duration?: number) => {
    setActiveSoundIds((prev) => new Set(prev).add(soundId));
    const existing = activeSoundTimersRef.current.get(soundId);
    if (existing) clearTimeout(existing);
    const ms = Math.max(500, (duration || 2.0) * 1000 + 300);
    const t = setTimeout(() => {
      setActiveSoundIds((prev) => {
        const next = new Set(prev);
        next.delete(soundId);
        return next;
      });
      activeSoundTimersRef.current.delete(soundId);
    }, ms);
    activeSoundTimersRef.current.set(soundId, t);
  }, []);

  // 1. Initialize Sounds and Audio Engine
  useEffect(() => {
    let mounted = true;

    const loadRoomSounds = async () => {
      try {
        const res = await fetch(`/api/rooms/${roomId}/sounds`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (mounted && data.sounds && data.sounds.length > 0) {
            setSounds(data.sounds);
            if (data.categories) setCategories(data.categories);
            return;
          }
        }
      } catch (err) {
        console.warn('Room sound fetch error, using defaults:', err);
      }
      const defaultSounds = await getDefaultSounds(roomId);
      if (mounted) setSounds(defaultSounds);
    };

    loadRoomSounds();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadRoomSounds();
      }
    };
    window.addEventListener('visibilitychange', handleVisibility);

    const engine = AudioEngine.getInstance();
    setVolume(engine.getVolume());
    setIsMuted(engine.getIsMuted());
    setPlaybackMode(engine.getPlaybackMode());
    engine.setOnNeedsUnlock(() => {
      if (mounted) setNeedsAudioUnlock(true);
    });

    const ctx = engine.init();
    if (ctx.state === 'suspended') {
      setNeedsAudioUnlock(true);
    }

    const unlockAudio = () => {
      engine.resume().then((ok) => {
        if (mounted && ok) {
          setNeedsAudioUnlock(false);
        }
      });
    };

    // Keep listening until AudioContext is genuinely running
    window.addEventListener('pointerdown', unlockAudio, { capture: true });
    window.addEventListener('keydown', unlockAudio, { capture: true });

    return () => {
      mounted = false;
      engine.setOnNeedsUnlock(null);
      window.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pointerdown', unlockAudio, { capture: true });
      window.removeEventListener('keydown', unlockAudio, { capture: true });
      activeSoundTimersRef.current.forEach(clearTimeout);
    };
  }, [roomId]);

  // 2. Setup Realtime
  useEffect(() => {
    const hostDeviceId = getStableHostDeviceId(roomId);
    const hostDevice: DevicePresence = {
      id: hostDeviceId,
      name: 'Computer Host',
      type: 'host',
      joinedAt: Date.now(),
      os: 'Desktop',
    };

    const realtime = new RealtimeManager(roomId, hostDevice, {
      onPlaySound: (msg) => {
        const engine = AudioEngine.getInstance();
        const matched = soundsRef.current.find((s) => s.id === msg.soundId);
        const soundDuration = matched?.duration;

        if (msg.delay && msg.delay > 0 && msg.scheduleId) {
          const delayMs = msg.delay * 1000;
          const newItem: ScheduledSound = {
            scheduleId: msg.scheduleId,
            sound: {
              id: msg.soundId,
              name: msg.name,
              audioUrl: msg.audioUrl,
              color: matched?.color,
              volume: msg.volume,
              loop: msg.loop,
              roomId,
              orderIndex: 0,
            },
            delayMs,
            scheduledAt: Date.now(),
            endsAt: Date.now() + delayMs,
          };
          setScheduledQueue((prev) => {
            if (prev.some((i) => i.scheduleId === msg.scheduleId)) return prev;
            return [...prev, newItem];
          });

          engine.schedulePlay({
            scheduleId: msg.scheduleId,
            delayMs,
            soundId: msg.soundId,
            audioUrl: msg.audioUrl,
            volume: msg.volume,
            loop: msg.loop,
            playbackMode: msg.playbackMode,
            onPlay: () => {
              setScheduledQueue((prev) => prev.filter((i) => i.scheduleId !== msg.scheduleId));
              markActive(msg.soundId, soundDuration);
            },
          });
        } else {
          void engine.play({
            soundId: msg.soundId,
            audioUrl: msg.audioUrl,
            volume: msg.volume,
            loop: msg.loop,
            playbackMode: msg.playbackMode,
          });
          markActive(msg.soundId, soundDuration);

          try {
            confetti({
              particleCount: 20,
              spread: 45,
              origin: { y: 0.9 },
              colors: ['#6366f1', '#10b981', '#06b6d4', '#f97316'],
            });
          } catch {}
        }
      },

      onStopSound: (msg) => {
        const engine = AudioEngine.getInstance();
        if (msg.all) {
          engine.stopAll();
          setActiveSoundIds(new Set());
          setScheduledQueue([]);
          activeSoundTimersRef.current.forEach(clearTimeout);
          activeSoundTimersRef.current.clear();
        } else if (msg.soundId) {
          engine.stop(msg.soundId);
          const t = activeSoundTimersRef.current.get(msg.soundId);
          if (t) {
            clearTimeout(t);
            activeSoundTimersRef.current.delete(msg.soundId);
          }
          setActiveSoundIds((prev) => {
            const next = new Set(prev);
            next.delete(msg.soundId!);
            return next;
          });
        }
      },

      onCancelScheduled: (msg) => {
        const engine = AudioEngine.getInstance();
        engine.cancelScheduled(msg.scheduleId);
        setScheduledQueue((prev) => prev.filter((i) => i.scheduleId !== msg.scheduleId));
      },

      onVolumeChange: (msg) => {
        const engine = AudioEngine.getInstance();
        engine.setVolume(msg.volume);
        engine.setMuted(msg.isMuted);
        setVolume(msg.volume);
        setIsMuted(msg.isMuted);
      },

      onSoundboardSync: (msg) => {
        if (msg.sounds && msg.sounds.length > 0) setSounds(msg.sounds);
        if (msg.categories && msg.categories.length > 0) setCategories(msg.categories);
      },

      onPresenceChange: (devs) => {
        setDevices(devs);
      },

      onConnectionStateChange: (status) => {
        setConnectionStatus(status);
      },
    });

    realtime.connect();
    realtimeRef.current = realtime;

    return () => {
      realtime.disconnect();
    };
  }, [roomId, markActive]);

  // Audio Playback Handlers (host local buttons)
  const handlePlaySound = (sound: Sound) => {
    const engine = AudioEngine.getInstance();
    const effectiveDelay = selectedDelay > 0 ? selectedDelay : (sound.delay || 0);

    if (effectiveDelay > 0) {
      const scheduleId = `host-${sound.id}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const delayMs = effectiveDelay * 1000;
      const newItem: ScheduledSound = {
        scheduleId,
        sound,
        delayMs,
        scheduledAt: Date.now(),
        endsAt: Date.now() + delayMs,
      };
      setScheduledQueue((prev) => [...prev, newItem]);

      realtimeRef.current?.sendPlaySound({
        soundId: sound.id,
        audioUrl: sound.audioUrl,
        name: sound.name,
        volume: sound.volume,
        loop: sound.loop,
        timestamp: Date.now(),
        delay: effectiveDelay,
        scheduleId,
      });

      engine.schedulePlay({
        scheduleId,
        delayMs,
        soundId: sound.id,
        audioUrl: sound.audioUrl,
        volume: sound.volume,
        loop: sound.loop,
        onPlay: () => {
          setScheduledQueue((prev) => prev.filter((i) => i.scheduleId !== scheduleId));
          markActive(sound.id, sound.duration);
        },
      });
    } else {
      void engine.play({
        soundId: sound.id,
        audioUrl: sound.audioUrl,
        volume: sound.volume,
        loop: sound.loop,
      });
      markActive(sound.id, sound.duration);

      realtimeRef.current?.sendPlaySound({
        soundId: sound.id,
        audioUrl: sound.audioUrl,
        name: sound.name,
        volume: sound.volume,
        loop: sound.loop,
        timestamp: Date.now(),
      });
    }
  };

  const handleStopSound = (sound: Sound) => {
    const engine = AudioEngine.getInstance();
    engine.stop(sound.id);

    const t = activeSoundTimersRef.current.get(sound.id);
    if (t) {
      clearTimeout(t);
      activeSoundTimersRef.current.delete(sound.id);
    }

    setActiveSoundIds((prev) => {
      const next = new Set(prev);
      next.delete(sound.id);
      return next;
    });

    realtimeRef.current?.sendStopSound({ soundId: sound.id });
  };

  const handleStopAll = () => {
    const engine = AudioEngine.getInstance();
    engine.stopAll();
    setActiveSoundIds(new Set());

    scheduledQueue.forEach((item) => {
      engine.cancelScheduled(item.scheduleId);
      realtimeRef.current?.sendCancelScheduled({ scheduleId: item.scheduleId });
    });
    setScheduledQueue([]);
    activeSoundTimersRef.current.forEach(clearTimeout);
    activeSoundTimersRef.current.clear();
    realtimeRef.current?.sendStopSound({ all: true });
  };

  const handleCancelScheduled = (scheduleId: string) => {
    AudioEngine.getInstance().cancelScheduled(scheduleId);
    setScheduledQueue((prev) => prev.filter((i) => i.scheduleId !== scheduleId));
    realtimeRef.current?.sendCancelScheduled({ scheduleId });
  };

  const handleCancelAllScheduled = () => {
    scheduledQueue.forEach((item) => {
      AudioEngine.getInstance().cancelScheduled(item.scheduleId);
      realtimeRef.current?.sendCancelScheduled({ scheduleId: item.scheduleId });
    });
    setScheduledQueue([]);
  };

  const handleVolumeChange = (vol: number) => {
    AudioEngine.getInstance().setVolume(vol);
    setVolume(vol);
    realtimeRef.current?.sendVolumeChange({ volume: vol, isMuted });
  };

  const handleMuteToggle = () => {
    const nextMuted = !isMuted;
    AudioEngine.getInstance().setMuted(nextMuted);
    setIsMuted(nextMuted);
    realtimeRef.current?.sendVolumeChange({ volume, isMuted: nextMuted });
  };

  const handlePlaybackModeChange = (mode: PlaybackMode) => {
    AudioEngine.getInstance().setPlaybackMode(mode);
    setPlaybackMode(mode);
  };

  const handleAddSound = async (newSound: Sound) => {
    const localUpdated = [...sounds.filter((s) => s.id !== newSound.id), newSound];
    setSounds(localUpdated);
    let finalSounds = localUpdated;

    try {
      const res = await fetch(`/api/rooms/${roomId}/sounds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sound: newSound }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.sounds) && data.sounds.length > 0) {
          finalSounds = data.sounds;
          setSounds(finalSounds);
        }
      }
    } catch (err) {
      console.warn('Failed to save sound to server:', err);
    }
    realtimeRef.current?.sendSoundboardSync({ sounds: finalSounds, categories });
  };

  const handleDeleteSound = async (soundId: string) => {
    const updated = sounds.filter((s) => s.id !== soundId);
    setSounds(updated);
    try {
      await fetch(`/api/rooms/${roomId}/sounds`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ soundId }),
      });
    } catch (err) {
      console.warn('Failed to delete sound on server:', err);
    }
    realtimeRef.current?.sendSoundboardSync({ sounds: updated, categories });
  };

  const handleRenameSound = (soundId: string, newName: string) => {
    const updated = sounds.map((s) => (s.id === soundId ? { ...s, name: newName } : s));
    setSounds(updated);
    realtimeRef.current?.sendSoundboardSync({ sounds: updated, categories });
  };

  const handleImportSounds = (importedSounds: Sound[], importedCategories: Category[]) => {
    setSounds(importedSounds);
    setCategories(importedCategories);
    realtimeRef.current?.sendSoundboardSync({
      sounds: importedSounds,
      categories: importedCategories,
    });
  };

  const handleResetDefaults = async () => {
    const defaults = await getDefaultSounds(roomId);
    setSounds(defaults);
    setCategories(DEFAULT_CATEGORIES);
    realtimeRef.current?.sendSoundboardSync({
      sounds: defaults,
      categories: DEFAULT_CATEGORIES,
    });
  };

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {needsAudioUnlock && (
        <div
          onClick={() => {
            AudioEngine.getInstance().resume().then((ok) => {
              if (ok) setNeedsAudioUnlock(false);
            });
          }}
          className="bg-amber-500/20 border-b border-amber-500/40 text-amber-300 px-4 py-3 text-center text-xs font-bold cursor-pointer hover:bg-amber-500/30 transition-colors animate-pulse flex items-center justify-center gap-2"
        >
          <Volume2 className="w-4 h-4 shrink-0" />
          <span>Click anywhere on this computer screen to enable speaker output for remote sounds!</span>
        </div>
      )}

      {connectionStatus !== 'connected' && (
        <div
          onClick={() => realtimeRef.current?.reconnectNow()}
          className="bg-red-500/15 border-b border-red-500/30 text-red-300 px-4 py-1.5 text-center text-xs font-medium cursor-pointer hover:bg-red-500/25 flex items-center justify-center gap-2"
        >
          <WifiOff className="w-3.5 h-3.5" />
          <span>
            {connectionStatus === 'reconnecting' ? 'Reconnecting realtime relay...' : 'Connection lost — click to reconnect'}
          </span>
        </div>
      )}

      <HostHeader
        roomId={roomId}
        devices={devices}
        volume={volume}
        isMuted={isMuted}
        playbackMode={playbackMode}
        scheduledCount={scheduledQueue.length}
        onVolumeChange={handleVolumeChange}
        onMuteToggle={handleMuteToggle}
        onPlaybackModeChange={handlePlaybackModeChange}
        onStopAll={handleStopAll}
        onOpenQRCode={() => setShowQRModal(true)}
        onOpenManager={() => setShowManagerModal(true)}
        onOpenInstallGuide={() => setShowInstallGuide(true)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-5">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
            <span>Audio Output Level</span>
            <span>Room {roomId}</span>
          </div>
          <AudioVisualizer />
        </div>

        <DelaySelector
          selectedDelay={selectedDelay}
          onSelectDelay={setSelectedDelay}
        />

        {scheduledQueue.length > 0 && (
          <ScheduledQueue
            queue={scheduledQueue}
            onCancel={handleCancelScheduled}
            onCancelAll={handleCancelAllScheduled}
          />
        )}

        <div className="pt-1">
          <SoundGrid
            sounds={sounds}
            categories={categories}
            activeSoundIds={activeSoundIds}
            onPlaySound={handlePlaySound}
            onStopSound={handleStopSound}
            onDeleteSound={handleDeleteSound}
            onRenameSound={handleRenameSound}
            onOpenAddModal={() => setShowManagerModal(true)}
            isController={false}
          />
        </div>
      </main>

      <QRCodeModal isOpen={showQRModal} onClose={() => setShowQRModal(false)} roomId={roomId} />

      <SoundboardManagerModal
        isOpen={showManagerModal}
        onClose={() => setShowManagerModal(false)}
        roomId={roomId}
        sounds={sounds}
        categories={categories}
        onAddSound={handleAddSound}
        onImportSounds={handleImportSounds}
        onResetDefaults={handleResetDefaults}
      />

      <InstallGuideModal isOpen={showInstallGuide} onClose={() => setShowInstallGuide(false)} />
    </div>
  );
}
