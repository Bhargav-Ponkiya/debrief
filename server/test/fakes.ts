/** In-process fakes for every provider, so the whole call flow runs without network. */
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import type { SttPort } from '../src/providers/deepgramStt';
import type { TtsPort } from '../src/providers/deepgramTts';
import type { MediaPort, TokenIssuer } from '../src/providers/livekit';
import type { EmbeddingPort } from '../src/providers/embeddings';
import type { ChatMessage, LlmPort } from '../src/providers/gemini';

export const RATE = 24000;
/** 10 ms of audio per spoken word keeps tests fast. */
const msPerWord = 10;

export class FakeStt extends EventEmitter implements SttPort {
  sent = 0;
  async connect() {}
  send(pcm: Buffer) {
    this.sent += pcm.length;
  }
  receivedAt() {
    return performance.now();
  }
  close() {}
}

export class FakeTts extends EventEmitter implements TtsPort {
  private buffered: string[] = [];
  spoken: string[] = [];
  clears = 0;
  flushes = 0;
  async connect() {}
  speak(text: string) {
    this.buffered.push(text);
    this.spoken.push(text);
  }
  flush() {
    this.flushes++;
    const texts = this.buffered.splice(0);
    setTimeout(() => {
      for (const t of texts) {
        const ms = Math.max(20, t.split(/\s+/).length * msPerWord);
        this.emit('audio', Buffer.alloc(Math.round((RATE * ms) / 1000) * 2, 1));
      }
    }, 5);
  }
  clear() {
    this.clears++;
    this.buffered = [];
  }
  close() {}
}

export class FakeMedia implements MediaPort {
  playoutEndsAt = 0;
  played = 0;
  stops = 0;
  customerAudio: (pcm: Buffer) => void = () => undefined;
  left: () => void = () => undefined;
  async connect() {}
  play(pcm: Buffer) {
    this.played += pcm.length;
    this.playoutEndsAt = Math.max(this.playoutEndsAt, performance.now()) + (pcm.length / 2 / RATE) * 1000;
    return this.playoutEndsAt;
  }
  stopPlayback() {
    this.stops++;
    this.playoutEndsAt = 0;
  }
  async close() {}
  onCustomerAudio(fn: (pcm: Buffer) => void) {
    this.customerAudio = fn;
  }
  onCustomerLeft(fn: () => void) {
    this.left = fn;
  }
}

export class FakeLlm implements LlmPort {
  model = 'fake-llm';
  reviewerModel = 'fake-reviewer';
  replies: string[] = [];
  histories: ChatMessage[][] = [];
  review: unknown = {
    criteria: [
      { id: 'acknowledged_first', pass: false, evidence: '"I can help" without restating the issue' },
      { id: 'accurate_policy', pass: true, evidence: 'ok' },
      { id: 'clear_resolution', pass: true, evidence: 'ok' },
    ],
    summary: 'Customer asked about a charge.',
    moments: [],
    proposal: { action: 'add', text: 'Restate the customer’s specific problem before offering help.', rationale: 'did not acknowledge' },
  };
  failWith: Error | null = null;

  async *streamReply({ history, signal }: { system: string; history: ChatMessage[]; signal: AbortSignal }) {
    this.histories.push(history);
    if (this.failWith) throw this.failWith;
    const text = this.replies.shift() ?? 'Sure, I can help with that. What is your account number?';
    for (const word of text.split(' ')) {
      await new Promise((r) => setTimeout(r, 2));
      if (signal.aborted) return;
      yield `${word} `;
    }
  }
  async generateJson<T>(): Promise<T> {
    return this.review as T;
  }
  async ping() {}
}

/** Puts texts that share words close together, so search behaves sensibly without a network. */
export class FakeEmbeddings implements EmbeddingPort {
  queries: string[] = [];
  failWith: Error | null = null;
  delayMs = 0;
  private vector(text: string): number[] {
    const v = new Array<number>(768).fill(0);
    for (const w of text.toLowerCase().match(/[a-z]{4,}|\d+/g) ?? []) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 768, 7)] += 1;
    return v;
  }
  async embedQuery(text: string) {
    this.queries.push(text);
    await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWith) throw this.failWith;
    return this.vector(text);
  }
  async embedPassages(passages: Array<{ title: string; text: string }>) {
    if (this.failWith) throw this.failWith;
    return passages.map((p) => this.vector(`${p.title} ${p.text}`));
  }
}

export class FakeTokens implements TokenIssuer {
  async customerToken() {
    return 'customer-token';
  }
  async agentToken() {
    return 'agent-token';
  }
  async deleteRoom() {}
  async ping() {}
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
    await wait(10);
  }
}
