/**
 * What an agent knows from its workspace's documents, for the length of one call.
 *
 * Small sets go into the prompt whole, which is faster and misses nothing. Larger ones are searched for each
 * question two ways, by keyword in this process and by meaning in Atlas, and the two rankings are merged.
 *
 * A vector lookup needs two network trips, too slow to start after the caller stops. So it starts on the
 * partial transcript while they are still talking, and a reply never waits for it longer than VECTOR_WAIT_MS.
 */
import { performance } from 'node:perf_hooks';
import { ASKED } from './grounding';
import type { Store, StoredPassage, StoredWorkspace } from '../db/store';
import type { Logger } from '../lib/logger';
import type { EmbeddingPort } from '../providers/embeddings';

/** Up to this much text (about 8,000 tokens) goes into the prompt whole. */
export const DIRECT_CHARS = 32_000;
export const VECTOR_WAIT_MS = 110;
const PER_SIDE = 12;
const SHOWN = 8;
/** Passages carried over from the previous question, for follow-ups like "and how much is that?". */
const CARRIED = 3;

export interface NumberedPassage extends StoredPassage {
  /** The number the model cites. Stable for the whole call. */
  n: number;
}

export interface Lookup {
  passages: NumberedPassage[];
  /** How long the reply waited for this. */
  waitedMs: number;
  via: 'whole' | 'hybrid' | 'keyword';
}

const STOP = new Set(
  'a an and are as at be been but by can could did do does for from had has have how i if in is it its me my of on or our please so tell that the their them there they this to us was we were what when where which who will with would you your about any get just know like much many need want'.split(
    ' ',
  ),
);

export function terms(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((w) => !STOP.has(w))
    .map(stem);
}

/** Just enough to match "refunds" with "refund" and "shipping" with "ship". */
function stem(w: string): string {
  if (w.length < 4 || /\d/.test(w)) return w;
  const s = w
    .replace(/ies$/, 'y')
    .replace(/(?<=..)(?:ing|ed)$/, '')
    .replace(/(?<=[^s])s$/, '')
    .replace(/(?<=..)e$/, '');
  return s.replace(/([bdgmnprt])\1$/, '$1');
}

/** BM25 over the workspace's passages. */
export class KeywordIndex {
  private readonly docs: Array<{ tf: Map<string, number>; length: number }>;
  private readonly df = new Map<string, number>();
  private readonly avg: number;

  constructor(texts: string[]) {
    this.docs = texts.map((t) => {
      const words = terms(t);
      const tf = new Map<string, number>();
      for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
      for (const w of tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      return { tf, length: words.length };
    });
    this.avg = this.docs.reduce((n, d) => n + d.length, 0) / Math.max(1, this.docs.length);
  }

  /** Indexes of the best matches, best first. */
  search(query: string, limit: number): number[] {
    const wanted = [...new Set(terms(query))].filter((w) => this.df.has(w));
    if (!wanted.length) return [];
    return this.docs
      .map(({ tf, length }, i) => {
        let score = 0;
        for (const w of wanted) {
          const f = tf.get(w);
          if (!f) continue;
          const df = this.df.get(w)!;
          score += Math.log(1 + (this.docs.length - df + 0.5) / (df + 0.5)) * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * length) / this.avg)));
        }
        return { i, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.i);
  }
}

