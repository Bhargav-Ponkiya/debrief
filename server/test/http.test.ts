import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEMO_WORKSPACE_ID,
  FILENAME_HEADER,
  REGION_HEADER,
  SESSION_HEADER,
  WORKSPACE_HEADER,
  type CreateWorkspaceResponse,
  type TranscriptTurn,
  type WorkspaceDto,
} from '@debrief/shared';
import { DEV_REGION_KEYS, REGION_PUBLIC_KEY } from '@debrief/shared/region-keys';
import { attestRegion } from '../../client/api/region';
import { loadConfig } from '../src/config/env';
import { MemoryStore } from '../src/db/store';
import { LearningService } from '../src/learning/service';
import { CallManager } from '../src/calls/manager';
import { createApp } from '../src/http/app';
import { configureLogger, logger } from '../src/lib/logger';
import { WorkspaceService } from '../src/workspaces/service';
import { DocumentService } from '../src/documents/service';
import { FakeEmbeddings, fakeImprovement, FakeLlm, FakeMedia, FakeStt, FakeTokens, FakeTts, RATE } from './fakes';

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
  await learning.seedIfEmpty(DEMO_WORKSPACE_ID);
  const llm = new FakeLlm();
  const tokens = new FakeTokens();
  const embeddings = new FakeEmbeddings();
  const workspaces = new WorkspaceService(store, learning, config.workspaces, logger);
  const documents = new DocumentService(store, embeddings, logger);
  const improvement = fakeImprovement(store, learning, llm, { documents, settings: { ...config.replay, gapMs: 0 } });
  const calls = new CallManager(
    config,
    store,
    learning,
    improvement,
    { llm, tokens, embeddings, ttsSampleRate: RATE, stt: () => new FakeStt(), tts: () => new FakeTts(), media: () => new FakeMedia() },
    logger,
  );
  const app = createApp({
    config,
    store,
    learning,
    improvement,
    calls,
    workspaces,
    documents,
    providers: { llm, tokens },
    log: logger,
    isReady: () => true,
    deepChecks: { fake: async () => undefined },
    startedAt: Date.now(),
  });
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return { base, store, calls, documents, workspaces, improvement, llm };
}

