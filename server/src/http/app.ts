import { timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { REGION_HEADER, SESSION_HEADER, isUuid, type HealthResponse, type StatusResponse } from '@debrief/shared';
import type { Config } from '../config/env';
import type { Store } from '../db/store';
import type { LearningService } from '../learning/service';
import type { CallManager, ProviderFactory } from '../calls/manager';
import { AppError, classifyError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import { regionOf } from './region';
import { toDetail, toSummary, toVersionDto } from './dto';

export interface AppDeps {
  config: Config;
  store: Store;
  learning: LearningService;
  calls: CallManager;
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
      allowedHeaders: ['Content-Type', 'Authorization', SESSION_HEADER, REGION_HEADER],
      methods: ['GET', 'POST'],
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
      const version = d.isReady() ? (await d.learning.current()).version : 0;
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

  app.post(
    '/api/calls',
    requireReady,
    asyncRoute(async (req, res) => {
      const sessionId = sessionOf(req);
      const out = await d.calls.create({ sessionId, ip: req.ip ?? 'unknown', region: regionOf(req, d.config) });
      res.status(201).json(out);
    }),
  );

  app.get(
    '/api/calls',
    requireReady,
    asyncRoute(async (req, res) => {
      const calls = await d.store.listCallsBySession(sessionOf(req), 20);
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
      const call = isUuid(callId) ? await d.store.getCall(callId) : null;
      if (!call || call.sessionId !== sessionId) throw new AppError('CALL_NOT_FOUND', undefined, 404);
      res.setHeader('Cache-Control', 'no-store');
      res.json(toDetail(call));
    }),
  );

  app.get(
    '/api/prompt/versions',
    requireReady,
    asyncRoute(async (_req, res) => {
      const versions = await d.store.listVersions(30);
      const stats = await d.store.versionStats(versions.map((v) => v.version));
      const active = versions[0]?.version ?? 0;
      res.setHeader('Cache-Control', 'no-store');
      res.json(versions.map((v) => toVersionDto(v, stats.get(v.version), active)));
    }),
  );

  app.post(
    '/api/admin/rollback',
    requireReady,
    asyncRoute(async (req, res) => {
      if (!bearerMatches(req, d.config.secrets.adminToken)) throw new AppError('INVALID_REQUEST', 'admin token required', 401);
      const to = Number((req.body as { toVersion?: unknown })?.toVersion);
      if (!Number.isInteger(to) || to < 1) throw new AppError('INVALID_REQUEST', 'toVersion must be a positive integer', 400);
      if (!(await d.store.getVersion(to))) throw new AppError('INVALID_REQUEST', `version ${to} does not exist`, 404);
      const saved = await d.learning.manualRollback(to);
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
    const appErr = classifyError(err);
    if (appErr.httpStatus >= 500 && appErr.code !== 'DEMO_PAUSED' && appErr.code !== 'CAPACITY_FULL') d.log.error('request failed', { code: appErr.code, err });
    if (appErr.retryAfterSec) res.setHeader('Retry-After', String(appErr.retryAfterSec));
    res.status(appErr.httpStatus).json(appErr.toBody());
  });

  return app;
}
