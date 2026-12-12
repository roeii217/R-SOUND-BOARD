'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { createRoom, ensureSession, isConfigured, joinRoom, recallRoom, rememberRoom } from '@/lib/supabase';
import { AppError, type Room } from '@/lib/types';
import { getDeviceId } from '@/lib/utils';
import { EmptyState, FullScreen, Spinner } from './ui';
import Link from 'next/link';

export interface Session {
  room: Room;
  userId: string;
  deviceId: string;
}

/** Resolves the device identity and joins (or creates) the room, then renders children. */
export function RoomSession({
  role,
  code,
  createName,
  children,
}: {
  role: 'host' | 'controller';
  /** join code; null means "create a new room" */
  code: string | null;
  createName?: string;
  children: (s: Session) => ReactNode;
}) {
  const [state, setState] = useState<{ phase: 'loading' } | { phase: 'error'; error: AppError } | { phase: 'ready'; session: Session }>({
    phase: 'loading',
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setState({ phase: 'loading' });
      try {
        if (!isConfigured) throw new AppError('not_configured');
        const userId = await ensureSession();
        const room = code ? await joinRoom(code) : await createRoom(createName || 'My Soundboard');
        if (cancelled) return;
        rememberRoom(role, room.code, room.name);
        setState({ phase: 'ready', session: { room, userId, deviceId: getDeviceId() } });
      } catch (e) {
        if (cancelled) return;
        const err = e instanceof AppError ? e : new AppError('unknown', String(e));
        setState({ phase: 'error', error: err });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [role, code, createName, attempt]);

  if (state.phase === 'loading') {
    return (
      <FullScreen>
        <div className="flex-1 grid place-items-center gap-3 text-[var(--text-2)]">
          <Spinner className="!w-7 !h-7" />
          <span className="text-sm">{code ? 'Joining room…' : 'Creating room…'}</span>
        </div>
      </FullScreen>
    );
  }

  if (state.phase === 'error') {
    const e = state.error;
    const copy = errorCopy(e, code);
    return (
      <FullScreen>
        <div className="flex-1 grid place-items-center p-6">
          <div className="w-full max-w-md">
            <EmptyState
              title={copy.title}
              body={copy.body}
              action={
                <div className="flex gap-2 justify-center flex-wrap">
                  {copy.retry && (
                    <button className="btn btn-primary" onClick={() => setAttempt((n) => n + 1)}>
                      Try again
                    </button>
                  )}
                  <Link className="btn" href="/">
                    Back to start
                  </Link>
                </div>
              }
            />
          </div>
        </div>
      </FullScreen>
    );
  }

  return <>{children(state.session)}</>;
}

function errorCopy(e: AppError, code: string | null): { title: string; body: string; retry: boolean } {
  switch (e.kind) {
    case 'not_configured':
      return {
        title: 'Cue is not connected to a backend yet',
        body: 'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in your environment (see .env.example), then redeploy.',
        retry: false,
      };
    case 'anon_disabled':
      return {
        title: 'Anonymous sign-in is turned off',
        body: 'In Supabase, go to Authentication → Sign In / Providers and enable “Allow anonymous sign-ins”.',
        retry: true,
      };
    case 'not_found':
      return {
        title: 'Room not found',
        body: `No room has the code ${code ?? ''}. Check the code on the computer screen. The owner may also have changed it.`,
        retry: false,
      };
    case 'room_full':
      return { title: 'Room is full', body: 'This room already has the maximum number of devices.', retry: false };
    case 'network':
      return {
        title: 'No connection',
        body: 'Check your internet connection, then try again.',
        retry: true,
      };
    default:
      return { title: 'Something went wrong', body: e.message || 'Please try again.', retry: true };
  }
}

export function useRecentRoom(role: 'host' | 'controller') {
  const [recent, setRecent] = useState<{ code: string; name: string } | null>(null);
  useEffect(() => setRecent(recallRoom(role)), [role]);
  return recent;
}
