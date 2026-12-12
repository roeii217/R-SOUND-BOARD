import { NextRequest, NextResponse } from 'next/server';
import {
  getMissedEvents,
  getRoomDevices,
  getRoomSeq,
  normalizeRoomId,
  touchRoomDevice,
  upsertRoomDevice,
} from '@/lib/realtime/relay-store';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const roomId = normalizeRoomId(searchParams.get('roomId') || 'ECHO-DEFAULT');
  const deviceId = searchParams.get('deviceId') || '';
  const deviceType = (searchParams.get('deviceType') as 'host' | 'controller') || undefined;
  const deviceName = searchParams.get('deviceName') || undefined;
  const deviceOs = searchParams.get('deviceOs') || undefined;
  const sinceSeq = parseInt(searchParams.get('sinceSeq') || '0', 10) || 0;

  if (deviceId) {
    if (deviceType) {
      upsertRoomDevice(roomId, {
        id: deviceId,
        type: deviceType,
        name: deviceName || (deviceType === 'host' ? 'Computer Host' : 'Mobile Controller'),
        joinedAt: Date.now(),
        os: deviceOs,
      });
    } else {
      touchRoomDevice(roomId, deviceId);
    }
  }

  const events = getMissedEvents(roomId, sinceSeq, deviceId || undefined);
  const devices = getRoomDevices(roomId);
  const seq = getRoomSeq(roomId);

  return NextResponse.json({
    ok: true,
    seq,
    devices,
    events,
  });
}
