import { NextRequest } from 'next/server';
import {
  addRoomSubscriber,
  removeRoomSubscriber,
  broadcastToRoom,
  upsertRoomDevice,
  touchRoomDevice,
  getMissedEvents,
  getRoomDevices,
  normalizeRoomId,
} from '@/lib/realtime/relay-store';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const roomId = normalizeRoomId(searchParams.get('roomId') || 'ECHO-DEFAULT');
  const deviceId = searchParams.get('deviceId') || `dev-${Math.random().toString(36).substring(2, 8)}`;
  const deviceType = (searchParams.get('deviceType') as 'host' | 'controller') || undefined;
  const deviceName = searchParams.get('deviceName') || undefined;
  const deviceOs = searchParams.get('deviceOs') || undefined;
  const sinceSeq = parseInt(searchParams.get('sinceSeq') || '0', 10) || 0;

  let heartbeatInterval: NodeJS.Timeout | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const currentSeq = addRoomSubscriber(roomId, deviceId, controller);

      let devices = getRoomDevices(roomId);
      if (deviceType) {
        devices = upsertRoomDevice(roomId, {
          id: deviceId,
          type: deviceType,
          name: deviceName || (deviceType === 'host' ? 'Computer Host' : 'Mobile Controller'),
          joinedAt: Date.now(),
          os: deviceOs,
        });
      }

      // Send initial connection ACK with authoritative room devices and seq
      const initMsg = `data: ${JSON.stringify({
        type: 'connected',
        deviceId,
        seq: currentSeq,
        devices,
      })}\n\n`;
      controller.enqueue(encoder.encode(initMsg));

      // Replay any recent missed events if reconnecting
      if (sinceSeq > 0) {
        const missed = getMissedEvents(roomId, sinceSeq, deviceId);
        for (const ev of missed) {
          const replayMsg = `data: ${JSON.stringify(ev)}\n\n`;
          controller.enqueue(encoder.encode(replayMsg));
        }
      }

      // Notify other devices of authoritative room presence
      broadcastToRoom(roomId, {
        type: 'presence:sync',
        payload: { devices },
        senderId: deviceId,
      });

      // Active JSON ping every 6 seconds so client JS detects healthy stream & prevents Safari/Tunnel sleep
      heartbeatInterval = setInterval(() => {
        if (closed) {
          if (heartbeatInterval) clearInterval(heartbeatInterval);
          return;
        }
        try {
          touchRoomDevice(roomId, deviceId);
          const pingMsg = `data: ${JSON.stringify({
            type: 'ping',
            ts: Date.now(),
            devices: getRoomDevices(roomId),
          })}\n\n`;
          controller.enqueue(encoder.encode(pingMsg));
        } catch {
          closed = true;
          if (heartbeatInterval) clearInterval(heartbeatInterval);
          removeRoomSubscriber(roomId, deviceId, false);
        }
      }, 6000);
    },
    cancel() {
      closed = true;
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
      removeRoomSubscriber(roomId, deviceId, true);
      const devices = getRoomDevices(roomId);
      broadcastToRoom(roomId, {
        type: 'presence:leave',
        payload: { id: deviceId, devices },
        senderId: deviceId,
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
