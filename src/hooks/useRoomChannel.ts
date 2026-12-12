'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabase } from '@/lib/supabase';
import type { ChannelStatus, Cmd, Peer, Role } from '@/lib/types';

interface Options {
  roomId: string;
  role: Role;
  deviceId: string;
  name: string;
  onCmd: (cmd: Cmd) => void;
  onPeerJoin?: () => void;
  /** (re)subscribed successfully; good moment to refetch state */
  onConnected?: () => void;
}

type Meta = { audioReady: boolean; voiceEnabled: boolean };

function readPeers(ch: RealtimeChannel): Peer[] {
  const state = ch.presenceState() as Record<string, Array<Partial<Peer>>>;
  const out: Peer[] = [];
  for (const metas of Object.values(state)) {
    const m = metas[metas.length - 1];
    if (m?.deviceId && m.role) {
      out.push({
        deviceId: m.deviceId,
        role: m.role,
        name: m.name ?? 'Device',
        audioReady: Boolean(m.audioReady),
        voiceEnabled: m.voiceEnabled !== false,
      });
    }
  }
  return out;
}

/**
 * Realtime room channel: broadcast commands + presence, with automatic reconnection
 * (exponential backoff) and recovery after network or tab changes.
 */
export function useRoomChannel(options: Options) {
  const { roomId, role, deviceId, name } = options;
  const [status, setStatus] = useState<ChannelStatus>('connecting');
  const [peers, setPeers] = useState<Peer[]>([]);

  const optsRef = useRef(options);
  optsRef.current = options;
  const channelRef = useRef<RealtimeChannel | null>(null);
  const metaRef = useRef<Meta>({ audioReady: false, voiceEnabled: true });
  const reconnectNowRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const sb = getSupabase();
    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: RealtimeChannel | null = null;

    const track = (ch: RealtimeChannel) => ch.track({ deviceId, role, name, ...metaRef.current });

    const teardown = () => {
      if (!current) return;
      const c = current;
      current = null;
      channelRef.current = null;
      void sb.removeChannel(c);
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      teardown();
      setPeers([]);
      setStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting');
      if (timer) clearTimeout(timer);
      const delay = Math.min(10_000, 1000 * 2 ** attempt);
      attempt += 1;
      timer = setTimeout(connect, delay);
    };

    function connect() {
      if (disposed) return;
      teardown();
      const ch = sb.channel(`room:${roomId}`, {
        config: { broadcast: { self: false, ack: false }, presence: { key: deviceId } },
      });
      current = ch;
      channelRef.current = ch;

      ch.on('broadcast', { event: 'cmd' }, ({ payload }) => {
        if (current === ch) optsRef.current.onCmd(payload as Cmd);
      })
        .on('presence', { event: 'sync' }, () => {
          if (current === ch) setPeers(readPeers(ch));
        })
        .on('presence', { event: 'join' }, () => {
          if (current === ch) optsRef.current.onPeerJoin?.();
        })
        .subscribe((s) => {
          if (disposed || current !== ch) return;
          if (s === 'SUBSCRIBED') {
            attempt = 0;
            setStatus('connected');
            void track(ch);
            optsRef.current.onConnected?.();
          } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') {
            scheduleReconnect();
          }
        });
    }

    const reconnectNow = () => {
      if (disposed) return;
      if (timer) clearTimeout(timer);
      attempt = 0;
      setStatus('reconnecting');
      connect();
    };
    reconnectNowRef.current = reconnectNow;

    const onOnline = () => reconnectNow();
    const onOffline = () => setStatus('offline');
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || disposed) return;
      if (!current || current.state !== 'joined') {
        reconnectNow();
      } else {
        void track(current);
        optsRef.current.onConnected?.();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    connect();

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      teardown();
    };
  }, [roomId, role, deviceId, name]);

  /** Sends one message. Resolves false if the socket is not open right now. */
  const send = useCallback(async (cmd: Cmd): Promise<boolean> => {
    const ch = channelRef.current;
    if (!ch || ch.state !== 'joined') return false;
    try {
      const res = await ch.send({ type: 'broadcast', event: 'cmd', payload: cmd });
      return res === 'ok';
    } catch {
      return false;
    }
  }, []);

  const isConnected = useCallback(() => channelRef.current?.state === 'joined', []);

  /** Tell everyone what this device can do right now (host: audio unlocked, voice allowed). */
  const setMeta = useCallback(
    (patch: Partial<Meta>) => {
      const next = { ...metaRef.current, ...patch };
      if (next.audioReady === metaRef.current.audioReady && next.voiceEnabled === metaRef.current.voiceEnabled) return;
      metaRef.current = next;
      const ch = channelRef.current;
      if (ch && ch.state === 'joined') void ch.track({ deviceId, role, name, ...next });
    },
    [deviceId, role, name],
  );

  const reconnect = useCallback(() => reconnectNowRef.current(), []);

  const derived = useMemo(() => {
    const host = peers.find((p) => p.role === 'host');
    return {
      hostOnline: Boolean(host),
      hostId: host?.deviceId ?? null,
      hostAudioReady: Boolean(host?.audioReady),
      hostVoiceEnabled: host ? host.voiceEnabled : true,
      hostName: host?.name ?? null,
      controllers: peers.filter((p) => p.role === 'controller'),
    };
  }, [peers]);

  return { status, peers, send, isConnected, setMeta, reconnect, ...derived };
}
