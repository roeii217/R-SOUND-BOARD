import { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabase, isSupabaseConfigured } from './client';
import {
  PlaySoundMessage,
  StopSoundMessage,
  VolumeMessage,
  SoundboardSyncMessage,
  PTTSignalMessage,
  PTTStateMessage,
  PTTAudioChunkMessage,
  CancelScheduledMessage,
  DevicePresence,
  ConnectionStatus,
} from '../types/soundboard';

export interface RoomEventHandlers {
  onPlaySound?: (msg: PlaySoundMessage) => void;
  onStopSound?: (msg: StopSoundMessage) => void;
  onVolumeChange?: (msg: VolumeMessage) => void;
  onSoundboardSync?: (msg: SoundboardSyncMessage) => void;
  onCancelScheduled?: (msg: CancelScheduledMessage) => void;
  onPTTSignal?: (msg: PTTSignalMessage) => void;
  onPTTState?: (msg: PTTStateMessage) => void;
  onPTTAudioChunk?: (msg: PTTAudioChunkMessage) => void;
  onPresenceChange?: (devices: DevicePresence[]) => void;
  onConnectionStateChange?: (status: ConnectionStatus) => void;
  onDeliveryWarning?: (message: string | null) => void;
}

function makeEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 8)}`;
}

export class RealtimeManager {
  private roomId: string;
  private device: DevicePresence;
  private channel: RealtimeChannel | null = null;
  private localBroadcast: BroadcastChannel | null = null;
  private sseEventSource: EventSource | null = null;
  private handlers: RoomEventHandlers = {};
  private activeDevices: Map<string, DevicePresence> = new Map();
  private isDestroyed: boolean = false;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  private lastSeq: number = 0;
  private lastServerActivityAt: number = 0;
  private sseHealthy: boolean = false;
  private connectionStatus: ConnectionStatus = 'connecting';
  private pollInFlight: boolean = false;

  // Deduplication across SSE, Poll, BroadcastChannel, and Supabase
  private seenEventIds: Map<string, number> = new Map();

  constructor(roomId: string, device: DevicePresence, handlers: RoomEventHandlers) {
    this.roomId = (roomId || 'ECHO-DEFAULT').trim().toUpperCase();
    this.device = device;
    this.handlers = handlers;
  }

  private setConnectionStatus(status: ConnectionStatus): void {
    if (this.connectionStatus !== status) {
      this.connectionStatus = status;
      this.handlers.onConnectionStateChange?.(status);
    }
  }

  public connect(): void {
    this.isDestroyed = false;
    this.setConnectionStatus('connecting');
    const supabase = getSupabase();

    // 1. Setup local browser BroadcastChannel (same-device tabs)
    if (typeof window !== 'undefined' && window.BroadcastChannel) {
      try {
        this.localBroadcast = new BroadcastChannel(`echoboard_${this.roomId}`);
        this.localBroadcast.onmessage = (event) => {
          const { type, payload, senderId } = event.data || {};
          if (senderId === this.device.id) return;
          this.handleIncomingEvent(type, payload);
        };
      } catch (e) {
        console.warn('BroadcastChannel not available:', e);
      }
    }

    // 2. Setup Server-Sent Events (SSE) with Auto-Reconnect
    this.setupSSE();

    // 3. Initial poll immediately so we get room presence & missed events without waiting
    this.pollOnce();

    // 4. Listen to browser lifecycle & network events (mobile lock/unlock, Wi-Fi switch)
    if (typeof window !== 'undefined') {
      window.addEventListener('visibilitychange', this.handleVisibilityOrFocus);
      window.addEventListener('focus', this.handleVisibilityOrFocus);
      window.addEventListener('pageshow', this.handleVisibilityOrFocus);
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('offline', this.handleOffline);
    }

    // 5. Setup Supabase Realtime if configured (all events routed through handleIncomingEvent for dedup)
    if (supabase && isSupabaseConfigured()) {
      this.channel = supabase.channel(`room:${this.roomId}`, {
        config: {
          broadcast: { self: false },
          presence: { key: this.device.id },
        },
      });

      this.channel
        .on('broadcast', { event: 'sound:play' }, ({ payload }) => this.handleIncomingEvent('sound:play', payload))
        .on('broadcast', { event: 'sound:stop' }, ({ payload }) => this.handleIncomingEvent('sound:stop', payload))
        .on('broadcast', { event: 'sound:volume' }, ({ payload }) => this.handleIncomingEvent('sound:volume', payload))
        .on('broadcast', { event: 'soundboard:sync' }, ({ payload }) => this.handleIncomingEvent('soundboard:sync', payload))
        .on('broadcast', { event: 'sound:cancel' }, ({ payload }) => this.handleIncomingEvent('sound:cancel', payload))
        .on('broadcast', { event: 'ptt:signal' }, ({ payload }) => this.handleIncomingEvent('ptt:signal', payload))
        .on('broadcast', { event: 'ptt:state' }, ({ payload }) => this.handleIncomingEvent('ptt:state', payload))
        .on('broadcast', { event: 'ptt:chunk' }, ({ payload }) => this.handleIncomingEvent('ptt:chunk', payload))
        .on('presence', { event: 'sync' }, () => {
          if (!this.channel) return;
          const state = this.channel.presenceState<{ device: DevicePresence }>();
          const devices: DevicePresence[] = [];
          Object.values(state).forEach((presences) => {
            presences.forEach((p) => {
              if (p.device) {
                this.activeDevices.set(p.device.id, p.device);
                devices.push(p.device);
              }
            });
          });
          this.emitPresenceUpdate();
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED' && this.channel) {
            await this.channel.track({ device: this.device });
          }
        });
    }

    // Register self in active devices
    this.activeDevices.set(this.device.id, this.device);
    this.emitPresenceUpdate();

    // Broadcast presence join to other peers
    void this.broadcastBoth('presence:join', this.device);

    // 6. Periodic heartbeat every 8 seconds so server/peers know device is alive
    this.heartbeatTimer = setInterval(() => {
      if (this.isDestroyed) return;
      void this.broadcastBoth('presence:join', this.device);
    }, 8000);

    // 7. Watchdog every 3 seconds: detects silent/zombie SSE drops (common on iOS Safari & Cloudflare Tunnel)
    this.watchdogTimer = setInterval(() => {
      if (this.isDestroyed) return;
      const now = Date.now();
      const staleMs = this.lastServerActivityAt > 0 ? now - this.lastServerActivityAt : 0;
      const isClosed = !this.sseEventSource || this.sseEventSource.readyState === EventSource.CLOSED;

      if (isClosed || (this.sseHealthy && staleMs > 15000) || (!this.sseHealthy && staleMs > 10000)) {
        this.sseHealthy = false;
        this.setConnectionStatus('reconnecting');
        this.ensureFallbackPolling(true);
        this.setupSSE();
      }
    }, 3000);
  }

  private setupSSE(): void {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined' || this.isDestroyed) return;

    if (this.sseEventSource) {
      try {
        this.sseEventSource.close();
      } catch {}
      this.sseEventSource = null;
    }

    try {
      const params = new URLSearchParams({
        roomId: this.roomId,
        deviceId: this.device.id,
        deviceType: this.device.type,
        deviceName: this.device.name,
        deviceOs: this.device.os || '',
        sinceSeq: String(this.lastSeq),
      });
      const streamUrl = `/api/realtime/stream?${params.toString()}`;
      this.sseEventSource = new EventSource(streamUrl);

      this.sseEventSource.onopen = () => {
        if (this.isDestroyed) return;
        this.lastServerActivityAt = Date.now();
        this.sseHealthy = true;
        this.setConnectionStatus('connected');
        this.handlers.onDeliveryWarning?.(null);
        this.ensureFallbackPolling(false);
        void this.broadcastBoth('presence:join', this.device);
      };

      this.sseEventSource.onmessage = (event) => {
        if (this.isDestroyed) return;
        this.lastServerActivityAt = Date.now();
        this.sseHealthy = true;
        this.setConnectionStatus('connected');
        this.ensureFallbackPolling(false);

        try {
          const data = JSON.parse(event.data);
          if (typeof data.seq === 'number' && data.seq > this.lastSeq) {
            this.lastSeq = data.seq;
          }

          if (data.type === 'connected' || data.type === 'ping') {
            if (Array.isArray(data.devices)) {
              this.syncDeviceList(data.devices);
            }
            return;
          }

          if (data.senderId === this.device.id) return;
          this.handleIncomingEvent(data.type, data.payload, data.seq);
        } catch {
          // Ignore malformed keepalive
        }
      };

      this.sseEventSource.onerror = () => {
        if (this.isDestroyed) return;
        this.sseHealthy = false;
        this.setConnectionStatus('reconnecting');
        this.ensureFallbackPolling(true);

        if (this.sseEventSource) {
          this.sseEventSource.close();
          this.sseEventSource = null;
        }
        if (!this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.setupSSE();
          }, 1500);
        }
      };
    } catch (e) {
      console.warn('SSE initialization error:', e);
      this.sseHealthy = false;
      this.ensureFallbackPolling(true);
    }
  }

  private ensureFallbackPolling(enable: boolean): void {
    if (enable) {
      if (!this.pollTimer && !this.isDestroyed) {
        this.pollTimer = setInterval(() => {
          void this.pollOnce();
        }, 900);
      }
    } else {
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    }
  }

  private async pollOnce(): Promise<void> {
    if (typeof window === 'undefined' || this.isDestroyed || this.pollInFlight) return;
    this.pollInFlight = true;

    try {
      const params = new URLSearchParams({
        roomId: this.roomId,
        deviceId: this.device.id,
        deviceType: this.device.type,
        deviceName: this.device.name,
        deviceOs: this.device.os || '',
        sinceSeq: String(this.lastSeq),
      });

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`/api/realtime/poll?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) return;
      const data = await res.json();

      if (Array.isArray(data.devices)) {
        this.syncDeviceList(data.devices);
      }

      if (Array.isArray(data.events)) {
        for (const ev of data.events) {
          if (typeof ev.seq === 'number' && ev.seq > this.lastSeq) {
            this.lastSeq = ev.seq;
          }
          if (ev.senderId !== this.device.id) {
            this.handleIncomingEvent(ev.type, ev.payload, ev.seq);
          }
        }
      }

      if (typeof data.seq === 'number' && data.seq > this.lastSeq) {
        this.lastSeq = data.seq;
      }

      if (!this.sseHealthy) {
        // Polling succeeded, so we are at least connected via HTTP fallback
        this.setConnectionStatus('connected');
        this.handlers.onDeliveryWarning?.(null);
      }
    } catch {
      if (!this.sseHealthy) {
        this.setConnectionStatus('reconnecting');
      }
    } finally {
      this.pollInFlight = false;
    }
  }

  private handleVisibilityOrFocus = () => {
    if (this.isDestroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    // Immediately pull any missed events and verify SSE
    void this.pollOnce();
    const staleMs = this.lastServerActivityAt > 0 ? Date.now() - this.lastServerActivityAt : Infinity;
    if (!this.sseEventSource || this.sseEventSource.readyState !== EventSource.OPEN || staleMs > 6000) {
      this.setupSSE();
    } else {
      void this.broadcastBoth('presence:join', this.device);
    }
  };

  private handleOnline = () => {
    if (this.isDestroyed) return;
    this.setConnectionStatus('reconnecting');
    void this.pollOnce();
    this.setupSSE();
  };

  private handleOffline = () => {
    if (this.isDestroyed) return;
    this.sseHealthy = false;
    this.setConnectionStatus('disconnected');
    this.handlers.onDeliveryWarning?.('No internet connection on phone');
  };

  private syncDeviceList(devices: DevicePresence[]): void {
    const nextMap = new Map<string, DevicePresence>();
    nextMap.set(this.device.id, this.device);
    for (const d of devices) {
      if (d && d.id && d.type) {
        nextMap.set(d.id, d);
      }
    }
    this.activeDevices = nextMap;
    this.emitPresenceUpdate();
  }

  private isDuplicateEvent(type: string, payload: unknown, seq?: number): boolean {
    const p = (payload && typeof payload === 'object') ? (payload as { eventId?: string; soundId?: string; timestamp?: number }) : null;
    let key: string | null = null;

    if (p?.eventId) {
      key = `${type}:${p.eventId}`;
    } else if (type === 'sound:play' && p?.soundId && p?.timestamp) {
      key = `sound:play:${p.soundId}:${p.timestamp}`;
    } else if (typeof seq === 'number' && seq > 0) {
      key = `seq:${seq}`;
    }

    if (!key) return false;

    const now = Date.now();
    if (this.seenEventIds.has(key)) return true;
    this.seenEventIds.set(key, now);

    // Prune keys older than 10s
    if (this.seenEventIds.size > 200) {
      this.seenEventIds.forEach((ts, k) => {
        if (now - ts > 10000) this.seenEventIds.delete(k);
      });
    }
    return false;
  }

  private handleIncomingEvent(type: string, payload: unknown, seq?: number): void {
    if (this.isDuplicateEvent(type, payload, seq)) {
      return;
    }

    switch (type) {
      case 'sound:play':
        this.handlers.onPlaySound?.(payload as PlaySoundMessage);
        break;
      case 'sound:stop':
        this.handlers.onStopSound?.(payload as StopSoundMessage);
        break;
      case 'sound:volume':
        this.handlers.onVolumeChange?.(payload as VolumeMessage);
        break;
      case 'soundboard:sync':
        this.handlers.onSoundboardSync?.(payload as SoundboardSyncMessage);
        break;
      case 'sound:cancel':
        this.handlers.onCancelScheduled?.(payload as CancelScheduledMessage);
        break;
      case 'ptt:signal':
        this.handlers.onPTTSignal?.(payload as PTTSignalMessage);
        break;
      case 'ptt:state':
        this.handlers.onPTTState?.(payload as PTTStateMessage);
        break;
      case 'ptt:chunk':
        this.handlers.onPTTAudioChunk?.(payload as PTTAudioChunkMessage);
        break;
      case 'presence:sync': {
        const data = payload as { devices?: DevicePresence[] };
        if (Array.isArray(data?.devices)) {
          this.syncDeviceList(data.devices);
        }
        break;
      }
      case 'presence:join': {
        const d = payload as DevicePresence;
        if (d && d.id && d.type) {
          const wasPresent = this.activeDevices.has(d.id);
          this.activeDevices.set(d.id, d);
          this.emitPresenceUpdate();
          if (!wasPresent) {
            void this.broadcastBoth('presence:reply', this.device);
          }
        }
        break;
      }
      case 'presence:reply': {
        const d = payload as DevicePresence;
        if (d && d.id && d.type) {
          this.activeDevices.set(d.id, d);
          this.emitPresenceUpdate();
        }
        break;
      }
      case 'presence:leave': {
        if (payload && typeof payload === 'object') {
          const obj = payload as { id?: string; devices?: DevicePresence[] };
          if (Array.isArray(obj.devices)) {
            this.syncDeviceList(obj.devices);
          } else if (obj.id) {
            this.activeDevices.delete(obj.id);
            this.emitPresenceUpdate();
          }
        } else {
          this.activeDevices.delete(String(payload));
          this.emitPresenceUpdate();
        }
        break;
      }
    }
  }

  private emitPresenceUpdate(): void {
    if (this.handlers.onPresenceChange) {
      this.handlers.onPresenceChange(Array.from(this.activeDevices.values()));
    }
  }

  private async postRelayWithRetry(
    bodyString: string,
    isCriticalAction: boolean,
    retries: number = 2
  ): Promise<void> {
    if (typeof window === 'undefined' || this.isDestroyed) return;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch('/api/realtime/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyString,
          keepalive: bodyString.length < 60000,
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.devices)) {
            this.syncDeviceList(data.devices);
          }
          if (isCriticalAction) {
            this.handlers.onDeliveryWarning?.(null);
          }
          return;
        }

        if (res.status >= 400 && res.status < 500) {
          // Client error, don't retry
          break;
        }
      } catch (err) {
        clearTimeout(timeout);
        if (attempt === retries) {
          console.warn('Relay broadcast failed after retries:', err);
          if (isCriticalAction) {
            this.handlers.onDeliveryWarning?.('Connection weak: failed to send command to PC. Check tunnel/Wi-Fi.');
            this.setConnectionStatus('reconnecting');
            this.setupSSE();
          }
          return;
        }
      }

      // Exponential backoff before retry
      await new Promise((r) => setTimeout(r, 200 * Math.pow(2, attempt)));
    }
  }

  private async broadcastBoth(type: string, payload: unknown): Promise<void> {
    // 1. BroadcastChannel (local tabs on same browser)
    if (this.localBroadcast) {
      try {
        this.localBroadcast.postMessage({
          type,
          payload,
          senderId: this.device.id,
        });
      } catch (e) {
        console.warn('Local broadcast post error:', e);
      }
    }

    // 2. HTTP Server Relay with timeout + automatic retry
    const isCriticalAction =
      type === 'sound:play' ||
      type === 'sound:stop' ||
      type === 'sound:cancel' ||
      type === 'soundboard:sync';

    const bodyString = JSON.stringify({
      roomId: this.roomId,
      type,
      payload,
      senderId: this.device.id,
    });

    await this.postRelayWithRetry(bodyString, isCriticalAction, isCriticalAction ? 2 : 0);
  }

  public sendPlaySound(msg: PlaySoundMessage): void {
    const withId: PlaySoundMessage = { ...msg, eventId: msg.eventId || makeEventId() };
    void this.broadcastBoth('sound:play', withId);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'sound:play',
        payload: withId,
      });
    }
  }

  public sendStopSound(msg: StopSoundMessage): void {
    const withId: StopSoundMessage = { ...msg, eventId: msg.eventId || makeEventId() };
    void this.broadcastBoth('sound:stop', withId);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'sound:stop',
        payload: withId,
      });
    }
  }

  public sendVolumeChange(msg: VolumeMessage): void {
    const withId: VolumeMessage = { ...msg, eventId: msg.eventId || makeEventId() };
    void this.broadcastBoth('sound:volume', withId);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'sound:volume',
        payload: withId,
      });
    }
  }

  public sendSoundboardSync(msg: SoundboardSyncMessage): void {
    const withId: SoundboardSyncMessage = { ...msg, eventId: msg.eventId || makeEventId() };
    void this.broadcastBoth('soundboard:sync', withId);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'soundboard:sync',
        payload: withId,
      });
    }
  }

  public sendCancelScheduled(msg: CancelScheduledMessage): void {
    const withId: CancelScheduledMessage = { ...msg, eventId: msg.eventId || makeEventId() };
    void this.broadcastBoth('sound:cancel', withId);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'sound:cancel',
        payload: withId,
      });
    }
  }

  public sendPTTSignal(msg: PTTSignalMessage): void {
    void this.broadcastBoth('ptt:signal', msg);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'ptt:signal',
        payload: msg,
      });
    }
  }

  public sendPTTState(msg: PTTStateMessage): void {
    void this.broadcastBoth('ptt:state', msg);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'ptt:state',
        payload: msg,
      });
    }
  }

  public sendPTTAudioChunk(msg: PTTAudioChunkMessage): void {
    void this.broadcastBoth('ptt:chunk', msg);
    if (this.channel) {
      this.channel.send({
        type: 'broadcast',
        event: 'ptt:chunk',
        payload: msg,
      });
    }
  }

  public reconnectNow(): void {
    if (this.isDestroyed) return;
    this.setConnectionStatus('reconnecting');
    void this.pollOnce();
    this.setupSSE();
  }

  public disconnect(): void {
    this.isDestroyed = true;
    void this.broadcastBoth('presence:leave', { id: this.device.id });

    if (typeof window !== 'undefined') {
      window.removeEventListener('visibilitychange', this.handleVisibilityOrFocus);
      window.removeEventListener('focus', this.handleVisibilityOrFocus);
      window.removeEventListener('pageshow', this.handleVisibilityOrFocus);
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.sseEventSource) {
      this.sseEventSource.close();
      this.sseEventSource = null;
    }

    if (this.localBroadcast) {
      this.localBroadcast.close();
      this.localBroadcast = null;
    }

    if (this.channel) {
      const supabase = getSupabase();
      if (supabase) {
        supabase.removeChannel(this.channel);
      }
      this.channel = null;
    }
  }
}
