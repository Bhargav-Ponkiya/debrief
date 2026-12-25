/**
 * Takes a document from upload to "ready". The request only records the document; reading happens afterwards,
 * one at a time within a workspace and a few at a time overall, so a burst of uploads can't starve live calls on a
 * small server, and one visitor's slow documents don't hold up everyone else's.
 */
import { randomUUID } from 'node:crypto';
import { WORKSPACE_LIMITS, type DocumentDto, type DocumentKind } from '@debrief/shared';
import type { Store, StoredDocument, StoredPassage } from '../db/store';
import { ASKED } from '../agent/grounding';
import { DIRECT_CHARS } from '../agent/knowledge';
import { AppError, ProviderError, classifyError } from '../lib/errors';
import { KeyedLock, Slots } from '../lib/locks';
import type { Logger } from '../lib/logger';
import { EMBED_BATCH, type EmbeddingPort } from '../providers/embeddings';
import { toDocumentDto } from '../workspaces/service';
import { chunkSections } from './chunk';
import { cleanText, decodeText, detectKind, extractFile, htmlSections, type Section } from './extract';
import { checkUrl, fetchPage, type FetchedPage } from './fetchUrl';

/** Uploads waiting to be read, across all workspaces. Each holds up to 2 MB of memory. */
const MAX_QUEUE = 30;
/** Documents read (fetched, parsed) at the same moment. Waiting for embeddings doesn't take one of these places. */
const MAX_READING = 3;
/** Atlas indexes new vectors a few seconds after they are written. */
const SEARCHABLE_TIMEOUT_MS = 30_000;

const ANSWERS_NAME = 'Your answers to callers';

type Source = { bytes: Buffer; kind: Exclude<DocumentKind, 'web'> } | { url: string };
interface Read {
  sections: Section[];
  /** A better name than the address, once a page has been read. */
  title?: string | null;
}

export class DocumentService {
  /** The last job of each workspace. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Uploads being admitted, one at a time per workspace, so simultaneous ones can't pass the limit together. */
  private readonly admitting = new KeyedLock();
  private readonly reading = new Slots(MAX_READING);
  /** One at a time per workspace, so no passage is embedded twice. */
  private readonly indexing = new KeyedLock();
  private readonly background = new Set<Promise<void>>();
  private waiting = 0;

  constructor(
    private readonly store: Store,
    private readonly embeddings: EmbeddingPort,
    private readonly log: Logger,
    private readonly fetcher: (url: string) => Promise<FetchedPage> = fetchPage,
    private readonly retryMs = 20_000,
  ) {}

  addFile(workspaceId: string, rawName: string, bytes: Buffer): Promise<DocumentDto> {
    const name = cleanText(rawName).split(/[\\/]/).pop()!.replace(/\n/g, ' ').slice(-120) || 'Untitled';
    if (!bytes.length) throw new AppError('FILE_UNREADABLE', 'empty file', 422);
    if (bytes.length > WORKSPACE_LIMITS.maxFileBytes) throw new AppError('FILE_TOO_LARGE', undefined, 413);
    const kind = detectKind(bytes, name);
    return this.add(workspaceId, { name, kind, url: null }, { bytes, kind });
  }

  addUrl(workspaceId: string, raw: string): Promise<DocumentDto> {
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    const url = checkUrl(withScheme);
    return this.add(workspaceId, { name: `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`.slice(0, 120), kind: 'web', url: url.href }, { url: url.href });
  }

  private add(workspaceId: string, meta: Pick<StoredDocument, 'name' | 'kind' | 'url'>, source: Source): Promise<DocumentDto> {
    return this.admitting.run(workspaceId, () => this.admit(workspaceId, meta, source));
  }

  private async admit(workspaceId: string, meta: Pick<StoredDocument, 'name' | 'kind' | 'url'>, source: Source): Promise<DocumentDto> {
    if (this.waiting >= MAX_QUEUE) throw new AppError('CAPACITY_FULL', 'too many documents waiting', 503, 60);
    if ((await this.store.listDocuments(workspaceId)).filter((d) => d.kind !== 'answers').length >= WORKSPACE_LIMITS.maxDocuments)
      throw new AppError('DOCUMENT_LIMIT', undefined, 409);
    const doc: StoredDocument = { ...meta, documentId: randomUUID(), status: 'processing', stage: 'reading', error: null, chars: 0, passages: 0, createdAt: new Date() };
    await this.store.createDocument(workspaceId, doc);
    this.waiting++;
    void this.enqueue(workspaceId, () => this.process(workspaceId, doc, source)).finally(() => this.waiting--);
    return toDocumentDto(doc);
  }

