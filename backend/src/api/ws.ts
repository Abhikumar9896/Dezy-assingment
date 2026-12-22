import http from 'http';
import jwt from 'jsonwebtoken';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from '../shared/config';
import { createRedisSubscriber, PUBSUB_MAP_UPDATES_PREFIX } from '../shared/redis';
import { getNeighborCells, latLngToH3 } from '../shared/h3';
import { log } from '../shared/logger';

interface ClientState {
  ws: WebSocket;
  clientId: string;
  subscribedCells: Set<string>;
  subscribeAll: boolean;
}

interface TokenPayload {
  sub?: string;
  role?: string;
}

/**
 * Attaches the WebSocket gateway to an HTTP server.
 * Every connection must present a valid JWT (`?token=<jwt>`); the `sub` claim
 * is the trusted client identity and the `role` claim decides whether the
 * client may subscribe to the full dashboard stream. Query-string identity
 * (`vehicleId`, `role`) is never trusted.
 */
export function attachWebSocketServer(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<ClientState>();
  // Identity established during the authenticated upgrade; never read from client payloads.
  const identities = new WeakMap<WebSocket, { clientId: string; role: string }>();

  const subscriber = createRedisSubscriber();
  subscriber.psubscribe(`${PUBSUB_MAP_UPDATES_PREFIX}*`, (err) => {
    if (err) {
      log('error', 'ws-server', 'Failed to psubscribe to Redis map updates', { error: String(err) });
    } else {
      log('info', 'ws-server', 'Subscribed to Redis map update channels');
    }
  });

  // Release the Redis subscriber when the WS server shuts down (tests, shutdown hooks).
  wss.on('close', () => {
    subscriber.quit().catch(() => {});
  });

  subscriber.on('pmessage', (_pattern, channel, message) => {
    const h3Index = channel.replace(PUBSUB_MAP_UPDATES_PREFIX, '');
    if (h3Index === 'all') {
      // Broadcast to dashboard clients subscribed to all
      for (const client of clients) {
        if (client.subscribeAll && client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(message);
        }
      }
      return;
    }

    // Fan out to vehicles subscribed to this specific H3 cell
    for (const client of clients) {
      if (!client.subscribeAll && client.subscribedCells.has(h3Index) && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(message);
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const token = url.searchParams.get('token');
    let payload: TokenPayload | null = null;
    if (token) {
      try {
        payload = jwt.verify(token, config.jwtSecret) as TokenPayload;
      } catch {
        payload = null;
      }
    }

    if (!payload?.sub) {
      log('warn', 'ws-server', 'Rejected WebSocket upgrade: missing or invalid token', {
        remote: req.socket.remoteAddress,
      });
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      identities.set(ws, {
        clientId: payload!.sub!,
        role: payload!.role === 'dashboard' ? 'dashboard' : 'vehicle',
      });
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const identity = identities.get(ws) || { clientId: 'unknown', role: 'vehicle' };
    const clientId = identity.clientId;
    const role = identity.role;

    const state: ClientState = {
      ws,
      clientId,
      subscribedCells: new Set<string>(),
      subscribeAll: role === 'dashboard',
    };
    clients.add(state);

    log('info', 'ws-server', 'WebSocket client connected', { clientId, role });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          lat?: number;
          lng?: number;
          vehicleId?: string;
        };

        if (msg.type === 'SUBSCRIBE_LOCATION' && typeof msg.lat === 'number' && typeof msg.lng === 'number') {
          const center = latLngToH3(msg.lat, msg.lng);
          const cells = getNeighborCells(center, 1);
          state.subscribedCells = new Set(cells);
          ws.send(JSON.stringify({ type: 'SUBSCRIBED', cells }));
        } else if (msg.type === 'SUBSCRIBE_ALL') {
          if (state.subscribeAll) {
            // Already a dashboard-role client; nothing to escalate.
          } else {
            ws.send(JSON.stringify({ type: 'ERROR', error: 'Forbidden: dashboard subscription requires a dashboard token' }));
          }
        } else if (msg.type === 'VEHICLE_POSITION' && typeof msg.lat === 'number' && typeof msg.lng === 'number') {
          // Relay live vehicle position to dashboard clients.
          // Identity comes from the authenticated token, never from the payload.
          const posPayload = JSON.stringify({
            eventType: 'VEHICLE_POSITION',
            vehicleId: state.clientId,
            lat: msg.lat,
            lng: msg.lng,
            timestamp: new Date().toISOString(),
          });
          for (const client of clients) {
            if (client.subscribeAll && client.ws.readyState === WebSocket.OPEN) {
              client.ws.send(posPayload);
            }
          }
        }
      } catch {
        // Ignore malformed client messages
      }
    });

    ws.on('close', () => {
      clients.delete(state);
      log('info', 'ws-server', 'WebSocket client disconnected', { clientId });
    });
  });

  return wss;
}
