import { timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import {
  DEMO_WORKSPACE_ID,
  FILENAME_HEADER,
  REGION_HEADER,
  SESSION_HEADER,
  WORKSPACE_HEADER,
  WORKSPACE_LIMITS,
  isUuid,
  type HealthResponse,
  type StatusResponse,
} from '@debrief/shared';
import type { Config } from '../config/env';
import type { Store, StoredCall, StoredWorkspace } from '../db/store';
import type { LearningService } from '../learning/service';
import { toTrialDto, withoutCaller, type ImprovementService } from '../learning/improvement';
import { hashIp, type CallManager, type ProviderFactory } from '../calls/manager';
import { toMessageDto, type WorkspaceService } from '../workspaces/service';
import type { DocumentService } from '../documents/service';
import { cleanText } from '../documents/extract';
import { AppError, classifyError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import { regionOf } from './region';
import { toDetail, toSummary, toVersionDto } from './dto';

export interface AppDeps {
  config: Config;
  store: Store;
  learning: LearningService;
  improvement: ImprovementService;
  calls: CallManager;
  workspaces: WorkspaceService;
  documents: DocumentService;
  providers: Pick<ProviderFactory, 'llm' | 'tokens'>;
  log: Logger;
  /** Database connected and prompt seeded. */
  isReady: () => boolean;
  deepChecks: Record<string, () => Promise<void>>;
  startedAt: number;
}

const asyncRoute = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

function bearerMatches(req: Request, expected: string | null): boolean {
  if (!expected) return false;
  const got = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sessionOf(req: Request): string {
  const s = req.header(SESSION_HEADER);
  if (!isUuid(s)) throw new AppError('INVALID_REQUEST', `missing or invalid ${SESSION_HEADER} header`, 400);
  return s.toLowerCase();
}

export function createApp(d: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Render (and most PaaS) put exactly one proxy in front; req.ip is then the visitor's address.
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !d.config.clientOrigins.includes(origin)) {
      res.status(403).json({ code: 'INVALID_REQUEST', detail: 'origin not allowed' });
      return;
    }
    next();
  });
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || d.config.clientOrigins.includes(origin)),
      allowedHeaders: ['Content-Type', 'Authorization', SESSION_HEADER, REGION_HEADER, WORKSPACE_HEADER, FILENAME_HEADER],
      methods: ['GET', 'POST', 'DELETE'],
      maxAge: 600,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Cheap, unauthenticated endpoints used by the UI's wake-up check and uptime pings.
  app.get('/api/health', (_req, res) => {
    const body: HealthResponse = {
      ok: true,
      ready: d.isReady(),
      demoEnabled: d.config.demo.enabled,
      version: d.config.appVersion,
      uptimeSec: Math.round((Date.now() - d.startedAt) / 1000),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.status(body.ready ? 200 : 503).json(body);
  });

  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) => res.status(429).json({ code: 'RATE_LIMITED', retryAfterSec: 60 }),
    }),
  );

  // Touches every provider with a free, read-only call. Protected so strangers can't burn quota.
  app.get(
    '/api/health/deep',
    asyncRoute(async (req, res) => {
      if (!bearerMatches(req, d.config.secrets.healthToken)) {
        res.status(401).json({ code: 'INVALID_REQUEST', detail: 'health token required' });
        return;
      }
      const results: Record<string, { ok: boolean; ms: number; code?: string }> = {};
      await Promise.all(
        Object.entries(d.deepChecks).map(async ([name, check]) => {
          const t = Date.now();
          try {
            await check();
            results[name] = { ok: true, ms: Date.now() - t };
          } catch (err) {
            results[name] = { ok: false, ms: Date.now() - t, code: classifyError(err).code };
          }
        }),
      );
      const ok = Object.values(results).every((r) => r.ok);
      d.log.info('deep health', { ok, results });
      res.status(ok ? 200 : 503).json({ ok, checkedAt: new Date().toISOString(), results });
    }),
  );

  app.get(
    '/api/status',
    asyncRoute(async (req, res) => {
      const version = d.isReady() ? (await d.learning.current(DEMO_WORKSPACE_ID)).version : 0;
      const body: StatusResponse = {
        demoEnabled: d.config.demo.enabled,
        pausedReason: d.config.demo.enabled ? null : d.config.demo.pausedReason,
        maxCallSeconds: d.config.demo.maxCallSeconds,
        activeCalls: d.calls.activeCount,
        maxConcurrentCalls: d.config.demo.maxConcurrentCalls,
        promptVersion: version,
        region: regionOf(req, d.config),
        models: { stt: d.config.deepgram.sttModel, llm: d.config.gemini.model, tts: d.config.deepgram.ttsVoice, reviewer: d.config.gemini.reviewerModel },
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    }),
  );

  const requireReady = (_req: Request, _res: Response, next: NextFunction) =>
    d.isReady() ? next() : next(new AppError('SERVER_UNREACHABLE', 'database still connecting', 503, 10));

  /** The workspace a request is about: none means the demo; a wrong credential is an error, never the demo. */
  const workspaceOf = async (req: Request): Promise<StoredWorkspace | null> => {
    const credential = req.header(WORKSPACE_HEADER);
    return credential === undefined ? null : d.workspaces.open(credential);
  };
  const ownWorkspace = (req: Request) => d.workspaces.open(req.header(WORKSPACE_HEADER));
  const idOf = (ws: StoredWorkspace | null) => ws?.workspaceId ?? DEMO_WORKSPACE_ID;

  /** Anything that sends a visitor's text to Gemini, now or later, is limited to the same countries as calls. */
  const requireRegion = (req: Request, _res: Response, next: NextFunction) => {
    const region = regionOf(req, d.config);
    if (!region.live) return next(new AppError('REGION_RESTRICTED', `${region.reason} (${region.country ?? 'no country'})`, 451));
    if (!d.config.demo.enabled) return next(new AppError('DEMO_PAUSED', d.config.demo.pausedReason ?? undefined, 503));
    next();
  };
  const uploadLimit = rateLimit({
    windowMs: 3600_000,
    limit: 40,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ code: 'RATE_LIMITED', detail: 'uploads', retryAfterSec: 3600 }),
  });

  app.post(
    '/api/workspaces',
    requireReady,
    requireRegion,
    asyncRoute(async (req, res) => {
      const out = await d.workspaces.create((req.body as { name?: unknown })?.name, hashIp(req.ip ?? 'unknown', d.config.secrets.ipHashSalt));
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(out);
    }),
  );

  app.get(
    '/api/workspace',
    requireReady,
    asyncRoute(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await d.workspaces.describe(await ownWorkspace(req)));
    }),
  );

  // Deleting stays possible everywhere, including where uploads aren't.
  app.delete(
    '/api/workspace',
    requireReady,
    asyncRoute(async (req, res) => {
      await d.workspaces.remove((await ownWorkspace(req)).workspaceId);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/workspace/documents',
    requireReady,
    requireRegion,
    uploadLimit,
    // The credential is checked before the body is read, so strangers can't make the server buffer files.
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      await new Promise<void>((resolve, reject) =>
        express.raw({ type: () => true, limit: WORKSPACE_LIMITS.maxFileBytes })(req, res, (err?: unknown) => (err ? reject(err as Error) : resolve())),
      );
      let name = '';
      try {
        name = decodeURIComponent(req.header(FILENAME_HEADER) ?? '');
      } catch {
        /* reported below */
      }
      if (!name || !Buffer.isBuffer(req.body)) throw new AppError('INVALID_REQUEST', 'a file and its name are required', 400);
      res.status(202).json(await d.documents.addFile(ws.workspaceId, name, req.body));
    }),
  );

  app.post(
    '/api/workspace/links',
    requireReady,
    requireRegion,
    uploadLimit,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      const url = (req.body as { url?: unknown })?.url;
      if (typeof url !== 'string' || !url.trim() || url.length > 2000) throw new AppError('INVALID_REQUEST', 'a web address is required', 400);
      res.status(202).json(await d.documents.addUrl(ws.workspaceId, url));
    }),
  );

  app.delete(
    '/api/workspace/documents/:documentId',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      if (!isUuid(req.params.documentId) || !(await d.documents.remove(ws.workspaceId, req.params.documentId))) throw new AppError('INVALID_REQUEST', 'no such document', 404);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/workspace/messages',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      const body = (req.body ?? {}) as { callId?: unknown; question?: unknown; contact?: unknown };
      const text = (v: unknown) => (typeof v === 'string' ? cleanText(v) : '');
      const question = text(body.question).slice(0, 500);
      const contact = text(body.contact).slice(0, 120) || null;
      if (question.length < 3) throw new AppError('INVALID_REQUEST', 'a question is required', 400);
      if ((await d.store.listMessages(ws.workspaceId, 100)).length >= 100) throw new AppError('RATE_LIMITED', 'message inbox is full', 429);
      const callId = isUuid(body.callId) && (await d.store.getCall(ws.workspaceId, body.callId)) ? body.callId : null;
      const message = { messageId: randomUUID(), callId, question, contact, createdAt: new Date() };
      await d.store.createMessage(ws.workspaceId, message);
      res.status(201).json(toMessageDto(message));
    }),
  );

  app.delete(
    '/api/workspace/messages/:messageId',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      if (!(await d.store.deleteMessage(ws.workspaceId, req.params.messageId))) throw new AppError('INVALID_REQUEST', 'no such message', 404);
      res.json({ ok: true });
    }),
  );

  // ── improving the agent ──

  app.get(
    '/api/workspace/improve',
    requireReady,
    asyncRoute(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await d.improvement.overview(await ownWorkspace(req)));
    }),
  );

  // An answer goes to Gemini with the documents, so it follows the same country rule as an upload.
  app.post(
    '/api/workspace/gaps/:gapId/answer',
    requireReady,
    requireRegion,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      res.json(await d.improvement.answerGap(ws.workspaceId, req.params.gapId, (req.body as { answer?: unknown })?.answer));
    }),
  );

  app.delete(
    '/api/workspace/gaps/:gapId',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      if (!(await d.improvement.deleteGap(ws.workspaceId, req.params.gapId))) throw new AppError('INVALID_REQUEST', 'no such question', 404);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/workspace/tests/draft',
    requireReady,
    requireRegion,
    asyncRoute(async (req, res) => {
      res.status(201).json(await d.improvement.draft(await ownWorkspace(req)));
    }),
  );

  app.post(
    '/api/workspace/tests/approve',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      const ids = (req.body as { testIds?: unknown })?.testIds;
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every(isUuid)) throw new AppError('INVALID_REQUEST', 'test ids are required', 400);
      res.json({ approved: await d.store.approveTests(ws.workspaceId, ids) });
    }),
  );

  app.delete(
    '/api/workspace/tests/:testId',
    requireReady,
    asyncRoute(async (req, res) => {
      const ws = await ownWorkspace(req);
      if (!(await d.store.deleteTest(ws.workspaceId, req.params.testId))) throw new AppError('INVALID_REQUEST', 'no such test', 404);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/workspace/trials',
    requireReady,
    requireRegion,
    asyncRoute(async (req, res) => {
      res.status(202).json(await d.improvement.propose(await ownWorkspace(req), (req.body as { text?: unknown })?.text));
    }),
  );

  app.post(
    '/api/workspace/trials/:trialId/run',
    requireReady,
    requireRegion,
    asyncRoute(async (req, res) => {
      res.status(202).json(await d.improvement.resume(await ownWorkspace(req), req.params.trialId));
    }),
  );

  app.delete(
    '/api/workspace/trials/:trialId',
    requireReady,
    asyncRoute(async (req, res) => {
      await d.improvement.discard((await ownWorkspace(req)).workspaceId, req.params.trialId);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/workspace/undo',
    requireReady,
    asyncRoute(async (req, res) => {
      await d.improvement.undo((await ownWorkspace(req)).workspaceId);
      res.json({ ok: true });
    }),
  );

  /** Puts passage text back next to the replies that cite it. A deleted document's text is gone. */
  const withSources = async (call: StoredCall): Promise<StoredCall> => {
    const ids = [...new Set(call.turns.flatMap((t) => t.sources?.map((s) => s.passageId) ?? []))];
    if (!ids.length) return call;
    const texts = new Map((await d.store.listPassages(call.workspaceId, ids)).map((p) => [p.passageId, p.text]));
    return { ...call, turns: call.turns.map((t) => (t.sources ? { ...t, sources: t.sources.map((s) => ({ ...s, text: texts.get(s.passageId) ?? null })) } : t)) };
  };

  app.post(
    '/api/calls',
    requireReady,
    asyncRoute(async (req, res) => {
      const sessionId = sessionOf(req);
      const out = await d.calls.create({ sessionId, ip: req.ip ?? 'unknown', region: regionOf(req, d.config), workspace: await workspaceOf(req) });
      res.status(201).json(out);
    }),
  );

  app.get(
    '/api/calls',
    requireReady,
    asyncRoute(async (req, res) => {
      const calls = await d.store.listCallsBySession(idOf(await workspaceOf(req)), sessionOf(req), 20);
      res.setHeader('Cache-Control', 'no-store');
      res.json(calls.map(toSummary));
    }),
  );

  app.get(
    '/api/calls/:callId',
    requireReady,
    asyncRoute(async (req, res) => {
      const sessionId = sessionOf(req);
      const callId = req.params.callId;
      const call = isUuid(callId) ? await d.store.getCall(idOf(await workspaceOf(req)), callId) : null;
      if (!call || call.sessionId !== sessionId) throw new AppError('CALL_NOT_FOUND', undefined, 404);
      res.setHeader('Cache-Control', 'no-store');
      const [full, trial, gaps] = await Promise.all([
        withSources(call),
        d.improvement.trialOfCall(call.workspaceId, call.callId),
        d.improvement.gapsOfCall(call.workspaceId, call.callId),
      ]);
      res.json(toDetail(full, { trial, gaps }));
    }),
  );

  app.get(
    '/api/prompt/versions',
    requireReady,
    asyncRoute(async (req, res) => {
      const workspaceId = idOf(await workspaceOf(req));
      const versions = await d.store.listVersions(workspaceId, 30);
      const trials = new Map(
        (await d.store.listTrials(workspaceId, 200)).map((t) => [t.trialId, workspaceId === DEMO_WORKSPACE_ID ? withoutCaller(toTrialDto(t)) : toTrialDto(t)]),
      );
      const stats = await d.store.versionStats(
        workspaceId,
        versions.map((v) => v.version),
      );
      const active = versions[0]?.version ?? 0;
      res.setHeader('Cache-Control', 'no-store');
      res.json(versions.map((v) => toVersionDto(v, stats.get(v.version), active, v.trialId ? trials.get(v.trialId) : undefined)));
    }),
  );

  app.post(
    '/api/admin/rollback',
    requireReady,
    asyncRoute(async (req, res) => {
      if (!bearerMatches(req, d.config.secrets.adminToken)) throw new AppError('INVALID_REQUEST', 'admin token required', 401);
      const to = Number((req.body as { toVersion?: unknown })?.toVersion);
      if (!Number.isInteger(to) || to < 1) throw new AppError('INVALID_REQUEST', 'toVersion must be a positive integer', 400);
      if (!(await d.store.getVersion(DEMO_WORKSPACE_ID, to))) throw new AppError('INVALID_REQUEST', `version ${to} does not exist`, 404);
      const saved = await d.learning.manualRollback(DEMO_WORKSPACE_ID, to);
      d.log.warn('manual rollback', { to, newVersion: saved.version });
      res.json({ version: saved.version, guidelines: saved.guidelines.length });
    }),
  );

  app.use('/api', (_req, res) => res.status(404).json({ code: 'INVALID_REQUEST', detail: 'unknown endpoint' }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ code: 'INVALID_REQUEST', detail: 'invalid JSON' });
      return;
    }
    if ((err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({ code: 'FILE_TOO_LARGE' });
      return;
    }
    const appErr = classifyError(err);
    if (appErr.httpStatus >= 500 && appErr.code !== 'DEMO_PAUSED' && appErr.code !== 'CAPACITY_FULL') d.log.error('request failed', { code: appErr.code, err });
    if (appErr.retryAfterSec) res.setHeader('Retry-After', String(appErr.retryAfterSec));
    res.status(appErr.httpStatus).json(appErr.toBody());
  });

  return app;
}
