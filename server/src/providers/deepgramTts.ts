/**
 * Deepgram Aura-2 streaming TTS over WebSocket (wss://api.deepgram.com/v1/speak).
 * Text goes in as `Speak`, `Flush` forces synthesis of everything buffered, `Clear` drops
 * buffered text on barge-in. Binary messages are raw linear16 audio.
 * Limits (docs): 2,000 chars per Speak, 20 Flush per 60 s, 60-minute connections.
 */
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { ProviderError } from '../lib/errors';
import type { Logger } from '../lib/logger';

export const TTS_SAMPLE_RATE = 24000;

export interface TtsPort {
  connect(): Promise<void>;
  speak(text: string): void;
  flush(): void;
  /** Drop all buffered text and audio; audio arriving until the server confirms is discarded. */
  clear(): void;
  close(): void;
  on(event: 'audio', fn: (pcm: Buffer) => void): this;
  on(event: 'flushed', fn: () => void): this;
  on(event: 'error', fn: (err: ProviderError) => void): this;
}

export class DeepgramTts extends EventEmitter implements TtsPort {
  private ws: WebSocket | null = null;
  private closed = false;
  private dropping = false;
  private flushTimes: number[] = [];
  private pingTimer: NodeJS.Timeout | null = null;
  private dropTimer: NodeJS.Timeout | null = null;
  private reconnecting: Promise<void> | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly voice: string,
    private readonly log: Logger,
  ) {
    super();
  }

  connect(): Promise<void> {
    const params = new URLSearchParams({ model: this.voice, encoding: 'linear16', sample_rate: String(TTS_SAMPLE_RATE) });
    const ws = new WebSocket(`wss://api.deepgram.com/v1/speak?${params}`, {
      headers: { Authorization: `Token ${this.apiKey}` },
      handshakeTimeout: 8000,
    });
    this.ws = ws;
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: ProviderError) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else if (!this.closed) this.emit('error', err);
      };
      ws.on('unexpected-response', (_req, res) => fail(new ProviderError('deepgram-tts', res.statusCode ?? null, 'handshake rejected')));
      ws.on('open', () => {
        settled = true;
        this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.ping(), 15_000);
        resolve();
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          if (!this.dropping) this.emit('audio', Buffer.from(data as Buffer));
          return;
        }
        let m: { type?: string; description?: string; err_code?: string; err_msg?: string };
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (m.type === 'Cleared') {
          this.dropping = false;
          if (this.dropTimer) clearTimeout(this.dropTimer);
        } else if (m.type === 'Flushed') this.emit('flushed');
        else if (m.type === 'Warning') this.log.warn('tts warning', { description: m.description?.slice(0, 160) });
        else if (m.type === 'Error') fail(new ProviderError('deepgram-tts', null, m.err_msg ?? m.description ?? 'tts error', m.err_code));
      });
      ws.on('error', (err) => fail(new ProviderError('deepgram-tts', null, err.message)));
      ws.on('close', (code) => {
        if (this.pingTimer) clearInterval(this.pingTimer);
        if (this.closed || this.ws !== ws) return;
        // Deepgram closes idle or hour-old sockets; reconnect quietly for the next reply.
        this.log.info('tts socket closed, will reconnect on demand', { code });
        this.ws = null;
      });
    });
  }

  private async ensureOpen(): Promise<WebSocket | null> {
    if (this.closed) return null;
    if (this.ws?.readyState === WebSocket.OPEN) return this.ws;
    if (this.ws?.readyState === WebSocket.CONNECTING) {
      await new Promise((r) => this.ws?.once('open', r));
      return this.ws;
    }
    this.reconnecting ??= this.connect().finally(() => (this.reconnecting = null));
    await this.reconnecting;
    return this.ws;
  }

  private send(payload: object): void {
    const ws = this.ws;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }
    this.ensureOpen()
      .then((open) => open?.send(JSON.stringify(payload)))
      .catch((err: unknown) => this.emit('error', err instanceof ProviderError ? err : new ProviderError('deepgram-tts', null, String(err))));
  }

  speak(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    for (let i = 0; i < clean.length; i += 1900) this.send({ type: 'Speak', text: clean.slice(i, i + 1900) });
  }

  flush(): void {
    const now = Date.now();
    this.flushTimes = this.flushTimes.filter((t) => now - t < 60_000);
    if (this.flushTimes.length >= 19) {
      // Stay under the 20-per-minute limit: Deepgram still synthesises buffered text once it
      // sees sentence-final punctuation, so skipping one flush only costs a little latency.
      this.log.warn('tts flush limit reached, skipping flush');
      return;
    }
    this.flushTimes.push(now);
    this.send({ type: 'Flush' });
  }

  clear(): void {
    // Deepgram answers in order, so audio for text sent after Clear arrives after Cleared.
    // The timer is only a safety net in case the Cleared message never comes.
    this.dropping = true;
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.dropTimer = setTimeout(() => (this.dropping = false), 2000);
    this.dropTimer.unref();
    this.send({ type: 'Clear' });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.dropTimer) clearTimeout(this.dropTimer);
    const ws = this.ws;
    this.ws = null;
    this.removeAllListeners();
    if (!ws) return;
    ws.on('error', () => undefined);
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'Close' }));
      setTimeout(() => ws.terminate(), 500).unref();
    } catch {
      /* already gone */
    }
  }
}
