import mongoose from 'mongoose';
import { DEMO_WORKSPACE_ID } from '@debrief/shared';
import { CallModel } from './models';
import {
  REOPENED,
  STALE_DOCUMENT,
  blankCall,
  type CallPatch,
  type DocumentPatch,
  type GapPatch,
  type NewCall,
  type PassageHit,
  type Store,
  type StoredCall,
  type StoredDocument,
  type StoredGap,
  type StoredMessage,
  comparePassages,
  type StoredPassage,
  type StoredTest,
  type StoredTrial,
  type StoredVersion,
  type StoredWorkspace,
  type TrialPatch,
  type VersionStats,
  type WorkspacePatch,
} from './store';
import { ProviderError } from '../lib/errors';
import type { Logger } from '../lib/logger';

const { Binary } = mongoose.mongo;
type Owned<T> = T & { workspaceId: string };

export const VECTOR_INDEX = 'passage_vectors';
export const VECTOR_DIMENSIONS = 768;
const HIDE = { _id: 0, workspaceId: 0, vector: 0 } as const;

const lean = <T>(doc: unknown): T => {
  const { _id, ...rest } = doc as Record<string, unknown>;
  void _id;
  return rest as T;
};

export class MongoStore implements Store {
  private indexReady: Promise<void> | null = null;

  constructor(private readonly log: Logger) {}