const session = '11111111-2222-4333-8444-555555555555';
const other = '99999999-2222-4333-8444-555555555555';
/** What the web host signs for a visitor from `country`. */
const from = (country: string, sid = session): Record<string, string> => {
  const { token } = attestRegion(new Headers({ 'x-vercel-ip-country': country, [SESSION_HEADER]: sid }), DEV_REGION_KEYS.private);
  return token ? { [REGION_HEADER]: token } : {};
};
const post = (base: string, sid?: string, origin = 'https://debrief.example', region = from('US', sid)) =>
  fetch(`${base}/api/calls`, { method: 'POST', headers: { Origin: origin, ...region, ...(sid ? { [SESSION_HEADER]: sid } : {}) } });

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

  it.each([
    ['Germany', from('DE'), 'paid_only (DE)'],
    ['the UK', from('GB'), 'paid_only (GB)'],
    ['China', from('CN'), 'unavailable (CN)'],
    ['an unknown country', {}, 'unknown (no country)'],
    ['a client that only claims to be in the US', { [REGION_HEADER]: 'US', 'x-vercel-ip-country': 'US', 'cf-ipcountry': 'US' }, 'unknown (no country)'],
    ['a client using someone else’s token', from('US', other), 'unknown (no country)'],
  ])('refuses a live call for %s, before reserving anything', async (_who, region, detail) => {
    const { base, calls } = await start();
    const res = await post(base, session, undefined, region);
    expect(res.status).toBe(451);
    expect(await res.json()).toEqual({ code: 'REGION_RESTRICTED', detail });
    expect(calls.activeCount).toBe(0);
    const list = await (await fetch(`${base}/api/calls`, { headers: { [SESSION_HEADER]: session } })).json();
    expect(list).toEqual([]);
  });

  it('tells the visitor in status whether they may call', async () => {
    const { base } = await start();
    const region = async (h: Record<string, string>) => (await (await fetch(`${base}/api/status`, { headers: { [SESSION_HEADER]: session, ...h } })).json()).region;
    expect(await region(from('IN'))).toEqual({ country: 'IN', live: true, reason: 'allowed' });
    expect(await region(from('FR'))).toEqual({ country: 'FR', live: false, reason: 'paid_only' });
    expect(await region({})).toEqual({ country: null, live: false, reason: 'unknown' });
  });

  it('opens to every country with REGION_GATE=false', async () => {
    const { base } = await start({ REGION_GATE: 'false' });
    expect((await post(base, session, undefined, from('DE'))).status).toBe(201);
  });

  it('uses production defaults on Render, even if NODE_ENV was forgotten', () => {
    expect(loadConfig({ ...env, RENDER: 'true' })).toMatchObject({ region: { gate: true, publicKey: REGION_PUBLIC_KEY }, mongo: { dbName: 'debrief' } });
    expect(loadConfig(env)).toMatchObject({ region: { publicKey: DEV_REGION_KEYS.public }, mongo: { dbName: 'debrief-dev' } });
    expect(() => loadConfig({ ...env, NODE_ENV: 'Production' })).toThrow(/NODE_ENV/);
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

  it('shows why a demo version went live without repeating the call it came from', async () => {
    const { base, store } = await start();
    await fetch(`${base}/api/prompt/versions`); // seeds version 1
    const added = { id: 'g1', text: 'Thank the caller first.', addedInVersion: 2, rationale: '' };
    const change = { action: 'add' as const, added, summary: 'Added' };
    const side = (pass: boolean) => ({ reply: 'Thanks Ann Lee, your bill is wrong.', pass, why: 'It thanked Ann Lee.' });
    const fixed = { reply: 'Fifteen dollars.', pass: true, why: 'Right.' };
    await store.createTrial(DEMO_WORKSPACE_ID, {
      trialId: 't1',
      source: 'call',
      callId: 'secret-call',
      goal: { criterion: 'acknowledged_first' },
      change,
      status: 'shipped',
      waitingFor: null,
      reason: null,
      progress: null,
      result: { problem: { kind: 'fix', label: 'x', before: side(false), after: side(true) }, tests: [{ question: 'How much?', before: fixed, after: fixed }], requests: 1 },
      toVersion: 2,
      createdAt: new Date(),
    });
    await store.insertVersion(DEMO_WORKSPACE_ID, {
      version: 2,
      parentVersion: 1,
      kind: 'learned',
      summary: 'Added',
      guidelines: [added],
      change,
      triggeredByCallId: null,
      scoreBefore: 70,
      trialId: 't1',
    });
    const body = await (await fetch(`${base}/api/prompt/versions`)).text();
    expect(body).not.toMatch(/Ann Lee|secret-call/);
    expect(JSON.parse(body)[0].trial.result).toMatchObject({ problem: { before: { pass: false }, after: { pass: true } }, tests: [{ question: 'How much?' }] });
  });

  it('protects the deep health check', async () => {
    const { base } = await start({ HEALTH_TOKEN: 'health-secret' });
    expect((await fetch(`${base}/api/health/deep`)).status).toBe(401);
    const ok = await fetch(`${base}/api/health/deep`, { headers: { Authorization: 'Bearer health-secret' } });
    expect(ok.status).toBe(200);
  });
});

