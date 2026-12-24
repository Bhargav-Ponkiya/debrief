/**
 * Persistence behind a small interface: MongoStore in production, MemoryStore in tests.
 */
import type { ApiErrorBody, CallStatus, EndReason, Guideline, GuidelineChange, LearningOutcome, Scorecard, TranscriptTurn, TurnMetrics } from '@debrief/shared';

export interface StoredCall {
  callId: string;
  sessionId: string;
  ipHash: string;
  roomName: string;
  status: CallStatus;
  promptVersion: number;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  durationSec: number | null;
  endReason: EndReason | null;
  greetingAtMs: number | null;
  turns: TranscriptTurn[];
  metrics: TurnMetrics[];
  scorecard: Scorecard | null;
  learning: LearningOutcome | null;
  error: ApiErrorBody | null;
}

export interface StoredVersion {
  version: number;
  parentVersion: number | null;
  kind: 'seed' | 'learned' | 'rollback';
  summary: string;
  guidelines: Guideline[];
  change: GuidelineChange | null;
  triggeredByCallId: string | null;
  scoreBefore: number | null;
  createdAt: Date;
}

export interface VersionStats {
  meanScore: number | null;
  callCount: number;
}

export interface Store {
  createCall(call: Pick<StoredCall, 'callId' | 'sessionId' | 'ipHash' | 'roomName' | 'promptVersion'>): Promise<StoredCall>;
  getCall(callId: string): Promise<StoredCall | null>;
  updateCall(callId: string, patch: Partial<Omit<StoredCall, 'callId'>>): Promise<void>;
  listCallsBySession(sessionId: string, limit: number): Promise<StoredCall[]>;
  countCalls(filter: { since: Date; ipHash?: string }): Promise<number>;
  /** Calls left `live`/`analyzing` by a crash or restart. */
  failStaleCalls(olderThan: Date): Promise<number>;

  latestVersion(): Promise<StoredVersion | null>;
  getVersion(version: number): Promise<StoredVersion | null>;
  listVersions(limit: number): Promise<StoredVersion[]>;
  /** Fails (returns false) if the version number already exists. */
  insertVersion(v: Omit<StoredVersion, 'createdAt'>): Promise<boolean>;
  versionStats(versions: number[]): Promise<Map<number, VersionStats>>;
  lastChangeAt(): Promise<Date | null>;
  ping(): Promise<void>;
}

export const blankCall = (c: Pick<StoredCall, 'callId' | 'sessionId' | 'ipHash' | 'roomName' | 'promptVersion'>): StoredCall => ({
  ...c,
  status: 'created',
  createdAt: new Date(),
  startedAt: null,
  endedAt: null,
  durationSec: null,
  endReason: null,
  greetingAtMs: null,
  turns: [],
  metrics: [],
  scorecard: null,
  learning: null,
  error: null,
});

/** In-memory store for tests and local experiments without MongoDB. */
export class MemoryStore implements Store {
  calls = new Map<string, StoredCall>();
  versions: StoredVersion[] = [];

  async createCall(c: Parameters<Store['createCall']>[0]) {
    const call = blankCall(c);
    this.calls.set(c.callId, call);
    return structuredClone(call);
  }
  async getCall(id: string) {
    const c = this.calls.get(id);
    return c ? structuredClone(c) : null;
  }
  async updateCall(id: string, patch: Partial<StoredCall>) {
    const c = this.calls.get(id);
    if (c) this.calls.set(id, { ...c, ...structuredClone(patch) });
  }
  async listCallsBySession(sessionId: string, limit: number) {
    return [...this.calls.values()]
      .filter((c) => c.sessionId === sessionId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((c) => structuredClone(c));
  }
  async countCalls({ since, ipHash }: { since: Date; ipHash?: string }) {
    return [...this.calls.values()].filter((c) => c.createdAt >= since && (!ipHash || c.ipHash === ipHash)).length;
  }
  async failStaleCalls(olderThan: Date) {
    let n = 0;
    for (const c of this.calls.values()) {
      if ((c.status === 'live' || c.status === 'analyzing' || c.status === 'created') && c.createdAt < olderThan) {
        c.status = 'failed';
        n++;
      }
    }
    return n;
  }
  async latestVersion() {
    const v = this.versions.reduce<StoredVersion | null>((m, x) => (!m || x.version > m.version ? x : m), null);
    return v ? structuredClone(v) : null;
  }
  async getVersion(version: number) {
    const v = this.versions.find((x) => x.version === version);
    return v ? structuredClone(v) : null;
  }
  async listVersions(limit: number) {
    return [...this.versions]
      .sort((a, b) => b.version - a.version)
      .slice(0, limit)
      .map((v) => structuredClone(v));
  }
  async insertVersion(v: Omit<StoredVersion, 'createdAt'>) {
    if (this.versions.some((x) => x.version === v.version)) return false;
    this.versions.push({ ...structuredClone(v), createdAt: new Date() });
    return true;
  }
  async versionStats(versions: number[]) {
    const out = new Map<number, VersionStats>();
    for (const ver of versions) {
      const scores = [...this.calls.values()].filter((c) => c.promptVersion === ver && c.status === 'complete' && c.scorecard).map((c) => c.scorecard!.score);
      out.set(ver, { callCount: scores.length, meanScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null });
    }
    return out;
  }
  async lastChangeAt() {
    const changes = this.versions.filter((v) => v.kind !== 'seed');
    return changes.length ? new Date(Math.max(...changes.map((v) => v.createdAt.getTime()))) : null;
  }
  async ping() {}
}