  /** Runs after everything already queued for this workspace. */
  private enqueue(workspaceId: string, work: () => Promise<void>): Promise<void> {
    const job = (this.queues.get(workspaceId) ?? Promise.resolve()).then(work);
    const tail = job
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(workspaceId) === tail) this.queues.delete(workspaceId);
      });
    this.queues.set(workspaceId, tail);
    return job;
  }

  /**
   * Writes the owner's answers to callers' questions into one document, which the agent reads like any other.
   * It is rebuilt from the answers each time. A passage keeps its id, so earlier calls can still show it.
   * `embed: false` sends nothing to the AI provider: removing an answer must work in every country.
   */
  async syncAnswers(workspaceId: string, { embed }: { embed: boolean }): Promise<void> {
    await this.enqueue(workspaceId, async () => {
      const documents = await this.store.listDocuments(workspaceId);
      const existing = documents.find((d) => d.kind === 'answers');
      const answered = (await this.store.listGaps(workspaceId)).filter((g) => g.answer !== null).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      if (!answered.length) {
        if (existing) await this.store.deleteDocument(workspaceId, existing.documentId);
        return;
      }
      const documentId = existing?.documentId ?? randomUUID();
      const passages: StoredPassage[] = answered
        .flatMap((g) =>
          chunkSections([{ label: `${ASKED}${g.question}`, text: g.answer! }]).map((c, i) => ({
            passageId: i ? `${g.gapId}-${i}` : g.gapId,
            label: c.label,
            text: c.text,
          })),
        )
        .map((p, ord) => ({ ...p, documentId, documentName: ANSWERS_NAME, ord }));
      const chars = passages.reduce((n, p) => n + p.text.length, 0);
      const total = documents.filter((d) => d !== existing).reduce((n, d) => n + d.chars, 0) + chars;
      if (total > WORKSPACE_LIMITS.maxTextChars) throw new AppError('DOCUMENT_TOO_LONG', undefined, 413);
      if (!existing)
        await this.store.createDocument(workspaceId, {
          documentId,
          name: ANSWERS_NAME,
          kind: 'answers',
          url: null,
          status: 'ready',
          stage: null,
          error: null,
          chars,
          passages: passages.length,
          createdAt: new Date(),
        });
      await this.store.replacePassages(workspaceId, documentId, passages);
      await this.store.updateDocument(workspaceId, documentId, { chars, passages: passages.length });
      for (const g of answered) if (g.documentId !== documentId) await this.store.updateGap(workspaceId, g.gapId, { documentId });
      // Keywords find the answer at once; search by meaning follows, without holding up the next answer.
      if (embed && total > DIRECT_CHARS) {
        const job = this.index(workspaceId, this.log.child({ workspaceId, documentId })).finally(() => this.background.delete(job));
        this.background.add(job);
      }
    });
  }

  async remove(workspaceId: string, documentId: string): Promise<boolean> {
    return this.store.deleteDocument(workspaceId, documentId);
  }

  /** Resolves when everything queued so far is done. */
  async idle(): Promise<void> {
    await Promise.all(this.queues.values());
    await Promise.all(this.background);
  }

  private async process(workspaceId: string, doc: StoredDocument, source: Source): Promise<void> {
    const { documentId } = doc;
    const log = this.log.child({ workspaceId, documentId });
    const started = Date.now();
    try {
      const { sections, title } = await this.reading.run<Read>(async () =>
        'url' in source ? this.readUrl(source.url) : { sections: await extractFile(source.bytes, source.kind) },
      );
      const name = title ? cleanText(title) || doc.name : doc.name;
      const chunks = chunkSections(sections);
      const chars = chunks.reduce((n, c) => n + c.text.length, 0);
      if (chars < 20) throw new AppError('FILE_UNREADABLE', 'no text found', 422);

      // The length is only known now. The number of documents was checked on upload.
      const others = (await this.store.listDocuments(workspaceId)).filter((d) => d.documentId !== documentId);
      const total = others.reduce((n, d) => n + d.chars, 0) + chars;
      if (total > WORKSPACE_LIMITS.maxTextChars) throw new AppError('DOCUMENT_TOO_LONG', undefined, 413);

      const passages: StoredPassage[] = chunks.map((c, ord) => ({ passageId: randomUUID(), documentId, documentName: name, ord, label: c.label, text: c.text }));
      await this.store.insertPassages(workspaceId, passages);
      await this.store.updateDocument(workspaceId, documentId, { name, chars, passages: passages.length, stage: 'indexing' });

      if (total > DIRECT_CHARS) await this.index(workspaceId, log);
      await this.store.updateDocument(workspaceId, documentId, { status: 'ready', stage: null });
      log.info('document ready', { kind: doc.kind, chars, passages: passages.length, ms: Date.now() - started });
    } catch (err) {
      const appErr = classifyError(err);
      log.warn('document failed', { code: appErr.code, err });
      await this.store.updateDocument(workspaceId, documentId, { status: 'failed', stage: null, error: appErr.toBody() }).catch(() => undefined);
    } finally {
      // Deleted while it was being read: remove what was written since.
      const still = await this.store.getDocument(workspaceId, documentId).catch(() => doc);
      if (!still) await this.store.deleteDocument(workspaceId, documentId).catch(() => undefined);
    }
  }

  private async readUrl(url: string): Promise<Read> {
    const page = await this.fetcher(url);
    if (page.contentType === 'application/pdf') return { sections: await extractFile(page.body, 'pdf') };
    let text: string;
    try {
      text = page.charset ? new TextDecoder(page.charset).decode(page.body) : decodeText(page.body);
    } catch {
      text = decodeText(page.body);
    }
    if (page.contentType === 'text/plain' || page.contentType === 'text/markdown') return { sections: await extractFile(Buffer.from(text), 'markdown') };
    const { title, sections } = htmlSections(text);
    if (!sections.length) throw new AppError('URL_FAILED', 'no text on the page', 422);
    return { sections, title };
  }

  /** Gives every passage a vector. If the provider refuses, the workspace still works with keyword search alone. */
  private index(workspaceId: string, log: Logger): Promise<void> {
    return this.indexing.run(workspaceId, () => this.indexMissing(workspaceId, log));
  }

  private async indexMissing(workspaceId: string, log: Logger): Promise<void> {
    try {
      const indexReady = this.store.ensureVectorIndex();
      indexReady.catch(() => undefined);
      let missing = await this.store.passagesWithoutVector(workspaceId);
      let embedded = 0;
      let last: number[] | null = null;
      let lastId = '';
      // Again for what was edited while it was being embedded.
      for (let round = 0; missing.length && round < 5; round++) {
        for (let i = 0; i < missing.length; i += EMBED_BATCH) {
          const batch = missing.slice(i, i + EMBED_BATCH);
          const vectors = await this.embedWithRetry(batch.map((p) => ({ title: [p.documentName, p.label].filter(Boolean).join(' › '), text: p.text })));
          await this.store.setVectors(
            workspaceId,
            batch.map((p, j) => ({ passageId: p.passageId, text: p.text, vector: vectors[j] })),
          );
          last = vectors[vectors.length - 1];
          lastId = batch[batch.length - 1].passageId;
        }
        embedded += missing.length;
        missing = await this.store.passagesWithoutVector(workspaceId);
      }
      if (missing.length) throw new Error('passages kept changing while they were indexed');
      await indexReady;
      if (last) await this.untilSearchable(workspaceId, last, lastId);
      await this.store.updateWorkspace(workspaceId, { vectors: 'ready' });
      log.info('vectors ready', { embedded });
    } catch (err) {
      log.warn('vector indexing failed, using keyword search', { code: classifyError(err).code, err });
      await this.store.updateWorkspace(workspaceId, { vectors: 'unavailable' });
    }
  }

  private async embedWithRetry(batch: Array<{ title: string; text: string }>): Promise<number[][]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.embeddings.embedPassages(batch);
      } catch (err) {
        if (attempt >= 3 || !(err instanceof ProviderError && err.transient)) throw err;
        await new Promise((r) => setTimeout(r, this.retryMs * attempt));
      }
    }
  }

  private async untilSearchable(workspaceId: string, vector: number[], passageId: string): Promise<void> {
    const deadline = Date.now() + SEARCHABLE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if ((await this.store.searchPassages(workspaceId, vector, 20)).some((h) => h.passageId === passageId)) return;
      // Deleted meanwhile: there is nothing left to wait for.
      if (!(await this.store.listPassages(workspaceId, [passageId])).length) return;
      await new Promise((r) => setTimeout(r, 700));
    }
    throw new ProviderError('mongo', null, 'new vectors did not become searchable in time');
  }
}
