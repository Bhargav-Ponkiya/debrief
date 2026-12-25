/**
 * Workspace A must not be able to read, search or change anything of workspace B. The same suite runs against
 * the in-memory store and, when TEST_MONGODB_URI is set (always in CI), against the real MongoDB one.
 * TEST_VECTOR_SEARCH=1 adds Atlas vector search, which a plain MongoDB server doesn't have.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_WORKSPACE_ID } from '@debrief/shared';
import { MemoryStore, type Store, type StoredWorkspace } from '../src/db/store';
import { MongoStore } from '../src/db/mongoStore';
import { configureLogger, logger } from '../src/lib/logger';

configureLogger({ level: 'error', pretty: true });

const uri = process.env.TEST_MONGODB_URI;
const vectorSearch = process.env.TEST_VECTOR_SEARCH === '1';
const backends: Array<[string, boolean, () => Promise<Store>]> = [
  ['memory', true, async () => new MemoryStore()],
  ...(uri
    ? ([
        [
          'mongodb',
          vectorSearch,
          async () => {
            const store = new MongoStore(logger);
            await store.connect(uri, process.env.TEST_MONGODB_DB ?? 'debrief-test');
            if (vectorSearch) await store.ensureVectorIndex();
            return store;
          },
        ],
      ] as Array<[string, boolean, () => Promise<Store>]>)
    : []),
];

const vector = (seed: number) => Array.from({ length: 768 }, (_, i) => Math.sin(seed * (i + 1)));

describe.each(backends)('workspace isolation in the %s store', (name, searches, connect) => {
  let store: Store;
  const a = randomUUID();
  const b = randomUUID();

  async function fill(ws: string, seed: number) {
    const record: StoredWorkspace = {
      workspaceId: ws,
      name: ws,
      keyHash: 'h',
      ipHash: `ip-${ws}`,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      vectors: 'ready',
    };
    await store.createWorkspace(record);
    const ids = {
      documentId: randomUUID(),
      passageId: randomUUID(),
      callId: randomUUID(),
      messageId: randomUUID(),
      gapId: randomUUID(),
      testId: randomUUID(),
      trialId: randomUUID(),
    };
    const base = { name: 'Doc', kind: 'text' as const, url: null, status: 'ready' as const, stage: null, error: null, chars: 9, passages: 1, createdAt: new Date() };
    await store.createDocument(ws, { ...base, documentId: ids.documentId });
    await store.insertPassages(ws, [{ passageId: ids.passageId, documentId: ids.documentId, documentName: 'Doc', ord: 0, label: null, text: `secret of ${ws}` }]);
    await store.setVectors(ws, [{ passageId: ids.passageId, text: `secret of ${ws}`, vector: vector(seed) }]);
    await store.createMessage(ws, { messageId: ids.messageId, callId: null, question: `question of ${ws}`, contact: null, createdAt: new Date() });
    await store.createCall(ws, { callId: ids.callId, sessionId: 'same-browser', ipHash: 'ip', roomName: 'r', promptVersion: 1 });
    await store.insertVersion(ws, {
      version: 1,
      parentVersion: null,
      kind: 'seed',
      summary: `seed of ${ws}`,
      guidelines: [],
      change: null,
      triggeredByCallId: null,
      scoreBefore: null,
    });
    const at = new Date();
    await store.createGap(ws, { gapId: ids.gapId, question: `gap of ${ws}`, callIds: [], times: 1, createdAt: at, lastAskedAt: at, answer: 'yes', documentId: ids.documentId });
    await store.insertTests(ws, [
      {
        testId: ids.testId,
        kind: 'answer',
        question: `test of ${ws}`,
        expected: 'x',
        quote: null,
        source: null,
        documentId: ids.documentId,
        passageId: null,
        approved: false,
        createdAt: at,
      },
    ]);
    await store.createTrial(ws, {
      trialId: ids.trialId,
      source: 'owner',
      callId: null,
      goal: null,
      change: { action: 'add', summary: `trial of ${ws}` },
      status: 'waiting',
      waitingFor: 'tests',
      reason: null,
      progress: null,
      result: null,
      toVersion: null,
      createdAt: at,
    });
    return ids;
  }
  let idsA: Awaited<ReturnType<typeof fill>>;
  let idsB: Awaited<ReturnType<typeof fill>>;
  const everythingOf = async (ws: string) =>
    JSON.stringify(
      await Promise.all([
        store.getWorkspace(ws),
        store.listDocuments(ws),
        store.listPassages(ws),
        store.listMessages(ws, 50),
        store.listCallsBySession(ws, 'same-browser', 50),
        store.listVersions(ws, 50),
        store.latestVersion(ws),
        store.listGaps(ws),
        store.listTests(ws),
        store.listTrials(ws, 50),
        [...(await store.versionStats(ws, [1])).entries()],
      ]),
    );

  beforeAll(async () => {
    store = await connect();
    idsA = await fill(a, 1);
    idsB = await fill(b, 2);
  }, 240_000);
  afterAll(async () => {
    await store.deleteWorkspace(a);
    await store.deleteWorkspace(b);
    if (name === 'mongodb') await mongoose.disconnect();
  }, 30_000);

  it('A reads only its own data', async () => {
    const mine = await everythingOf(a);
    expect(mine).toContain(`secret of ${a}`);
    for (const id of [b, ...Object.values(idsB)]) expect(mine).not.toContain(id);
  });

  it('A cannot read B’s records even when it knows their ids', async () => {
    expect(await store.getDocument(a, idsB.documentId)).toBeNull();
    expect(await store.listPassages(a, [idsB.passageId])).toEqual([]);
    expect(await store.getCall(a, idsB.callId)).toBeNull();
    expect(await store.getTrial(a, idsB.trialId)).toBeNull();
    expect(await store.listCallsBySession(a, 'same-browser', 50)).toHaveLength(1);
  });

  it.runIf(searches)(
    'A’s search never returns B’s passages, even for B’s exact vector',
    async () => {
      const search = (ws: string, seed: number) => store.searchPassages(ws, vector(seed), 10).then((hits) => hits.map((h) => h.passageId));
      // Atlas makes new vectors searchable after a few seconds; wait until B can find its own.
      for (let i = 0; i < 60 && !((await search(b, 2)).includes(idsB.passageId) && (await search(a, 1)).includes(idsA.passageId)); i++)
        await new Promise((r) => setTimeout(r, 1000));
      expect(await search(b, 2)).toEqual([idsB.passageId]);
      expect(await search(a, 2)).toEqual([idsA.passageId]);
      expect(await search(DEMO_WORKSPACE_ID, 2)).toEqual([]);
    },
    90_000,
  );

  it('A cannot change or delete anything of B', async () => {
    const before = await everythingOf(b);
    await store.updateDocument(a, idsB.documentId, { name: 'changed', status: 'failed' });
    await store.updateCall(a, idsB.callId, { status: 'failed' });
    await store.setVectors(a, [{ passageId: idsB.passageId, text: `secret of ${b}`, vector: vector(9) }]);
    expect(await store.deleteDocument(a, idsB.documentId)).toBe(false);
    expect(await store.deleteMessage(a, idsB.messageId)).toBe(false);
    await store.updateGap(a, idsB.gapId, { answer: 'changed' });
    await store.updateTrial(a, idsB.trialId, { status: 'shipped' });
    expect(await store.approveTests(a, [idsB.testId])).toBe(0);
    expect([await store.deleteGap(a, idsB.gapId), await store.deleteTest(a, idsB.testId), await store.deleteTrial(a, idsB.trialId)]).toEqual([false, false, false]);
    expect(
      await store.insertVersion(a, { version: 2, parentVersion: 1, kind: 'learned', summary: 'A learned', guidelines: [], change: null, triggeredByCallId: null, scoreBefore: 1 }),
    ).toBe(true);
    await store.updateWorkspace(a, { name: 'renamed' });
    expect(await everythingOf(b)).toBe(before);
    expect((await store.latestVersion(b))?.version).toBe(1);
  });

  it('replaces the passages of one document only in its own workspace', async () => {
    const before = await everythingOf(b);
    await store.replacePassages(a, idsB.documentId, []);
    expect(await everythingOf(b)).toBe(before);
  });

  it('hands out a daily allowance exactly once, even to simultaneous requests', async () => {
    const key = `test ${a}`;
    const got = await Promise.all(Array.from({ length: 12 }, () => store.reserve(key, '2026-01-01', 3, 10)));
    expect(got.filter(Boolean).length).toBe(3);
    expect(await store.used(key, '2026-01-01')).toBe(9);
    await store.release(key, '2026-01-01', 4);
    expect(await store.reserve(key, '2026-01-01', 5, 10)).toBe(true);
    expect(await store.reserve(key, '2026-01-01', 1, 10)).toBe(false);
    expect(await store.reserve(key, '2026-01-02', 11, 10)).toBe(false);
    expect(await store.used(key, '2026-01-02')).toBe(0);
  });

  it('deleting a document removes its passages, and deleting A leaves B whole', async () => {
    const before = await everythingOf(b);
    expect(await store.deleteDocument(a, idsA.documentId)).toBe(true);
    expect(await store.listPassages(a)).toEqual([]);
    expect(await store.listTests(a)).toEqual([]);
    expect(await store.listGaps(a)).toMatchObject([{ answer: null, documentId: null }]);
    await store.deleteWorkspace(a);
    expect(await store.getWorkspace(a)).toBeNull();
    expect([await store.listMessages(a, 9), await store.listVersions(a, 9), await store.listCallsBySession(a, 'same-browser', 9)]).toEqual([[], [], []]);
    expect([await store.listGaps(a), await store.listTests(a), await store.listTrials(a, 9)]).toEqual([[], [], []]);
    expect(await everythingOf(b)).toBe(before);
  });
});
