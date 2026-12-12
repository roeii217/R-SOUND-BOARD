'use client';

import { RoomSession } from './RoomSession';
import { HostView } from './Host';
import { normalizeCode, CODE_LENGTH } from '@/lib/utils';

/** /host/new creates a room. /host/CODE opens an existing room as the speaker. */
export function HostPage({ code }: { code: string }) {
  const isNew = code === 'new';
  const clean = normalizeCode(code);
  if (!isNew && clean.length !== CODE_LENGTH) {
    return (
      <div className="min-h-dvh grid place-items-center p-6 text-center">
        <div>
          <p className="text-lg font-semibold">That room code is not valid</p>
          <a href="/" className="btn btn-primary mt-4">Back to start</a>
        </div>
      </div>
    );
  }
  return (
    <RoomSession role="host" code={isNew ? null : clean} createName="My Soundboard">
      {(session) => <HostView session={session} />}
    </RoomSession>
  );
}
