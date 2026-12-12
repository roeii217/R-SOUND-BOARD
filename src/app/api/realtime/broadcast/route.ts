import { NextRequest, NextResponse } from 'next/server';
import {
  broadcastToRoom,
  upsertRoomDevice,
  removeRoomSubscriber,
  getRoomDevices,
  normalizeRoomId,
} from '@/lib/realtime/relay-store';
import { DevicePresence } from '@/lib/types/soundboard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { roomId: rawRoomId, type, payload, senderId } = body;

    if (!rawRoomId || !type) {
      return NextResponse.json({ error: 'Missing roomId or type' }, { status: 400 });
    }

    const roomId = normalizeRoomId(rawRoomId);

    // Keep authoritative server presence updated
    if ((type === 'presence:join' || type === 'presence:reply') && payload && typeof payload === 'object') {
      const dev = payload as DevicePresence;
      if (dev.id && dev.type) {
        upsertRoomDevice(roomId, dev);
      }
    } else if (type === 'presence:leave' && senderId) {
      removeRoomSubscriber(roomId, senderId, true);
    }

    const result = broadcastToRoom(roomId, {
      type,
      payload,
      senderId,
    });

    return NextResponse.json({
      success: true,
      deliveredCount: result.deliveredCount,
      seq: result.seq,
      devices: result.devices.length > 0 ? result.devices : getRoomDevices(roomId),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