  /** Connects in the background with retries; the HTTP server is already listening. */
  async connect(uri: string, dbName: string | undefined): Promise<void> {
    mongoose.set('strictQuery', true);
    mongoose.connection.on('disconnected', () => this.log.warn('mongo disconnected'));
    mongoose.connection.on('reconnected', () => this.log.info('mongo reconnected'));
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 10_000, maxPoolSize: 10 });
        await this.prepare();
        this.log.info('mongo connected', { db: mongoose.connection.db?.databaseName, attempt });
        return;
      } catch (err) {
        const delay = Math.min(30_000, 2000 * 2 ** Math.min(attempt, 4));
        this.log.error('mongo connect failed, retrying', { attempt, delayMs: delay, err });
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  private col<T extends object>(name: string) {
    const db = mongoose.connection.db;
    if (!db) throw new ProviderError('mongo', null, 'not connected');
    return db.collection<T>(name);
  }
  private get workspaces() {
    return this.col<StoredWorkspace>('workspaces');
  }
  private get documents() {
    return this.col<Owned<StoredDocument>>('documents');
  }
  private get passages() {
    return this.col<Owned<StoredPassage> & { vector?: InstanceType<typeof Binary> }>('passages');
  }
  private get messages() {
    return this.col<Owned<StoredMessage>>('messages');
  }
  private get versions() {
    return this.col<Owned<StoredVersion>>('workspaceversions');
  }

  private get gaps() {
    return this.col<Owned<StoredGap>>('gaps');
  }
  private get tests() {
    return this.col<Owned<StoredTest>>('tests');
  }
  private get trials() {
    return this.col<Owned<StoredTrial>>('trials');
  }
  private get usage() {
    return this.col<{ key: string; day: string; used: number; createdAt: Date }>('usage');
  }

  /** Indexes, plus the one-time move of data that predates workspaces into the demo workspace. Safe to repeat. */
  private async prepare(): Promise<void> {
    await Promise.all([
      this.workspaces.createIndex({ workspaceId: 1 }, { unique: true }),
      this.workspaces.createIndex({ expiresAt: 1 }),
      this.documents.createIndex({ workspaceId: 1, documentId: 1 }, { unique: true }),
      this.passages.createIndex({ workspaceId: 1, passageId: 1 }, { unique: true }),
      this.passages.createIndex({ workspaceId: 1, documentId: 1, ord: 1 }),
      this.messages.createIndex({ workspaceId: 1, createdAt: -1 }),
      this.versions.createIndex({ workspaceId: 1, version: 1 }, { unique: true }),
      this.gaps.createIndex({ workspaceId: 1, gapId: 1 }, { unique: true }),
      this.tests.createIndex({ workspaceId: 1, testId: 1 }, { unique: true }),
      this.trials.createIndex({ workspaceId: 1, trialId: 1 }, { unique: true }),
      // A replay quotes what a caller said, so it goes when the call does.
      this.trials.createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 }),
      this.usage.createIndex({ key: 1, day: 1 }, { unique: true }),
      this.usage.createIndex({ createdAt: 1 }, { expireAfterSeconds: 3 * 24 * 3600 }),
    ]);
    await CallModel.updateMany({ workspaceId: { $exists: false } }, { $set: { workspaceId: DEMO_WORKSPACE_ID } });
    // The old collection is copied, not changed, so the previous release still works after a rollback.
    if (!(await this.versions.findOne({ workspaceId: DEMO_WORKSPACE_ID }))) {
      const old = await this.col<StoredVersion>('promptversions').find().toArray();
      if (old.length) {
        await this.versions.insertMany(old.map((v) => ({ ...lean<StoredVersion>(v), workspaceId: DEMO_WORKSPACE_ID })));
        this.log.info('moved prompt versions into the demo workspace', { count: old.length });
      }
    }
  }

  get ready(): boolean {
    return mongoose.connection.readyState === 1;
  }

  async disconnect(): Promise<void> {
    await mongoose.disconnect().catch(() => undefined);
  }

  // ── workspaces ──

  async createWorkspace(ws: StoredWorkspace): Promise<void> {
    await this.workspaces.insertOne({ ...ws });
  }
  getWorkspace(workspaceId: string): Promise<StoredWorkspace | null> {
    return this.workspaces.findOne<StoredWorkspace>({ workspaceId }, { projection: { _id: 0 } });
  }
  async updateWorkspace(workspaceId: string, patch: WorkspacePatch): Promise<void> {
    await this.workspaces.updateOne({ workspaceId }, { $set: patch });
  }
  async deleteWorkspace(workspaceId: string): Promise<void> {
    // The workspace record goes last, so an interrupted clean-up is found and finished by the next one.
    await Promise.all([this.documents, this.passages, this.messages, this.versions, this.gaps, this.tests, this.trials].map((c) => c.deleteMany({ workspaceId })));
    await CallModel.deleteMany({ workspaceId });
    await this.workspaces.deleteOne({ workspaceId });
  }
  countWorkspaces(f?: { since: Date; ipHash: string }): Promise<number> {
    return this.workspaces.countDocuments(f ? { ipHash: f.ipHash, createdAt: { $gte: f.since } } : {});
  }
  async expiredWorkspaceIds(now: Date): Promise<string[]> {
    return (await this.workspaces.find({ expiresAt: { $lte: now } }).toArray()).map((w) => w.workspaceId);
  }

  // ── documents ──

  async createDocument(workspaceId: string, doc: StoredDocument): Promise<void> {
    await this.documents.insertOne({ ...doc, workspaceId });
  }
  getDocument(workspaceId: string, documentId: string): Promise<StoredDocument | null> {
    return this.documents.findOne<StoredDocument>({ workspaceId, documentId }, { projection: HIDE });
  }
  listDocuments(workspaceId: string): Promise<StoredDocument[]> {
    return this.documents.find({ workspaceId }).sort({ createdAt: 1 }).project<StoredDocument>(HIDE).toArray();
  }
  async updateDocument(workspaceId: string, documentId: string, patch: DocumentPatch): Promise<void> {
    await this.documents.updateOne({ workspaceId, documentId }, { $set: patch });
  }
  async deleteDocument(workspaceId: string, documentId: string): Promise<boolean> {
    await Promise.all([this.passages.deleteMany({ workspaceId, documentId }), this.tests.deleteMany({ workspaceId, documentId })]);
    await this.gaps.updateMany({ workspaceId, documentId }, { $set: REOPENED });
    return (await this.documents.deleteOne({ workspaceId, documentId })).deletedCount === 1;
  }
  async failStaleDocuments(olderThan: Date): Promise<number> {
    return (await this.documents.updateMany({ status: 'processing', createdAt: { $lt: olderThan } }, { $set: STALE_DOCUMENT })).modifiedCount;
  }

  // ── passages ──

  async insertPassages(workspaceId: string, passages: StoredPassage[]): Promise<void> {
    if (passages.length) await this.passages.insertMany(passages.map((p) => ({ ...p, workspaceId })));
  }
  async replacePassages(workspaceId: string, documentId: string, passages: StoredPassage[]): Promise<void> {
    const old = await this.passages.find({ workspaceId, documentId }).project<StoredPassage>(HIDE).toArray();
    const { gone, fresh, kept } = comparePassages(old, passages);
    if (gone.length) {
      await this.tests.deleteMany({ workspaceId, passageId: { $in: gone } });
      await this.passages.deleteMany({ workspaceId, documentId, passageId: { $in: gone } });
    }
    if (kept.length) await this.passages.bulkWrite(kept.map(({ passageId, ord }) => ({ updateOne: { filter: { workspaceId, passageId }, update: { $set: { ord } } } })));
    await this.insertPassages(workspaceId, fresh);
  }
  listPassages(workspaceId: string, passageIds?: string[]): Promise<StoredPassage[]> {
    return this.passages
      .find({ workspaceId, ...(passageIds ? { passageId: { $in: passageIds } } : {}) })
      .sort({ documentId: 1, ord: 1 })
      .project<StoredPassage>(HIDE)
      .toArray();
  }
  passagesWithoutVector(workspaceId: string): Promise<StoredPassage[]> {
    return this.passages
      .find({ workspaceId, vector: { $exists: false } })
      .project<StoredPassage>(HIDE)
      .toArray();
  }
  async setVectors(workspaceId: string, vectors: Array<{ passageId: string; text: string; vector: number[] }>): Promise<void> {
    if (!vectors.length) return;
    await this.passages.bulkWrite(
      vectors.map(({ passageId, text, vector }) => ({
        updateOne: { filter: { workspaceId, passageId, text }, update: { $set: { vector: Binary.fromFloat32Array(new Float32Array(vector)) } } },
      })),
    );
  }
  searchPassages(workspaceId: string, vector: number[], limit: number): Promise<PassageHit[]> {
    return this.passages
      .aggregate<PassageHit>([
        {
          $vectorSearch: {
            index: VECTOR_INDEX,
            path: 'vector',
            queryVector: Binary.fromFloat32Array(new Float32Array(vector)),
            filter: { workspaceId },
            numCandidates: limit * 15,
            limit,
          },
        },
        { $project: { _id: 0, passageId: 1, score: { $meta: 'vectorSearchScore' } } },
      ])
      .toArray();
  }

  ensureVectorIndex(): Promise<void> {
    this.indexReady ??= this.createVectorIndex().catch((err: unknown) => {
      this.indexReady = null;
      throw err;
    });
    return this.indexReady;
  }
  private async createVectorIndex(): Promise<void> {
    const find = async () => (await this.passages.listSearchIndexes(VECTOR_INDEX).toArray())[0] as { queryable?: boolean } | undefined;
    if (!(await find())) {
      await this.passages.createSearchIndex({
        name: VECTOR_INDEX,
        type: 'vectorSearch',
        definition: {
          fields: [
            { type: 'vector', path: 'vector', numDimensions: VECTOR_DIMENSIONS, similarity: 'cosine' },
            { type: 'filter', path: 'workspaceId' },
          ],
        },
      });
      this.log.info('creating the vector index');
    }
    for (let i = 0; i < 90; i++) {
      if ((await find())?.queryable) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new ProviderError('mongo', null, 'vector index not ready after 3 minutes');
  }

  // ── messages ──

  async createMessage(workspaceId: string, m: StoredMessage): Promise<void> {
    await this.messages.insertOne({ ...m, workspaceId });
  }
  listMessages(workspaceId: string, limit: number): Promise<StoredMessage[]> {
    return this.messages.find({ workspaceId }).sort({ createdAt: -1 }).limit(limit).project<StoredMessage>(HIDE).toArray();
  }
  async deleteMessage(workspaceId: string, messageId: string): Promise<boolean> {
    return (await this.messages.deleteOne({ workspaceId, messageId })).deletedCount === 1;
  }

  // ── gaps, tests and trials ──

  async createGap(workspaceId: string, gap: StoredGap): Promise<void> {
    await this.gaps.insertOne({ ...gap, workspaceId });
  }
  listGaps(workspaceId: string): Promise<StoredGap[]> {
    return this.gaps.find({ workspaceId }).sort({ lastAskedAt: -1 }).project<StoredGap>(HIDE).toArray();
  }
  async updateGap(workspaceId: string, gapId: string, patch: GapPatch): Promise<void> {
    await this.gaps.updateOne({ workspaceId, gapId }, { $set: patch });
  }
  async deleteGap(workspaceId: string, gapId: string): Promise<boolean> {
    return (await this.gaps.deleteOne({ workspaceId, gapId })).deletedCount === 1;
  }

  async insertTests(workspaceId: string, tests: StoredTest[]): Promise<void> {
    if (tests.length) await this.tests.insertMany(tests.map((t) => ({ ...t, workspaceId })));
  }
  listTests(workspaceId: string): Promise<StoredTest[]> {
    return this.tests.find({ workspaceId }).sort({ createdAt: 1, _id: 1 }).project<StoredTest>(HIDE).toArray();
  }
  async approveTests(workspaceId: string, testIds: string[]): Promise<number> {
    return (await this.tests.updateMany({ workspaceId, testId: { $in: testIds } }, { $set: { approved: true } })).matchedCount;
  }
  async deleteTest(workspaceId: string, testId: string): Promise<boolean> {
    return (await this.tests.deleteOne({ workspaceId, testId })).deletedCount === 1;
  }

  async createTrial(workspaceId: string, trial: StoredTrial): Promise<void> {
    await this.trials.insertOne({ ...trial, workspaceId });
  }
  getTrial(workspaceId: string, trialId: string): Promise<StoredTrial | null> {
    return this.trials.findOne<StoredTrial>({ workspaceId, trialId }, { projection: HIDE });
  }
  listTrials(workspaceId: string, limit: number): Promise<StoredTrial[]> {
    return this.trials.find({ workspaceId }).sort({ createdAt: -1 }).limit(limit).project<StoredTrial>(HIDE).toArray();
  }
  async updateTrial(workspaceId: string, trialId: string, patch: TrialPatch): Promise<void> {
    await this.trials.updateOne({ workspaceId, trialId }, { $set: patch });
  }
  async deleteTrial(workspaceId: string, trialId: string): Promise<boolean> {
    return (await this.trials.deleteOne({ workspaceId, trialId })).deletedCount === 1;
  }
  runningTrials(): Promise<Array<{ workspaceId: string; trialId: string }>> {
    return this.trials.find({ status: 'running' }).project<{ workspaceId: string; trialId: string }>({ _id: 0, workspaceId: 1, trialId: 1 }).toArray();
  }

  // ── daily allowances ──

  async reserve(key: string, day: string, amount: number, max: number): Promise<boolean> {
    if (amount > max) return false;
    const take = async (upsert: boolean) => {
      const res = await this.usage.updateOne({ key, day, used: { $lte: max - amount } }, { $inc: { used: amount }, $setOnInsert: { createdAt: new Date() } }, { upsert });
      return res.matchedCount + res.upsertedCount > 0;
    };
    try {
      return await take(true);
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // The record exists: either the limit is reached, or another request created it a moment ago.
      return take(false);
    }
  }
  async release(key: string, day: string, amount: number): Promise<void> {
    await this.usage.updateOne({ key, day }, { $inc: { used: -amount } });
  }
  async used(key: string, day: string): Promise<number> {
    return (await this.usage.findOne({ key, day }))?.used ?? 0;
  }

  // ── calls ──

  async createCall(workspaceId: string, c: NewCall): Promise<StoredCall> {
    const call = blankCall(workspaceId, c);
    await CallModel.create(call);
    return call;
  }
  async getCall(workspaceId: string, callId: string): Promise<StoredCall | null> {
    const doc = await CallModel.findOne({ workspaceId, callId }).lean();
    return doc ? lean<StoredCall>(doc) : null;
  }
  async updateCall(workspaceId: string, callId: string, patch: CallPatch): Promise<void> {
    await CallModel.updateOne({ workspaceId, callId }, { $set: patch });
  }
  async listCallsBySession(workspaceId: string, sessionId: string, limit: number): Promise<StoredCall[]> {
    const docs = await CallModel.find({ workspaceId, sessionId }).sort({ createdAt: -1 }).limit(limit).lean();
    return docs.map((d) => lean<StoredCall>(d));
  }
  countCalls({ since, ipHash }: { since: Date; ipHash?: string }): Promise<number> {
    return CallModel.countDocuments({ createdAt: { $gte: since }, ...(ipHash ? { ipHash } : {}) });
  }
  async failStaleCalls(olderThan: Date): Promise<number> {
    const res = await CallModel.updateMany(
      { status: { $in: ['created', 'live', 'analyzing'] }, createdAt: { $lt: olderThan } },
      { $set: { status: 'failed', error: { code: 'SERVER_ERROR', detail: 'server restarted during the call' } } },
    );
    return res.modifiedCount;
  }

  // ── prompt versions ──

  latestVersion(workspaceId: string): Promise<StoredVersion | null> {
    return this.versions.findOne<StoredVersion>({ workspaceId }, { sort: { version: -1 }, projection: HIDE });
  }
  getVersion(workspaceId: string, version: number): Promise<StoredVersion | null> {
    return this.versions.findOne<StoredVersion>({ workspaceId, version }, { projection: HIDE });
  }
  listVersions(workspaceId: string, limit: number): Promise<StoredVersion[]> {
    return this.versions.find({ workspaceId }).sort({ version: -1 }).limit(limit).project<StoredVersion>(HIDE).toArray();
  }
  async insertVersion(workspaceId: string, v: Omit<StoredVersion, 'createdAt'>): Promise<boolean> {
    try {
      await this.versions.insertOne({ ...v, workspaceId, createdAt: new Date() });
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false;
      throw err;
    }
  }
  async versionStats(workspaceId: string, versions: number[]): Promise<Map<number, VersionStats>> {
    const rows = await CallModel.aggregate<{ _id: number; mean: number; n: number }>([
      { $match: { workspaceId, promptVersion: { $in: versions }, status: 'complete', 'scorecard.score': { $type: 'number' } } },
      { $group: { _id: '$promptVersion', mean: { $avg: '$scorecard.score' }, n: { $sum: 1 } } },
    ]);
    const out = new Map<number, VersionStats>(versions.map((v) => [v, { meanScore: null, callCount: 0 }]));
    for (const r of rows) out.set(r._id, { meanScore: Math.round(r.mean), callCount: r.n });
    return out;
  }
  async lastChangeAt(workspaceId: string): Promise<Date | null> {
    const doc = await this.versions.findOne({ workspaceId, kind: { $ne: 'seed' } }, { sort: { version: -1 }, projection: { createdAt: 1 } });
    return doc?.createdAt ?? null;
  }

  async ping(): Promise<void> {
    if (!this.ready || !mongoose.connection.db) throw new ProviderError('mongo', null, 'not connected');
    await mongoose.connection.db.admin().ping();
  }
}
