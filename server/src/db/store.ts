/**
 * Persistence behind a small interface: MongoStore in production, MemoryStore in tests.
 *
 * Isolation lives here. Everything a workspace owns is reached through `TenantStore`, where the first argument
 * is always the workspace id and every query filters on it. The few operations that span workspaces (limits,
 * clean-up, health) are kept apart in `PlatformStore` and return counts or ids, never content.
 */
import type {
  ApiErrorBody,
  CallStatus,
  DocumentKind,
  DocumentStage,
  DocumentStatus,
  EndReason,
  Guideline,
  GuidelineChange,
  LearningOutcome,
  Scorecard,
  TranscriptTurn,
  TurnMetrics,
} from '@debrief/shared';

export interface StoredWorkspace {
  workspaceId: string;
  name: string;
  /** SHA-256 of the owner key. The key itself is never stored. */
  keyHash: string;
  /** Salted hash of the creator's IP, used only to limit how many workspaces one visitor makes. */
  ipHash: string;
  createdAt: Date;
  expiresAt: Date;
  /** Whether vector search covers every passage. Only matters once the text is too long for the prompt. */
  vectors: 'none' | 'ready' | 'unavailable';
}

export interface StoredDocument {
  documentId: string;
  name: string;
  kind: DocumentKind;
  url: string | null;
  status: DocumentStatus;
  stage: DocumentStage | null;
  error: ApiErrorBody | null;
  chars: number;
  passages: number;
  createdAt: Date;
}

export interface StoredPassage {
  passageId: string;
  documentId: string;
  documentName: string;
  /** Position in the document. */
  ord: number;
  /** Heading or page. */
  label: string | null;
  text: string;
}

export interface StoredMessage {
  messageId: string;
  callId: string | null;
  question: string;
  contact: string | null;
  createdAt: Date;
}

export interface StoredCall {
  workspaceId: string;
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

export type NewCall = Pick<StoredCall, 'callId' | 'sessionId' | 'ipHash' | 'roomName' | 'promptVersion'>;
export type CallPatch = Partial<Omit<StoredCall, 'callId' | 'workspaceId'>>;
export type WorkspacePatch = Partial<Pick<StoredWorkspace, 'expiresAt' | 'vectors' | 'name'>>;
export type DocumentPatch = Partial<Omit<StoredDocument, 'documentId'>>;
export interface PassageHit {
  passageId: string;
  score: number;
}

export interface TenantStore {
  getWorkspace(workspaceId: string): Promise<StoredWorkspace | null>;
  updateWorkspace(workspaceId: string, patch: WorkspacePatch): Promise<void>;
  /** Deletes the workspace and everything in it. */
  deleteWorkspace(workspaceId: string): Promise<void>;

  createDocument(workspaceId: string, doc: StoredDocument): Promise<void>;
  getDocument(workspaceId: string, documentId: string): Promise<StoredDocument | null>;
  listDocuments(workspaceId: string): Promise<StoredDocument[]>;
  updateDocument(workspaceId: string, documentId: string, patch: DocumentPatch): Promise<void>;
  /** Deletes a document and its passages. False if this workspace has no such document. */
  deleteDocument(workspaceId: string, documentId: string): Promise<boolean>;

  insertPassages(workspaceId: string, passages: StoredPassage[]): Promise<void>;
  /** All passages, or only the given ids, in reading order. */
  listPassages(workspaceId: string, passageIds?: string[]): Promise<StoredPassage[]>;
  passagesWithoutVector(workspaceId: string): Promise<StoredPassage[]>;
  setVectors(workspaceId: string, vectors: Array<{ passageId: string; vector: number[] }>): Promise<void>;
  searchPassages(workspaceId: string, vector: number[], limit: number): Promise<PassageHit[]>;

  createMessage(workspaceId: string, message: StoredMessage): Promise<void>;
  listMessages(workspaceId: string, limit: number): Promise<StoredMessage[]>;
  deleteMessage(workspaceId: string, messageId: string): Promise<boolean>;

  createCall(workspaceId: string, call: NewCall): Promise<StoredCall>;
  getCall(workspaceId: string, callId: string): Promise<StoredCall | null>;
  updateCall(workspaceId: string, callId: string, patch: CallPatch): Promise<void>;
  listCallsBySession(workspaceId: string, sessionId: string, limit: number): Promise<StoredCall[]>;