describe('workspaces over HTTP', () => {
  const headers = (credential?: string, sid = session, region = from('US', sid)) => ({
    [SESSION_HEADER]: sid,
    ...region,
    ...(credential ? { [WORKSPACE_HEADER]: credential } : {}),
  });
  const create = async (base: string, name = 'Northwind Bikes', region = from('US')) => {
    const res = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { ...headers(undefined, session, region), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const body = (await res.json()) as CreateWorkspaceResponse;
    return { res, body, credential: `${body.workspace?.workspaceId}.${body.ownerKey}` };
  };
  const upload = (base: string, credential: string, name: string, body: string | Buffer, region = from('US')) =>
    fetch(`${base}/api/workspace/documents`, {
      method: 'POST',
      headers: { ...headers(credential, session, region), [FILENAME_HEADER]: encodeURIComponent(name) },
      body: new Uint8Array(Buffer.from(body)),
    });
  const read = async (base: string, credential: string) => (await (await fetch(`${base}/api/workspace`, { headers: headers(credential) })).json()) as WorkspaceDto;

  it('creates a private workspace, reads a document and takes a call about it', async () => {
    const { base, documents, store } = await start();
    const { res, body, credential } = await create(base, '  Northwind\n<b>Bikes</b> ');
    expect(res.status).toBe(201);
    expect(body.workspace).toMatchObject({ name: 'Northwind b Bikes b', reading: 'empty', documents: [] });
    expect(JSON.stringify([...store.workspaces.values()])).not.toContain(body.ownerKey);

    const call = () => fetch(`${base}/api/calls`, { method: 'POST', headers: headers(credential) });
    expect((await (await call()).json()).code).toBe('WORKSPACE_EMPTY');

    const up = await upload(base, credential, 'Überblick.md', '# Returns\nUnused bikes can be returned within 30 days.');
    expect(up.status).toBe(202);
    expect(await up.json()).toMatchObject({ name: 'Überblick.md', status: 'processing' });
    await documents.idle();
    expect(await read(base, credential)).toMatchObject({ reading: 'whole', documents: [{ status: 'ready', passages: 1 }] });
    expect((await call()).status).toBe(201);
    // The call belongs to that workspace, not to the demo's history.
    expect(await (await fetch(`${base}/api/calls`, { headers: headers() })).json()).toEqual([]);
    expect(await (await fetch(`${base}/api/calls`, { headers: headers(credential) })).json()).toHaveLength(1);
  });

  it('answers a wrong, partial or missing key with 404, never with another workspace or the demo', async () => {
    const { base } = await start({ WORKSPACES_PER_IP_DAY: '10' });
    const a = await create(base);
    const b = await create(base);
    const [idA] = a.credential.split('.');
    const [idB, keyB] = b.credential.split('.');
    for (const bad of [`${idA}.${keyB}`, idA, `${idA}.`, `${idB}.x`, DEMO_WORKSPACE_ID, `${DEMO_WORKSPACE_ID}.x`, 'x']) {
      for (const [method, path] of [
        ['GET', '/api/workspace'],
        ['DELETE', '/api/workspace'],
        ['GET', '/api/calls'],
        ['POST', '/api/calls'],
        ['GET', '/api/prompt/versions'],
        ['POST', '/api/workspace/messages'],
        ['GET', '/api/workspace/improve'],
        ['POST', `/api/workspace/gaps/${session}/answer`],
        ['DELETE', `/api/workspace/gaps/${session}`],
        ['POST', '/api/workspace/tests/draft'],
        ['POST', '/api/workspace/tests/approve'],
        ['DELETE', `/api/workspace/tests/${session}`],
        ['POST', '/api/workspace/trials'],
        ['POST', `/api/workspace/trials/${session}/run`],
        ['DELETE', `/api/workspace/trials/${session}`],
        ['POST', '/api/workspace/undo'],
      ]) {
        const res = await fetch(`${base}${path}`, { method, headers: headers(bad) });
        expect([bad, method, path, res.status]).toEqual([bad, method, path, 404]);
      }
    }
    expect((await fetch(`${base}/api/workspace`, { method: 'DELETE', headers: headers() })).status).toBe(404);
    expect((await read(base, b.credential)).workspaceId).toBe(idB);
  });

  it('refuses uploads from restricted countries before reading them, but still allows deleting', async () => {
    const { base, store } = await start();
    const { credential } = await create(base);
    for (const region of [from('DE'), {}]) {
      expect((await create(base, 'Second', region)).res.status).toBe(451);
      expect((await upload(base, credential, 'a.txt', 'hello there, some text', region)).status).toBe(451);
      const link = await fetch(`${base}/api/workspace/links`, {
        method: 'POST',
        headers: { ...headers(credential, session, region), 'Content-Type': 'application/json' },
        body: '{"url":"https://example.com"}',
      });
      expect(link.status).toBe(451);
    }
    expect(store.documents).toEqual([]);
    expect((await fetch(`${base}/api/workspace`, { method: 'DELETE', headers: headers(credential, session, from('DE')) })).status).toBe(200);
    expect(store.workspaces.size).toBe(0);
  });

  /** A workspace whose last call asked something the document doesn't answer. */
  const withGap = async () => {
    const t = await start();
    const { credential, body } = await create(t.base);
    const id = body.workspace.workspaceId;
    await upload(t.base, credential, 'a.txt', 'Our shop opens at nine every day.');
    await t.documents.idle();
    const turns: TranscriptTurn[] = [
      { index: 1, speaker: 'customer', text: 'Do you ship to Canada?', atMs: 0 },
      { index: 2, speaker: 'agent', text: 'No idea.', atMs: 1, grounding: 'unknown' },
    ];
    await t.improvement.logGaps(id, 'c', turns, []);
    const [gap] = await t.store.listGaps(id);
    const send = (path: string, method: string, payload?: unknown, region = from('US')) =>
      fetch(`${t.base}/api/workspace/${path}`, {
        method,
        headers: { ...headers(credential, session, region), 'Content-Type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    return { ...t, credential, id, gap, send };
  };

  it('makes no model request for an owner in a restricted country, but still lets them tidy up', async () => {
    const { store, llm, id, gap, send } = await withGap();
    let asked = 0;
    llm.generateJson = async () => (asked++, {}) as never;
    for (const region of [from('DE'), from('CN'), {}]) {
      for (const [path, payload] of [
        [`gaps/${gap.gapId}/answer`, { answer: 'Yes.' }],
        ['tests/draft', {}],
        ['trials', { text: 'Thank the caller first, then answer.' }],
        [`trials/${session}/run`, {}],
      ] as const)
        expect([path, (await send(path, 'POST', payload, region)).status]).toEqual([path, 451]);
    }
    expect([asked, llm.histories.length, (await store.listGaps(id))[0].answer]).toEqual([0, 0, null]);
    expect((await send('improve', 'GET', undefined, from('DE'))).status).toBe(200);
    expect((await send(`gaps/${gap.gapId}`, 'DELETE', undefined, from('DE'))).status).toBe(200);
  });

  it('takes the owner’s answer, and asks for tests before it tries a guideline', async () => {
    const { base, credential, gap, send } = await withGap();
    expect((await read(base, credential)).openGaps).toBe(1);
    expect(await (await send(`gaps/${gap.gapId}/answer`, 'POST', { answer: 'Yes, it takes a week.' })).json()).toMatchObject({ answer: 'Yes, it takes a week.' });
    expect(await read(base, credential)).toMatchObject({ openGaps: 0, documents: [{ kind: 'text' }, { kind: 'answers', status: 'ready' }] });

    const refused = await send('trials', 'POST', { text: 'Give everyone a free bike.' });
    expect([refused.status, await refused.json()]).toMatchObject([422, { code: 'CHANGE_REFUSED', detail: expect.stringMatching(/offers/) }]);
    expect(await (await send('trials', 'POST', { text: 'Thank the caller first, then answer.' })).json()).toMatchObject({ code: 'TESTS_NEEDED' });
    expect((await send('tests/approve', 'POST', { testIds: ['x'] })).status).toBe(400);
    expect(await (await send('tests/approve', 'POST', { testIds: [session] })).json()).toEqual({ approved: 0 });
    expect((await send('undo', 'POST', {})).status).toBe(409);
  });

  it('limits file type, size, number of files and number of workspaces', async () => {
    const { base, documents } = await start({ WORKSPACES_PER_IP_DAY: '1' });
    const { credential } = await create(base);
    expect((await (await create(base)).body) as unknown).toMatchObject({ code: 'WORKSPACE_LIMIT' });
    const code = async (r: Promise<Response>) => ((await (await r).json()) as { code: string }).code;
    expect(await code(upload(base, credential, 'x.exe', 'MZ...'))).toBe('FILE_TYPE');
    expect(await code(upload(base, credential, 'big.txt', 'a'.repeat(2 * 1024 * 1024 + 1)))).toBe('FILE_TOO_LARGE');
    for (let i = 0; i < 10; i++) expect((await upload(base, credential, `${i}.txt`, 'Our shop opens at nine every day.')).status).toBe(202);
    expect(await code(upload(base, credential, '11.txt', 'Our shop opens at nine every day.'))).toBe('DOCUMENT_LIMIT');
    await documents.idle();
  });

  it('takes a message for the team and lets the owner clear it', async () => {
    const { base } = await start();
    const { credential } = await create(base);
    const res = await fetch(`${base}/api/workspace/messages`, {
      method: 'POST',
      headers: { ...headers(credential), 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Do you ship to Canada?', contact: 'sam@example.com', callId: session }),
    });
    expect(res.status).toBe(201);
    const { messages } = await read(base, credential);
    expect(messages).toMatchObject([{ question: 'Do you ship to Canada?', contact: 'sam@example.com', callId: null }]);
    await fetch(`${base}/api/workspace/messages/${messages[0].messageId}`, { method: 'DELETE', headers: headers(credential) });
    expect((await read(base, credential)).messages).toEqual([]);
  });

  it('forgets a workspace that nobody used, with everything in it', async () => {
    const { base, store, documents, workspaces } = await start();
    const { credential, body } = await create(base);
    await upload(base, credential, 'a.txt', 'Our shop opens at nine every day.');
    await documents.idle();
    await store.updateWorkspace(body.workspace.workspaceId, { expiresAt: new Date(Date.now() - 1) });
    expect((await fetch(`${base}/api/workspace`, { headers: headers(credential) })).status).toBe(404);
    expect(await workspaces.sweepExpired()).toBe(1);
    expect([store.workspaces.size, store.documents.length, store.passages.length]).toEqual([0, 0, 0]);
    expect((await store.listVersions(DEMO_WORKSPACE_ID, 5)).length).toBe(1);
  });
});
