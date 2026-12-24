import { createHash, randomUUID } from 'node:crypto';
import type { RegionVerdict, ServerToClientEvents, StartCallResponse } from '@debrief/shared';
import type { Config } from '../config/env';
import type { Store } from '../db/store';
import type { LearningService } from '../learning/service';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import type { LlmPort } from '../providers/gemini';
import type { SttPort } from '../providers/deepgramStt';
import type { TtsPort } from '../providers/deepgramTts';
import type { MediaPort, TokenIssuer } from '../providers/livekit';
import { CallSession } from '../agent/session';

export interface ProviderFactory {
  stt(log: Logger): SttPort;
  tts(log: Logger): TtsPort;
  media(roomName: string, log: Logger): MediaPort;
  llm: LlmPort;
  tokens: TokenIssuer;
  ttsSampleRate: number;
}

type Emitter = <E extends keyof ServerToClientEvents>(event: E, ...args: Parameters<ServerToClientEvents[E]>) => void;

interface Live {
  session: CallSession;
  sessionId: string;
  roomName: string;
  /** Current socket's emitter; swapped when the browser reconnects. */
  emit: Emitter | null;
  detachTimer: NodeJS.Timeout | null;
}

const RESERVATION_MS = 60_000;
const RECONNECT_GRACE_MS = 10_000;

export function hashIp(ip: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 24);
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export class CallManager {
  private live = new Map<string, Live>();
  private reserved = new Map<string, NodeJS.Timeout>();
  private greetingCache = new Map<string, Buffer>();
  private shuttingDown = false;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly learning: LearningService,
    private readonly providers: ProviderFactory,
    private readonly log: Logger,
  ) {}

  get activeCount(): number {
    return this.live.size + this.reserved.size;
  }

  /** POST /api/calls: admission control, then a call record and a LiveKit token. */
  async create(opts: { sessionId: string; ip: string; region: RegionVerdict }): Promise<StartCallResponse> {
    const { demo } = this.config;
    if (!opts.region.live) throw new AppError('REGION_RESTRICTED', `${opts.region.reason} (${opts.region.country ?? 'no country'})`, 451);
    if (!demo.enabled || this.shuttingDown) throw new AppError('DEMO_PAUSED', demo.pausedReason ?? undefined, 503);
    if (this.activeCount >= demo.maxConcurrentCalls) throw new AppError('CAPACITY_FULL', undefined, 503, 60);

    const ipHash = hashIp(opts.ip, this.config.secrets.ipHashSalt);
    const now = Date.now();
    const [hour, day, global] = await Promise.all([
      this.store.countCalls({ since: new Date(now - 3600_000), ipHash }),
      this.store.countCalls({ since: new Date(now - 24 * 3600_000), ipHash }),
      this.store.countCalls({ since: startOfUtcDay() }),
    ]);
    if (global >= demo.callsPerDay) {
      const reset = startOfUtcDay().getTime() + 24 * 3600_000;
      throw new AppError('DAILY_LIMIT', undefined, 429, Math.ceil((reset - now) / 1000));
    }
    if (hour >= demo.callsPerIpHour) throw new AppError('RATE_LIMITED', 'hourly', 429, 3600);
    if (day >= demo.callsPerIpDay) throw new AppError('RATE_LIMITED', 'daily', 429, 6 * 3600);

    const version = await this.learning.current();
    const callId = randomUUID();
    const roomName = `debrief-${callId}`;
    await this.store.createCall({ callId, sessionId: opts.sessionId, ipHash, roomName, promptVersion: version.version });
    const token = await this.providers.tokens.customerToken(roomName, `visitor-${callId.slice(0, 8)}`, 10 * 60);

    this.reserved.set(
      callId,
      setTimeout(() => {
        this.reserved.delete(callId);
        void this.store.updateCall(callId, { status: 'failed', error: { code: 'NETWORK_LOST', detail: 'browser never joined' } });
      }, RESERVATION_MS).unref(),
    );
    this.log.info('call created', { callId, promptVersion: version.version });
    return { callId, livekitUrl: this.config.livekit.url, token, promptVersion: version.version, maxCallSeconds: demo.maxCallSeconds };
  }

  /** Socket `call:join`. Returns the session so the socket can forward later events. */
  async join(callId: string, sessionId: string, emit: Emitter): Promise<CallSession> {
    const existing = this.live.get(callId);
    if (existing) {
      // The browser's socket reconnected mid-call: rebind events to the new socket.
      if (existing.sessionId !== sessionId) throw new AppError('CALL_NOT_FOUND', undefined, 404);
      if (existing.detachTimer) clearTimeout(existing.detachTimer);
      existing.detachTimer = null;
      existing.emit = emit;
      return existing.session;
    }
    const call = await this.store.getCall(callId);
    if (!call || call.sessionId !== sessionId) throw new AppError('CALL_NOT_FOUND', undefined, 404);
    const timer = this.reserved.get(callId);
    if (!timer || call.status !== 'created') throw new AppError('CALL_NOT_FOUND', 'call already used or expired', 410);
    clearTimeout(timer);
    this.reserved.delete(callId);

    const log = this.log.child({ callId });
    const entry: Live = { session: null as unknown as CallSession, sessionId, roomName: call.roomName, emit, detachTimer: null };
    const relay: Emitter = (event, ...args) => entry.emit?.(event, ...args);
    entry.session = new CallSession(
      callId,
      call.promptVersion,
      {
        maxCallSeconds: this.config.demo.maxCallSeconds,
        idleSeconds: this.config.demo.idleSeconds,
        maxGuidelines: this.config.learning.maxGuidelines,
        maxGuidelineChars: this.config.learning.maxGuidelineChars,
      },
      {
        stt: this.providers.stt(log),
        tts: this.providers.tts(log),
        media: this.providers.media(call.roomName, log),
        llm: this.providers.llm,
        store: this.store,
        learning: this.learning,
        log,
        emit: relay,
        onClosed: () => {
          this.live.delete(callId);
          void this.providers.tokens.deleteRoom(call.roomName);
        },
        ttsSampleRate: this.providers.ttsSampleRate,
        greetingCache: this.greetingCache,
        voice: this.config.deepgram.ttsVoice,
      },
    );
    this.live.set(callId, entry);
    void entry.session.start().catch((err: unknown) => log.error('session start crashed', { err }));
    return entry.session;
  }

  /** Socket went away. Keep the call alive briefly in case it reconnects. */
  detach(callId: string, emit: Emitter): void {
    const entry = this.live.get(callId);
    if (!entry || entry.emit !== emit) return;
    entry.emit = null;
    entry.detachTimer = setTimeout(() => void entry.session.end('disconnect'), RECONNECT_GRACE_MS);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await Promise.allSettled([...this.live.values()].map((l) => l.session.end('server_shutdown')));
  }
}
