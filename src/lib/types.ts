export type Role = 'host' | 'controller';
export type PlaybackMode = 'restart' | 'overlap' | 'toggle';
export type Density = 'compact' | 'comfortable' | 'spacious';
export type Grouping = 'tabs' | 'sections';

export interface Layout {
  columnsMobile: number;
  columnsDesktop: number;
  density: Density;
  grouping: Grouping;
  showEmoji: boolean;
  showLabels: boolean;
}

export const DEFAULT_LAYOUT: Layout = {
  columnsMobile: 3,
  columnsDesktop: 6,
  density: 'comfortable',
  grouping: 'tabs',
  showEmoji: true,
  showLabels: true,
};

export interface Room {
  id: string;
  code: string;
  name: string;
  owner_id: string;
  master_volume: number;
  muted: boolean;
  layout: Partial<Layout> | null;
  created_at: string;
}

export interface Category {
  id: string;
  room_id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: string;
}

export interface Sound {
  id: string;
  room_id: string;
  category_id: string | null;
  name: string;
  emoji: string | null;
  color: string | null;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  duration_ms: number;
  volume: number;
  loop: boolean;
  playback_mode: PlaybackMode;
  hotkey: string | null;
  sort_order: number;
  created_at: string;
}

/** Realtime messages exchanged on the room channel (broadcast event "cmd"). */
export type Cmd =
  | { type: 'play'; soundId: string; nonce: string; from: string }
  | { type: 'stop'; soundId: string; nonce: string; from: string }
  | { type: 'stop_all'; nonce: string; from: string }
  | { type: 'master'; volume: number; muted: boolean; from: string }
  | { type: 'board_changed'; from: string }
  | { type: 'hello'; from: string }
  | { type: 'ptt'; from: string; active: boolean }
  | { type: 'ack'; nonce: string; ok: boolean; error?: string; to: string }
  | {
      type: 'rtc';
      from: string;
      to: string;
      /** session id: lets both sides ignore stale signaling from an earlier attempt */
      sid: string;
      kind: 'offer' | 'answer' | 'ice' | 'bye';
      sdp?: string;
      candidates?: RTCIceCandidateInit[];
      reason?: string;
    }
  | { type: 'status'; playing: Record<string, number>; volume: number; muted: boolean };

export interface Peer {
  deviceId: string;
  role: Role;
  name: string;
  audioReady: boolean;
  /** host only: is the computer accepting live voice from phones */
  voiceEnabled: boolean;
}

export type ChannelStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export class AppError extends Error {
  kind: 'not_configured' | 'anon_disabled' | 'not_found' | 'room_full' | 'network' | 'unknown';
  constructor(kind: AppError['kind'], message?: string) {
    super(message ?? kind);
    this.kind = kind;
  }
}
