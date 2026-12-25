/** Workspaces without accounts: whoever holds the owner key can use one. Unused ones expire with all their data. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DEMO_WORKSPACE_ID,
  WORKSPACE_LIMITS,
  cleanWorkspaceName,
  isUuid,
  type CreateWorkspaceResponse,
  type DocumentDto,
  type MessageDto,
  type WorkspaceDto,
} from '@debrief/shared';
import type { Store, StoredDocument, StoredMessage, StoredWorkspace } from '../db/store';
import type { LearningService } from '../learning/service';
import { AppError } from '../lib/errors';
import { KeyedLock } from '../lib/locks';
import type { Logger } from '../lib/logger';
import { DIRECT_CHARS } from '../agent/knowledge';

const DAY = 24 * 3600_000;
const expiry = () => new Date(Date.now() + WORKSPACE_LIMITS.expiryDays * DAY);
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export interface WorkspaceSettings {
  perIpDay: number;
  max: number;
}

export class WorkspaceService {
  private readonly creating = new KeyedLock();

  constructor(
    private readonly store: Store,
    private readonly learning: LearningService,
    private readonly settings: WorkspaceSettings,
    private readonly log: Logger,
  ) {}

  /** One at a time, so simultaneous requests can't pass the limits together. */
  create(rawName: unknown, ipHash: string): Promise<CreateWorkspaceResponse> {
    return this.creating.run('create', () => this.createNow(rawName, ipHash));
  }

  private async createNow(rawName: unknown, ipHash: string): Promise<CreateWorkspaceResponse> {
    const name = cleanWorkspaceName(rawName);
    if (name.length < 2) throw new AppError('INVALID_REQUEST', 'a name with at least 2 letters or digits is required', 400);
    const [mine, all] = await Promise.all([this.store.countWorkspaces({ since: new Date(Date.now() - DAY), ipHash }), this.store.countWorkspaces()]);
    if (mine >= this.settings.perIpDay) throw new AppError('WORKSPACE_LIMIT', 'daily limit for this visitor', 429, 24 * 3600);
    if (all >= this.settings.max) throw new AppError('WORKSPACE_LIMIT', 'all places are taken', 503);

    const ownerKey = randomBytes(24).toString('base64url');
    const ws: StoredWorkspace = { workspaceId: randomUUID(), name, keyHash: hashKey(ownerKey), ipHash, createdAt: new Date(), expiresAt: expiry(), vectors: 'none' };
    await this.store.createWorkspace(ws);
    this.log.info('workspace created', { workspaceId: ws.workspaceId });
    return { ownerKey, workspace: await this.describe(ws) };
  }

  /** The workspace named by a `<workspaceId>.<ownerKey>` credential. Every failure looks the same to the caller. */
  async open(credential: string | undefined): Promise<StoredWorkspace> {
    const notFound = new AppError('WORKSPACE_NOT_FOUND', undefined, 404);
    const [id, key, extra] = (credential ?? '').split('.');
    if (!isUuid(id) || !key || extra !== undefined) throw notFound;
    const ws = await this.store.getWorkspace(id.toLowerCase());
    if (!ws || ws.expiresAt.getTime() <= Date.now()) throw notFound;
    if (!timingSafeEqual(Buffer.from(ws.keyHash), Buffer.from(hashKey(key)))) throw notFound;
    // Using a workspace keeps it. Written at most once an hour.
    if (ws.expiresAt.getTime() < expiry().getTime() - 3600_000) {
      ws.expiresAt = expiry();
      await this.store.updateWorkspace(ws.workspaceId, { expiresAt: ws.expiresAt });
    }
    return ws;
  }

  async describe(ws: StoredWorkspace): Promise<WorkspaceDto> {
    const [documents, messages, gaps] = await Promise.all([
      this.store.listDocuments(ws.workspaceId),
      this.store.listMessages(ws.workspaceId, 50),
      this.store.listGaps(ws.workspaceId),
    ]);
    const textChars = documents.filter((d) => d.status === 'ready').reduce((n, d) => n + d.chars, 0);
    return {
      workspaceId: ws.workspaceId,
      name: ws.name,
      createdAt: ws.createdAt.toISOString(),
      expiresAt: ws.expiresAt.toISOString(),
      documents: documents.map(toDocumentDto),
      reading: textChars === 0 ? 'empty' : textChars <= DIRECT_CHARS ? 'whole' : ws.vectors === 'ready' ? 'search' : 'keyword',
      textChars,
      messages: messages.map(toMessageDto),
      openGaps: gaps.filter((g) => g.answer === null).length,
    };
  }

  async remove(workspaceId: string): Promise<void> {
    if (workspaceId === DEMO_WORKSPACE_ID) throw new Error('the demo workspace is read-only');
    await this.store.deleteWorkspace(workspaceId);
    this.learning.forget(workspaceId);
    this.log.info('workspace deleted', { workspaceId });
  }

  async sweepExpired(): Promise<number> {
    const ids = await this.store.expiredWorkspaceIds(new Date());
    for (const id of ids) await this.remove(id);
    return ids.length;
  }
}

export function toDocumentDto(d: StoredDocument): DocumentDto {
  return {
    documentId: d.documentId,
    name: d.name,
    kind: d.kind,
    url: d.url,
    status: d.status,
    stage: d.stage,
    error: d.error ? { code: d.error.code, ...(d.error.detail ? { detail: d.error.detail } : {}) } : null,
    chars: d.chars,
    passages: d.passages,
    createdAt: d.createdAt.toISOString(),
  };
}

export function toMessageDto(m: StoredMessage): MessageDto {
  return { messageId: m.messageId, callId: m.callId, question: m.question, contact: m.contact, createdAt: m.createdAt.toISOString() };
}
