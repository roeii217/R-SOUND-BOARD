import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError, type Room } from './types';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const isConfigured = Boolean(url && key);
export const SOUND_BUCKET = 'sounds';

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!url || !key) throw new AppError('not_configured');
  if (!client) {
    client = createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'cue-auth',
      },
      realtime: {
        params: { eventsPerSecond: 30 },
        worker: true,
      },
    });
  }
  return client;
}

/** Make sure this device has an (anonymous) identity. Returns the user id. */
export async function ensureSession(): Promise<string> {
  const sb = getSupabase();
  const { data } = await sb.auth.getSession();
  if (data.session?.user) return data.session.user.id;

  const { data: signed, error } = await sb.auth.signInAnonymously();
  if (error || !signed.user) {
    const msg = (error?.message ?? '').toLowerCase();
    if (msg.includes('anonymous')) throw new AppError('anon_disabled', error?.message);
    if (msg.includes('fetch') || msg.includes('network')) throw new AppError('network', error?.message);
    throw new AppError('unknown', error?.message);
  }
  return signed.user.id;
}

export function soundUrl(path: string): string {
  return getSupabase().storage.from(SOUND_BUCKET).getPublicUrl(path).data.publicUrl;
}

function asRoom(data: unknown): Room {
  return (Array.isArray(data) ? data[0] : data) as Room;
}

export function mapError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const msg =
    e instanceof Error
      ? e.message
      : typeof e === 'object' && e && 'message' in e
        ? String((e as { message: unknown }).message)
        : String(e);
  const lower = msg.toLowerCase();
  if (lower.includes('room_not_found')) return new AppError('not_found', msg);
  if (lower.includes('room_full')) return new AppError('room_full', msg);
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) {
    return new AppError('network', msg);
  }
  return new AppError('unknown', msg);
}

export async function joinRoom(code: string): Promise<Room> {
  const { data, error } = await getSupabase().rpc('join_room', { p_code: code });
  if (error) throw mapError(error);
  return asRoom(data);
}

export async function createRoom(name: string): Promise<Room> {
  const { data, error } = await getSupabase().rpc('create_room', { p_name: name });
  if (error) throw mapError(error);
  return asRoom(data);
}

const LAST_HOST_KEY = 'cue-last-host';
const LAST_JOIN_KEY = 'cue-last-join';

export function rememberRoom(role: 'host' | 'controller', code: string, name: string) {
  try {
    window.localStorage.setItem(role === 'host' ? LAST_HOST_KEY : LAST_JOIN_KEY, JSON.stringify({ code, name }));
  } catch {
    /* ignore */
  }
}

export function recallRoom(role: 'host' | 'controller'): { code: string; name: string } | null {
  try {
    const raw = window.localStorage.getItem(role === 'host' ? LAST_HOST_KEY : LAST_JOIN_KEY);
    return raw ? (JSON.parse(raw) as { code: string; name: string }) : null;
  } catch {
    return null;
  }
}

export function forgetRoom(role: 'host' | 'controller') {
  try {
    window.localStorage.removeItem(role === 'host' ? LAST_HOST_KEY : LAST_JOIN_KEY);
  } catch {
    /* ignore */
  }
}