/** Reciprocal rank fusion: rewards items that rank well on either list, without comparing unlike scores. */
export function fuse(...rankings: string[][]): string[] {
  const score = new Map<string, number>();
  for (const ranking of rankings) ranking.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (60 + rank)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

interface VectorResult {
  text: string;
  ids: string[];
}

const normal = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

export class Knowledge {
  private readonly byId: Map<string, NumberedPassage>;
  private readonly index: KeywordIndex | null;
  private latest: VectorResult | null = null;
  private running: { text: string; promise: Promise<void> } | null = null;
  private pending: string | null = null;
  private carried: NumberedPassage[] = [];
  private readonly seen = new Set<number>();
  private closed = false;

  constructor(
    readonly passages: NumberedPassage[],
    private readonly search: ((text: string) => Promise<string[]>) | null,
    private readonly log: Logger,
    readonly whole = passages.reduce((n, p) => n + p.text.length, 0) <= DIRECT_CHARS,
  ) {
    this.byId = new Map(passages.map((p) => [p.passageId, p]));
    this.index = whole ? null : new KeywordIndex(passages.map((p) => `${p.documentName} ${p.label ?? ''} ${p.text}`));
  }

  static async load(store: Store, ws: StoredWorkspace, embeddings: EmbeddingPort, log: Logger): Promise<Knowledge> {
    const ready = new Set((await store.listDocuments(ws.workspaceId)).filter((d) => d.status === 'ready').map((d) => d.documentId));
    const passages = (await store.listPassages(ws.workspaceId)).filter((p) => ready.has(p.documentId)).map((p, i) => ({ ...p, n: i + 1 }));
    const search = async (text: string) => {
      const vector = await embeddings.embedQuery(text);
      return (await store.searchPassages(ws.workspaceId, vector, PER_SIDE)).map((h) => h.passageId);
    };
    return new Knowledge(passages, ws.vectors === 'ready' ? search : null, log);
  }

  /** The same documents for another conversation, with nothing carried over from this one. */
  fork(): Knowledge {
    return new Knowledge(this.passages, this.search, this.log, this.whole);
  }

  /** Everything the model has been shown in this call, for the reviewer. */
  get shown(): NumberedPassage[] {
    return this.whole ? this.passages : this.passages.filter((p) => this.seen.has(p.n));
  }

  /** Words the speech recogniser should expect: names and headings. */
  get keyterms(): string[] {
    const labels = this.passages.flatMap((p) => (p.label && !p.label.startsWith(ASKED) && !/^Page \d+$/.test(p.label) ? p.label.split(' › ') : []));
    return [...new Set(labels)].filter((l) => l.length >= 4 && l.length <= 40).slice(0, 20);
  }

  /** Partial transcript, while the caller is still speaking. */
  hear(partial: string): void {
    if (this.whole || !this.search || this.closed) return;
    const text = normal(partial);
    if (terms(text).length < 2 || text === this.latest?.text || text === this.running?.text) return;
    // One request at a time; the newest words wait their turn.
    if (this.running) this.pending = text;
    else void this.runVector(text);
  }

  close(): void {
    this.closed = true;
  }

  private runVector(text: string): Promise<void> {
    const promise = this.search!(text)
      .then((ids) => {
        this.latest = { text, ids };
      })
      .catch((err: unknown) => this.log.warn('vector lookup failed', { err }))
      .finally(() => {
        if (this.running?.promise !== promise) return;
        this.running = null;
        const next = this.pending;
        this.pending = null;
        if (next && !this.closed) void this.runVector(next);
      });
    this.running = { text, promise };
    return promise;
  }

  /** Passages for a finished question. A live reply can't wait long for the vector half; a replay can. */
  async lookup(question: string, previousQuestion: string | null, waitMs = VECTOR_WAIT_MS): Promise<Lookup> {
    if (this.whole) return { passages: this.passages, waitedMs: 0, via: 'whole' };
    const started = performance.now();
    const text = normal(question);
    const byKeyword = (q: string) => this.index!.search(q, PER_SIDE).map((i) => this.passages[i].passageId);
    const rankings = [byKeyword(question)];
    // A short follow-up rarely names its subject.
    if (previousQuestion && terms(question).length < 4) rankings.push(byKeyword(`${previousQuestion} ${question}`));

    let via: Lookup['via'] = 'keyword';
    if (this.search && text) {
      // A lookup made a word or two before the end is nearly as good as one of the exact words, and costs no wait.
      if (!this.latest || !covers(this.latest.text, text)) {
        this.pending = null;
        const soon = this.running && covers(this.running.text, text) ? this.running.promise : this.runVector(text);
        await Promise.race([soon, new Promise((r) => setTimeout(r, waitMs))]);
      }
      if (this.latest && covers(this.latest.text, text)) {
        rankings.push(this.latest.ids);
        via = 'hybrid';
      }
    }
    const found = fuse(...rankings)
      .map((id) => this.byId.get(id))
      .filter((p): p is NumberedPassage => Boolean(p))
      .slice(0, SHOWN);
    const passages = [...found, ...this.carried.filter((c) => !found.includes(c))];
    if (found.length) this.carried = found.slice(0, CARRIED);
    for (const p of passages) this.seen.add(p.n);
    return { passages, waitedMs: Math.round(performance.now() - started), via };
  }
}

/** Whether a lookup made for `partial` is about the same thing as the full question. */
export function covers(partial: string, full: string): boolean {
  const wanted = new Set(terms(full));
  if (!wanted.size) return false;
  const had = new Set(terms(partial));
  const shared = [...wanted].filter((w) => had.has(w)).length;
  return shared / wanted.size >= 0.6 && shared / Math.max(1, had.size) >= 0.6;
}
