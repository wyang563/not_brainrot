import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { verifySessionCookieHeader } from '../auth';
import { verifyLedBearerHeader } from './auth';
import type { LedHub } from './hub';

export interface UpgradeCapableServer {
  on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export function attachLedWebSocket(server: UpgradeCapableServer, hub: LedHub): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws/led') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    // Disable Nagle's algorithm so 40-60 FPS binary frames flush immediately without TCP coalescing delay.
    if ('setNoDelay' in socket && typeof (socket as { setNoDelay?: (noDelay?: boolean) => void }).setNoDelay === 'function') {
      (socket as { setNoDelay: (noDelay?: boolean) => void }).setNoDelay(true);
    }

    const role = url.searchParams.get('role');
    if (role === 'viewer') {
      if (!verifySessionCookieHeader(req.headers.cookie)) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      // Read-only browser preview canvas on /led (never exposes LED_AUTH_TOKEN to the frontend).
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachViewer(ws);
      });
      return;
    }

    // ESP32 hardware device connection: requires Authorization: Bearer <LED_AUTH_TOKEN> when configured.
    if (!verifyLedBearerHeader(req.headers.authorization)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const forwarded = req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for'];
    const remoteIp =
      (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]?.trim()) ||
      req.socket.remoteAddress ||
      'unknown';

    wss.handleUpgrade(req, socket, head, (ws) => {
      hub.attachDevice(ws, remoteIp);
    });
  });

  return wss;
}
