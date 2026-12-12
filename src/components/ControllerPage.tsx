'use client';

import { RoomSession } from './RoomSession';
import { ControllerView } from './Controller';
import { normalizeCode, CODE_LENGTH } from '@/lib/utils';

export function ControllerPage({ code }: { code: string }) {
  const clean = normalizeCode(code);
  if (clean.length !== CODE_LENGTH) {
    return (
      <div className="min-h-dvh grid place-items-center p-6 text-center">
        <div>
          <p className="text-lg font-semibold">That room code is not valid</p>
          <a href="/" className="btn btn-primary mt-4">Enter a code</a>
        </div>
      </div>
    );
  }
  return (
    <RoomSession role="controller" code={clean}>
      {(session) => <ControllerView session={session} />}
    </RoomSession>
  );
}
