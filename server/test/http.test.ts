import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_HEADER } from '@debrief/shared';
import { loadConfig } from '../src/config/env';
import { MemoryStore } from '../src/db/store';
import { LearningService } from '../src/learning/service';
import { CallManager } from '../src/calls/manager';
import { createApp } from '../src/http/app';
import { configureLogger, logger } from '../src/lib/logger';
import { FakeLlm, FakeMedia, FakeStt, FakeTokens, FakeTts, RATE } from './fakes';

configureLogger({ level: 'error', pretty: true });

const env = {
  MONGODB_URI: 'mongodb://localhost/x',
  LIVEKIT_URL: 'wss://demo.livekit.cloud',
  LIVEKIT_API_KEY: 'k',
  LIVEKIT_API_SECRET: 's',
  DEEPGRAM_API_KEY: 'd',
  GEMINI_API_KEY: 'g',
  CLIENT_URL: 'https://debrief.example',
  CALLS_PER_IP_HOUR: '2',
  ADMIN_TOKEN: 'admin-secret-token',
};

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

async function start(overrides: Record<string, string> = {}) {
  const config = loadConfig({ ...env, ...overrides });
  const store = new MemoryStore();
  const learning = new LearningService(store, config.learning, logger);
  await learning.seedIfEmpty();
  const llm = new FakeLlm();
  const tokens = new FakeTokens();
  const calls = new CallManager(
    config,
    store,
    learning,
    { llm, tokens, ttsSampleRate: RATE, stt: () => new FakeStt(), tts: () => new FakeTts(), media: () => new FakeMedia() },
    logger,
  );
  const app = createApp({
    config,
    store,
    learning,
    calls,
    providers: { llm, tokens },
    log: logger,
    isReady: () => true,
    deepChecks: { fake: async () => undefined },
    startedAt: Date.now(),
  });
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return { base, store };
}

const session = '11111111-2222-4333-8444-555555555555';
const other = '99999999-2222-4333-8444-555555555555';
const post = (base: string, sid?: string, origin = 'https://debrief.example') =>
  fetch(`${base}/api/calls`, { method: 'POST', headers: { Origin: origin, ...(sid ? { [SESSION_HEADER]: sid } : {}) } });

describe('HTTP API', () => {
  it('reports health and status', async () => {
    const { base } = await start();
    const h = await (await fetch(`${base}/api/health`)).json();
    expect(h).toMatchObject({ ok: true, ready: true, demoEnabled: true });
    const s = await (await fetch(`${base}/api/status`)).json();
    expect(s).toMatchObject({ maxCallSeconds: 180, promptVersion: 1 });
  });

  it('rejects foreign origins with 403', async () => {
    const { base } = await start();
    expect((await post(base, session, 'https://evil.example')).status).toBe(403);
  });

  it('requires a session id', async () => {
    const { base } = await start();
    const res = await post(base);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_REQUEST');
  });

  it('creates a call with a short-lived token and enforces the hourly limit', async () => {
    const { base } = await start();
    const first = await post(base, session);
    expect(first.status).toBe(201);
    const body = await first.json();
    expect(body).toMatchObject({ token: 'customer-token', maxCallSeconds: 180, promptVersion: 1 });
    expect((await post(base, session)).status).toBe(201);
    const third = await post(base, session);
    expect(third.status).toBe(429);
    expect((await third.json()).code).toBe('RATE_LIMITED');
  });

  it('enforces the global daily cap', async () => {
    const { base } = await start({ CALLS_PER_DAY: '1', CALLS_PER_IP_HOUR: '10' });
    expect((await post(base, session)).status).toBe(201);
    const res = await post(base, other);
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe('DAILY_LIMIT');
    expect(res.headers.get('retry-after')).toBeTruthy();
  });

  it('pauses the demo with the kill switch', async () => {
    const { base } = await start({ DEMO_ENABLED: 'false', DEMO_PAUSED_REASON: 'maintenance' });
    const res = await post(base, session);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'DEMO_PAUSED', detail: 'maintenance' });
  });

  it('caps concurrent calls', async () => {
    const { base } = await start({ MAX_CONCURRENT_CALLS: '1', CALLS_PER_IP_HOUR: '10' });
    expect((await post(base, session)).status).toBe(201);
    const res = await post(base, session);
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('CAPACITY_FULL');
  });

  it('only shows a call to the browser session that made it', async () => {
    const { base } = await start();
    const { callId } = await (await post(base, session)).json();
    const mine = await fetch(`${base}/api/calls/${callId}`, { headers: { [SESSION_HEADER]: session } });
    expect(mine.status).toBe(200);
    const theirs = await fetch(`${base}/api/calls/${callId}`, { headers: { [SESSION_HEADER]: other } });
    expect(theirs.status).toBe(404);
    const list = await (await fetch(`${base}/api/calls`, { headers: { [SESSION_HEADER]: session } })).json();
    expect(list).toHaveLength(1);
  });

  it('lists prompt versions and protects rollback', async () => {
    const { base } = await start();
    const versions = await (await fetch(`${base}/api/prompt/versions`)).json();
    expect(versions[0]).toMatchObject({ version: 1, kind: 'seed', active: true });
    const denied = await fetch(`${base}/api/admin/rollback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toVersion: 1 }) });
    expect(denied.status).toBe(401);
    const ok = await fetch(`${base}/api/admin/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret-token' },
      body: JSON.stringify({ toVersion: 1 }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).version).toBe(2);
  });

  it('protects the deep health check', async () => {
    const { base } = await start({ HEALTH_TOKEN: 'health-secret' });
    expect((await fetch(`${base}/api/health/deep`)).status).toBe(401);
    const ok = await fetch(`${base}/api/health/deep`, { headers: { Authorization: 'Bearer health-secret' } });
    expect(ok.status).toBe(200);
  });
});
