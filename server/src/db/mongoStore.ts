import mongoose from 'mongoose';
import { CallModel, PromptVersionModel } from './models';
import { blankCall, type Store, type StoredCall, type StoredVersion, type VersionStats } from './store';
import { ProviderError } from '../lib/errors';
import type { Logger } from '../lib/logger';

const lean = <T>(doc: unknown): T => {
  const { _id, ...rest } = doc as Record<string, unknown>;
  void _id;
  return rest as T;
};

export class MongoStore implements Store {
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
        this.log.info('mongo connected', { db: mongoose.connection.db?.databaseName, attempt });
        return;
      } catch (err) {
        const delay = Math.min(30_000, 2000 * 2 ** Math.min(attempt, 4));
        this.log.error('mongo connect failed, retrying', { attempt, delayMs: delay, err });
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  get ready(): boolean {
    return mongoose.connection.readyState === 1;
  }

  async disconnect(): Promise<void> {
    await mongoose.disconnect().catch(() => undefined);
  }

  async createCall(c: Parameters<Store['createCall']>[0]): Promise<StoredCall> {
    const call = blankCall(c);
    await CallModel.create(call);
    return call;
  }

  async getCall(callId: string): Promise<StoredCall | null> {
    const doc = await CallModel.findOne({ callId }).lean();
    return doc ? lean<StoredCall>(doc) : null;
  }

  async updateCall(callId: string, patch: Partial<StoredCall>): Promise<void> {
    await CallModel.updateOne({ callId }, { $set: patch });
  }

  async listCallsBySession(sessionId: string, limit: number): Promise<StoredCall[]> {
    const docs = await CallModel.find({ sessionId }).sort({ createdAt: -1 }).limit(limit).lean();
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

  async latestVersion(): Promise<StoredVersion | null> {
    const doc = await PromptVersionModel.findOne().sort({ version: -1 }).lean();
    return doc ? lean<StoredVersion>(doc) : null;
  }

  async getVersion(version: number): Promise<StoredVersion | null> {
    const doc = await PromptVersionModel.findOne({ version }).lean();
    return doc ? lean<StoredVersion>(doc) : null;
  }

  async listVersions(limit: number): Promise<StoredVersion[]> {
    const docs = await PromptVersionModel.find().sort({ version: -1 }).limit(limit).lean();
    return docs.map((d) => lean<StoredVersion>(d));
  }

  async insertVersion(v: Omit<StoredVersion, 'createdAt'>): Promise<boolean> {
    try {
      await PromptVersionModel.create(v);
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false;
      throw err;
    }
  }

  async versionStats(versions: number[]): Promise<Map<number, VersionStats>> {
    const rows = await CallModel.aggregate<{ _id: number; mean: number; n: number }>([
      { $match: { promptVersion: { $in: versions }, status: 'complete', 'scorecard.score': { $type: 'number' } } },
      { $group: { _id: '$promptVersion', mean: { $avg: '$scorecard.score' }, n: { $sum: 1 } } },
    ]);
    const out = new Map<number, VersionStats>(versions.map((v) => [v, { meanScore: null, callCount: 0 }]));
    for (const r of rows) out.set(r._id, { meanScore: Math.round(r.mean), callCount: r.n });
    return out;
  }

  async lastChangeAt(): Promise<Date | null> {
    const doc = await PromptVersionModel.findOne({ kind: { $ne: 'seed' } })
      .sort({ version: -1 })
      .select({ createdAt: 1 })
      .lean();
    return doc ? (doc.createdAt as Date) : null;
  }

  async ping(): Promise<void> {
    if (!this.ready || !mongoose.connection.db) throw new ProviderError('mongo', null, 'not connected');
    await mongoose.connection.db.admin().ping();
  }
}
