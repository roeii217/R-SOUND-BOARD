import { DevicePresence } from '../types/soundboard';

// In-memory room subscriber, device presence, and rolling event store
type ClientController = ReadableStreamDefaultController<Uint8Array>;

export interface StoredRelayEvent {
  seq: number;
  type: string;
  payload: unknown;
  senderId?: string;
  ts: number;
}

interface StoredDevice {
  device: DevicePresence;
  lastSeen: number;
}

interface RoomState {
  subscribers: Map<string, ClientController>;
  devices: Map<string, StoredDevice>;
  events: StoredRelayEvent[];
  seqCounter: number;
}

const DEVICE_TTL_MS = 25000; // 25s without heartbeat/poll/SSE -> stale
const EVENT_BUFFER_MAX = 120;
const EVENT_TTL_MS = 60000;
const PLAYBACK_REPLAY_MAX_AGE_MS = 12000;

// Global registry shared across API requests in Node.js runtime
const globalStore = global as unknown as {
  __echoboard_room_states__?: Map<string, RoomState>;
};

if (!globalStore.__echoboard_room_states__) {
  globalStore.__echoboard_room_states__ = new Map();
}

const roomStates = globalStore.__echoboard_room_states__;

export function normalizeRoomId(roomId: string): string {
  return (roomId || 'ECHO-DEFAULT').trim().toUpperCase();
}

function getOrCreateRoom(roomId: string): RoomState {
  const key = normalizeRoomId(roomId);
  let state = roomStates.get(key);
  if (!state) {
    state = {
      subscribers: new Map(),
      devices: new Map(),
      events: [],
      seqCounter: 0,
    };
    roomStates.set(key, state);
  }
  return state;
}

function pruneStaleDevices(state: RoomState): void {
  const now = Date.now();
  state.devices.forEach((entry, id) => {
    // Keep devices that still have an active SSE stream OR recent heartbeat/poll
    const hasStream = state.subscribers.has(id);
    if (!hasStream && now - entry.lastSeen > DEVICE_TTL_MS) {
      state.devices.delete(id);
    } else if (now - entry.lastSeen > DEVICE_TTL_MS * 2) {
      // Even if stream looks open, expire truly dead sockets after 50s of no pings/heartbeats
      state.devices.delete(id);
    }
  });
}

export function addRoomSubscriber(roomId: string, deviceId: string, controller: ClientController): number {
  const state = getOrCreateRoom(roomId);
  state.subscribers.set(deviceId, controller);
  return state.seqCounter;
}

export function upsertRoomDevice(roomId: string, device: DevicePresence): DevicePresence[] {
  const state = getOrCreateRoom(roomId);
  if (device && device.id) {
    const existing = state.devices.get(device.id);
    state.devices.set(device.id, {
      device: {
        ...existing?.device,
        ...device,
        joinedAt: existing?.device.joinedAt || device.joinedAt || Date.now(),
      },
      lastSeen: Date.now(),
    });
  }
  pruneStaleDevices(state);
  return Array.from(state.devices.values()).map((d) => d.device);
}

export function touchRoomDevice(roomId: string, deviceId: string): void {
  const key = normalizeRoomId(roomId);
  const state = roomStates.get(key);
  if (!state) return;
  const existing = state.devices.get(deviceId);
  if (existing) {
    existing.lastSeen = Date.now();
  }
}

export function removeRoomSubscriber(roomId: string, deviceId: string, removeDevice: boolean = false): void {
  const key = normalizeRoomId(roomId);
  const state = roomStates.get(key);
  if (!state) return;

  state.subscribers.delete(deviceId);
  if (removeDevice) {
    state.devices.delete(deviceId);
  }

  if (state.subscribers.size === 0 && state.devices.size === 0 && state.events.length === 0) {
    roomStates.delete(key);
  }
}

export function getRoomDevices(roomId: string): DevicePresence[] {
  const key = normalizeRoomId(roomId);
  const state = roomStates.get(key);
  if (!state) return [];
  pruneStaleDevices(state);
  return Array.from(state.devices.values()).map((d) => d.device);
}

export function getRoomSeq(roomId: string): number {
  const key = normalizeRoomId(roomId);
  return roomStates.get(key)?.seqCounter || 0;
}

export function broadcastToRoom(
  roomId: string,
  event: { type: string; payload: unknown; senderId?: string }
): { deliveredCount: number; seq: number; devices: DevicePresence[] } {
  const state = getOrCreateRoom(roomId);
  const now = Date.now();

  if (event.senderId) {
    touchRoomDevice(roomId, event.senderId);
  }

  // Record in rolling event log (skip noisy presence heartbeats if not needed, or keep short)
  const isPresenceHeartbeat = event.type === 'presence:join' || event.type === 'presence:reply';
  state.seqCounter += 1;
  const seq = state.seqCounter;

  if (!isPresenceHeartbeat) {
    state.events.push({
      seq,
      type: event.type,
      payload: event.payload,
      senderId: event.senderId,
      ts: now,
    });
    // Trim expired or excess buffered events
    while (
      state.events.length > EVENT_BUFFER_MAX ||
      (state.events.length > 0 && now - state.events[0].ts > EVENT_TTL_MS)
    ) {
      state.events.shift();
    }
  }

  const envelope = {
    seq,
    type: event.type,
    payload: event.payload,
    senderId: event.senderId,
    ts: now,
  };
  const data = `data: ${JSON.stringify(envelope)}\n\n`;
  const encoded = new TextEncoder().encode(data);
  let deliveredCount = 0;

  state.subscribers.forEach((controller, deviceId) => {
    if (event.senderId && deviceId === event.senderId) return;

    try {
      controller.enqueue(encoded);
      deliveredCount++;
    } catch {
      // Stream closed, clean up dead subscriber
      state.subscribers.delete(deviceId);
    }
  });

  // Also count active polling devices (seen recently within 5s) if SSE stream wasn't open
  pruneStaleDevices(state);
  const devices = Array.from(state.devices.values()).map((d) => d.device);

  if (deliveredCount === 0) {
    // Check if there is an active receiver device polling recently
    state.devices.forEach((entry, id) => {
      if (id !== event.senderId && now - entry.lastSeen < 8000) {
        deliveredCount++;
      }
    });
  }

  return { deliveredCount, seq, devices };
}

export function getMissedEvents(
  roomId: string,
  sinceSeq: number,
  recipientId?: string
): StoredRelayEvent[] {
  const key = normalizeRoomId(roomId);
  const state = roomStates.get(key);
  if (!state) return [];

  const now = Date.now();
  return state.events.filter((ev) => {
    if (ev.seq <= sinceSeq) return false;
    if (recipientId && ev.senderId === recipientId) return false;

    const age = now - ev.ts;
    // Don't replay stale trigger events that happened long ago
    if (ev.type === 'sound:play' || ev.type === 'sound:stop' || ev.type === 'sound:cancel') {
      return age <= PLAYBACK_REPLAY_MAX_AGE_MS;
    }
    return age <= EVENT_TTL_MS;
  });
}

export function getRoomDeviceIds(roomId: string): string[] {
  return getRoomDevices(roomId).map((d) => d.id);
}
