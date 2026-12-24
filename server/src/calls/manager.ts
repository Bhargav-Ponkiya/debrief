import { createHash, randomUUID } from 'node:crypto';
import { DEMO_WORKSPACE_ID, type RegionVerdict, type ServerToClientEvents, type StartCallResponse } from '@debrief/shared';
import type { Config } from '../config/env';
import type { Store, StoredWorkspace } from '../db/store';
import type { LearningService } from '../learning/service';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import type { LlmPort } from '../providers/gemini';
import type { SttPort } from '../providers/deepgramStt';
import type { TtsPort } from '../providers/deepgramTts';
import type { MediaPort, TokenIssuer } from '../providers/livekit';
import type { EmbeddingPort } from '../providers/embeddings';
import { CallSession } from '../agent/session';
import { Knowledge } from '../agent/knowledge';
import { DEMO_PROFILE, workspaceProfile, type AgentProfile } from '../agent/prompt';

export interface ProviderFactory {
  stt(log: Logger, keyterms: string[]): SttPort;
  tts(log: Logger): TtsPort;
  media(roomName: string, log: Logger): MediaPort;
  llm: LlmPort;
  embeddings: EmbeddingPort;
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
  private reserved = new Map<string, { workspaceId: string; profile: AgentProfile; timer: NodeJS.Timeout }>();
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
  async create(opts: { sessionId: string; ip: string; region: RegionVerdict; workspace: StoredWorkspace | null }): Promise<StartCallResponse> {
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

    const workspaceId = opts.workspace?.workspaceId ?? DEMO_WORKSPACE_ID;
    const profile = opts.workspace ? await this.profileOf(opts.workspace) : DEMO_PROFILE;
    const version = await this.learning.current(workspaceId);
    const callId = randomUUID();
    const roomName = `debrief-${callId}`;
    await this.store.createCall(workspaceId, { callId, sessionId: opts.sessionId, ipHash, roomName, promptVersion: version.version });
    const token = await this.providers.tokens.customerToken(roomName, `visitor-${callId.slice(0, 8)}`, 10 * 60);

    this.reserved.set(callId, {
      workspaceId,
      profile,
      timer: setTimeout(() => {
        this.reserved.delete(callId);
        void this.store.updateCall(workspaceId, callId, { status: 'failed', error: { code: 'NETWORK_LOST', detail: 'browser never joined' } });
      }, RESERVATION_MS).unref(),
    });
    this.log.info('call created', { callId, promptVersion: version.version });
    return { callId, livekitUrl: this.config.livekit.url, token, promptVersion: version.version, maxCallSeconds: demo.maxCallSeconds };
  }

  private async profileOf(ws: StoredWorkspace): Promise<AgentProfile> {
    const knowledge = await Knowledge.load(this.store, ws, this.providers.embeddings, this.log.child({ mod: 'knowledge', workspaceId: ws.workspaceId }));
    if (!knowledge.passages.length) throw new AppError('WORKSPACE_EMPTY', undefined, 409);
    return workspaceProfile(ws.name, knowledge);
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
    const reservation = this.reserved.get(callId);
    if (!reservation) throw new AppError('CALL_NOT_FOUND', 'call already used or expired', 410);
    const { workspaceId, profile } = reservation;
    const call = await this.store.getCall(workspaceId, callId);
    if (!call || call.sessionId !== sessionId) throw new AppError('CALL_NOT_FOUND', undefined, 404);
    if (call.status !== 'created' || !this.reserved.has(callId)) throw new AppError('CALL_NOT_FOUND', 'call already used or expired', 410);
    clearTimeout(reservation.timer);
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
        workspaceId,
        profile,
        stt: this.providers.stt(log, profile.keyterms),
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
