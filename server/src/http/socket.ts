import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { isUuid, type ClientToServerEvents, type ServerToClientEvents } from '@debrief/shared';
import type { Config } from '../config/env';
import type { CallManager } from '../calls/manager';
import type { CallSession } from '../agent/session';
import { classifyError } from '../lib/errors';
import type { Logger } from '../lib/logger';

export function attachSockets(http: HttpServer, config: Config, calls: CallManager, log: Logger): Server<ClientToServerEvents, ServerToClientEvents> {
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, {
    cors: { origin: config.clientOrigins, methods: ['GET', 'POST'] },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    connectionStateRecovery: undefined,
  });

  io.use((socket, next) => {
    const sessionId = (socket.handshake.auth as { sessionId?: unknown })?.sessionId;
    if (!isUuid(sessionId)) return next(new Error('INVALID_REQUEST'));
    socket.data.sessionId = sessionId.toLowerCase();
    next();
  });

  io.on('connection', (socket) => {
    let session: CallSession | null = null;
    let callId: string | null = null;
    // Each socket gets its own emitter identity so a stale socket can't detach a newer one.
    const emit = ((event: keyof ServerToClientEvents, ...args: unknown[]) => (socket.emit as (e: string, ...a: unknown[]) => void)(event, ...args)) as Parameters<
      CallManager['join']
    >[2];

    socket.on('call:join', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => undefined;
      if (session) return reply({ ok: false, error: { code: 'INVALID_REQUEST', detail: 'already in a call' } });
      const id = payload?.callId;
      if (!isUuid(id)) return reply({ ok: false, error: { code: 'INVALID_REQUEST', detail: 'invalid callId' } });
      try {
        session = await calls.join(id, socket.data.sessionId as string, emit);
        callId = id;
        reply({ ok: true });
      } catch (err) {
        const appErr = classifyError(err);
        if (appErr.code === 'INTERNAL') log.error('join failed', { err });
        reply({ ok: false, error: appErr.toBody() });
      }
    });

    socket.on('call:media-ready', () => session?.markMediaReady());
    socket.on('call:hangup', () => void session?.hangup());
    socket.on('disconnect', () => {
      if (callId) calls.detach(callId, emit);
    });
  });

  return io;
}