  latestVersion(workspaceId: string): Promise<StoredVersion | null>;
  getVersion(workspaceId: string, version: number): Promise<StoredVersion | null>;
  listVersions(workspaceId: string, limit: number): Promise<StoredVersion[]>;
  /** Fails (returns false) if the version number already exists. */
  insertVersion(workspaceId: string, v: Omit<StoredVersion, 'createdAt'>): Promise<boolean>;
  versionStats(workspaceId: string, versions: number[]): Promise<Map<number, VersionStats>>;
  lastChangeAt(workspaceId: string): Promise<Date | null>;
}

export interface PlatformStore {
  createWorkspace(ws: StoredWorkspace): Promise<void>;
  countWorkspaces(filter?: { since: Date; ipHash: string }): Promise<number>;
  expiredWorkspaceIds(now: Date): Promise<string[]>;
  countCalls(filter: { since: Date; ipHash?: string }): Promise<number>;
  /** Calls left `live`/`analyzing` by a crash or restart. */
  failStaleCalls(olderThan: Date): Promise<number>;
  /** Documents left `processing` by a crash or restart. */
  failStaleDocuments(olderThan: Date): Promise<number>;
  /** Makes sure vector search can run. Resolves once the index answers queries. */
  ensureVectorIndex(): Promise<void>;
  ping(): Promise<void>;
}

export type Store = TenantStore & PlatformStore;

export const blankCall = (workspaceId: string, c: NewCall): StoredCall => ({
  ...c,
  workspaceId,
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

const byReadingOrder = (a: StoredPassage, b: StoredPassage) => a.documentId.localeCompare(b.documentId) || a.ord - b.ord;

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

type Owned<T> = T & { workspaceId: string };

/** In-memory store for tests and local experiments without MongoDB. */
export class MemoryStore implements Store {
  workspaces = new Map<string, StoredWorkspace>();
  documents: Array<Owned<StoredDocument>> = [];
  passages: Array<Owned<StoredPassage> & { vector?: number[] }> = [];
  messages: Array<Owned<StoredMessage>> = [];
  calls: StoredCall[] = [];
  versions: Array<Owned<StoredVersion>> = [];

  async createWorkspace(ws: StoredWorkspace) {
    this.workspaces.set(ws.workspaceId, structuredClone(ws));
  }
  async getWorkspace(ws: string) {
    const w = this.workspaces.get(ws);
    return w ? structuredClone(w) : null;
  }
  async updateWorkspace(ws: string, patch: WorkspacePatch) {
    const w = this.workspaces.get(ws);
    if (w) Object.assign(w, structuredClone(patch));
  }
  async deleteWorkspace(ws: string) {
    const keep = (x: { workspaceId: string }) => x.workspaceId !== ws;
    this.workspaces.delete(ws);
    this.documents = this.documents.filter(keep);
    this.passages = this.passages.filter(keep);
    this.messages = this.messages.filter(keep);
    this.calls = this.calls.filter(keep);
    this.versions = this.versions.filter(keep);
  }
  async countWorkspaces(f?: { since: Date; ipHash: string }) {
    return [...this.workspaces.values()].filter((w) => !f || (w.ipHash === f.ipHash && w.createdAt >= f.since)).length;
  }
  async expiredWorkspaceIds(now: Date) {
    return [...this.workspaces.values()].filter((w) => w.expiresAt <= now).map((w) => w.workspaceId);
  }

  async createDocument(workspaceId: string, doc: StoredDocument) {
    this.documents.push({ ...structuredClone(doc), workspaceId });
  }
  async getDocument(ws: string, id: string) {
    const d = this.documents.find((x) => x.workspaceId === ws && x.documentId === id);
    return d ? strip(d) : null;
  }
  async listDocuments(ws: string) {
    return this.documents.filter((d) => d.workspaceId === ws).map(strip);
  }
  async updateDocument(ws: string, id: string, patch: DocumentPatch) {
    const d = this.documents.find((x) => x.workspaceId === ws && x.documentId === id);
    if (d) Object.assign(d, structuredClone(patch));
  }
  async deleteDocument(ws: string, id: string) {
    const mine = (x: { workspaceId: string; documentId: string }) => x.workspaceId === ws && x.documentId === id;
    const found = this.documents.some(mine);
    this.documents = this.documents.filter((d) => !mine(d));
    this.passages = this.passages.filter((p) => !mine(p));
    return found;
  }
  async failStaleDocuments(olderThan: Date) {
    const stale = this.documents.filter((d) => d.status === 'processing' && d.createdAt < olderThan);
    for (const d of stale) Object.assign(d, STALE_DOCUMENT);
    return stale.length;
  }

  async insertPassages(workspaceId: string, passages: StoredPassage[]) {
    this.passages.push(...passages.map((p) => ({ ...p, workspaceId })));
  }
  async listPassages(ws: string, ids?: string[]) {
    return this.passages
      .filter((p) => p.workspaceId === ws && (!ids || ids.includes(p.passageId)))
      .map(({ vector: _v, ...p }) => strip(p))
      .sort(byReadingOrder);
  }
  async passagesWithoutVector(ws: string) {
    return this.passages.filter((p) => p.workspaceId === ws && !p.vector).map(({ vector: _v, ...p }) => strip(p));
  }
  async setVectors(ws: string, vectors: Array<{ passageId: string; vector: number[] }>) {
    for (const v of vectors) {
      const p = this.passages.find((x) => x.workspaceId === ws && x.passageId === v.passageId);
      if (p) p.vector = v.vector;
    }
  }
  async searchPassages(ws: string, vector: number[], limit: number) {
    return this.passages
      .filter((p) => p.workspaceId === ws && p.vector)
      .map((p) => ({ passageId: p.passageId, score: cosine(p.vector!, vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
  async ensureVectorIndex() {}

  async createMessage(workspaceId: string, m: StoredMessage) {
    this.messages.push({ ...m, workspaceId });
  }
  async listMessages(ws: string, limit: number) {
    return this.messages
      .filter((m) => m.workspaceId === ws)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map(strip);
  }
  async deleteMessage(ws: string, id: string) {
    const before = this.messages.length;
    this.messages = this.messages.filter((m) => m.workspaceId !== ws || m.messageId !== id);
    return this.messages.length < before;
  }

  async createCall(ws: string, c: NewCall) {
    const call = blankCall(ws, c);
    this.calls.push(call);
    return structuredClone(call);
  }
  private call(ws: string, id: string) {
    return this.calls.find((c) => c.workspaceId === ws && c.callId === id);
  }
  async getCall(ws: string, id: string) {
    const c = this.call(ws, id);
    return c ? structuredClone(c) : null;
  }
  async updateCall(ws: string, id: string, patch: CallPatch) {
    const c = this.call(ws, id);
    if (c) Object.assign(c, structuredClone(patch));
  }
  async listCallsBySession(ws: string, sessionId: string, limit: number) {
    return this.calls
      .filter((c) => c.workspaceId === ws && c.sessionId === sessionId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((c) => structuredClone(c));
  }
  async countCalls({ since, ipHash }: { since: Date; ipHash?: string }) {
    return this.calls.filter((c) => c.createdAt >= since && (!ipHash || c.ipHash === ipHash)).length;
  }
  async failStaleCalls(olderThan: Date) {
    let n = 0;
    for (const c of this.calls) {
      if ((c.status === 'live' || c.status === 'analyzing' || c.status === 'created') && c.createdAt < olderThan) {
        c.status = 'failed';
        n++;
      }
    }
    return n;
  }

  private versionsOf(ws: string) {
    return this.versions.filter((v) => v.workspaceId === ws).sort((a, b) => b.version - a.version);
  }
  async latestVersion(ws: string) {
    const v = this.versionsOf(ws)[0];
    return v ? strip(v) : null;
  }
  async getVersion(ws: string, version: number) {
    const v = this.versionsOf(ws).find((x) => x.version === version);
    return v ? strip(v) : null;
  }
  async listVersions(ws: string, limit: number) {
    return this.versionsOf(ws).slice(0, limit).map(strip);
  }
  async insertVersion(workspaceId: string, v: Omit<StoredVersion, 'createdAt'>) {
    if (this.versionsOf(workspaceId).some((x) => x.version === v.version)) return false;
    this.versions.push({ ...structuredClone(v), workspaceId, createdAt: new Date() });
    return true;
  }
  async versionStats(ws: string, versions: number[]) {
    const out = new Map<number, VersionStats>();
    for (const ver of versions) {
      const scores = this.calls.filter((c) => c.workspaceId === ws && c.promptVersion === ver && c.status === 'complete' && c.scorecard).map((c) => c.scorecard!.score);
      out.set(ver, { callCount: scores.length, meanScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null });
    }
    return out;
  }
  async lastChangeAt(ws: string) {
    const changes = this.versionsOf(ws).filter((v) => v.kind !== 'seed');
    return changes.length ? new Date(Math.max(...changes.map((v) => v.createdAt.getTime()))) : null;
  }
  async ping() {}
}

function strip<T extends { workspaceId: string }>(x: T): Omit<T, 'workspaceId'> {
  const { workspaceId: _w, ...rest } = structuredClone(x);
  return rest;
}

export const STALE_DOCUMENT = { status: 'failed', stage: null, error: { code: 'PROCESSING_INTERRUPTED' } } as const satisfies DocumentPatch;
