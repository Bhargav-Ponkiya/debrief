/**
 * Deepgram Flux streaming STT (wss://api.deepgram.com/v2/listen), verified live 2026-12-12.
 * Flux does turn detection itself: StartOfTurn, Update, EagerEndOfTurn, TurnResumed, EndOfTurn
 * arrive as {type:'TurnInfo', event, transcript, words:[{word,start,end}]}.
 * Flux rejects KeepAlive messages; WebSocket pings keep an idle stream open.
 */
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { ProviderError } from '../lib/errors';
import type { Logger } from '../lib/logger';

export interface SttTurnEvent {
  transcript: string;
  /** End of the last word, in seconds of audio stream time. */
  lastWordEndSec: number | null;
}

export interface SttPort {
  connect(): Promise<void>;
  send(pcm16k: Buffer): void;
  /** Monotonic time at which the server received the audio at `streamSec`. */
  receivedAt(streamSec: number): number | null;
  close(): void;
  on(event: 'start', fn: () => void): this;
  on(event: 'update', fn: (e: SttTurnEvent) => void): this;
  on(event: 'eager', fn: (e: SttTurnEvent) => void): this;
  on(event: 'resumed', fn: () => void): this;
  on(event: 'end', fn: (e: SttTurnEvent) => void): this;
  on(event: 'error', fn: (err: ProviderError) => void): this;
}

export interface FluxOptions {
  apiKey: string;
  model: string;
  eotThreshold: number;
  eagerEotThreshold: number;
  eotTimeoutMs: number;
  keyterms: string[];
}

const SAMPLE_RATE = 16000;
const BYTES_PER_SEC = SAMPLE_RATE * 2;
const CHUNK_BYTES = 2560; // 80 ms, Deepgram's recommended Flux chunk size

export class DeepgramFlux extends EventEmitter implements SttPort {
  private ws: WebSocket | null = null;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private bytesReceived = 0;
  /** (stream seconds at end of frame, monotonic ms when it arrived), oldest first. */
  private timeline: Array<[number, number]> = [];
  private pingTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Stream seconds already sent on earlier sockets; Flux restarts its clock on reconnect. */
  private baseSec = 0;
  private reconnects = 0;

  constructor(
    private readonly opts: FluxOptions,
    private readonly log: Logger,
  ) {
    super();
  }

  connect(): Promise<void> {
    const params = new URLSearchParams({
      model: this.opts.model,
      encoding: 'linear16',
      sample_rate: String(SAMPLE_RATE),
      eot_threshold: String(this.opts.eotThreshold),
      eager_eot_threshold: String(this.opts.eagerEotThreshold),
      eot_timeout_ms: String(this.opts.eotTimeoutMs),
    });
    for (const k of this.opts.keyterms) params.append('keyterm', k);
    const ws = new WebSocket(`wss://api.deepgram.com/v2/listen?${params}`, {
      headers: { Authorization: `Token ${this.opts.apiKey}` },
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
      ws.on('unexpected-response', (_req, res) => fail(new ProviderError('deepgram-stt', res.statusCode ?? null, `handshake rejected`)));
      ws.on('open', () => {
        settled = true;
        this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.ping(), 15_000);
        resolve();
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        this.handleMessage(data.toString());
      });
      ws.on('error', (err) => {
        // After the socket opened, an error is followed by 'close', which reconnects.
        if (!settled) fail(new ProviderError('deepgram-stt', null, err.message));
        else this.log.warn('stt socket error', { err });
      });
      ws.on('close', (code, reason) => {
        if (this.pingTimer) clearInterval(this.pingTimer);
        if (this.closed || this.ws !== ws) return;
        this.log.warn('stt closed unexpectedly', { code, reason: reason.toString().slice(0, 120) });
        if (!settled) {
          fail(new ProviderError('deepgram-stt', code === 1008 ? 401 : null, `closed ${code}`));
          return;
        }
        void this.reconnect(code);
      });
    });
  }

  private async reconnect(code: number): Promise<void> {
    if (this.reconnects >= 3) {
      this.emit('error', new ProviderError('deepgram-stt', null, `closed ${code}, reconnects exhausted`));
      return;
    }
    this.reconnects++;
    this.baseSec = this.bytesReceived / BYTES_PER_SEC;
    this.pending = [];
    this.pendingBytes = 0;
    try {
      await new Promise((r) => setTimeout(r, 250 * this.reconnects));
      if (this.closed) return;
      await this.connect();
      this.log.info('stt reconnected', { attempt: this.reconnects });
    } catch (err) {
      if (!this.closed) this.emit('error', err instanceof ProviderError ? err : new ProviderError('deepgram-stt', null, String(err)));
    }
  }

  private handleMessage(raw: string): void {
    let m: { type?: string; event?: string; transcript?: string; words?: Array<{ end: number }>; code?: string; description?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === 'Error') {
      this.emit('error', new ProviderError('deepgram-stt', null, m.description ?? 'stt error', m.code));
      return;
    }
    if (m.type !== 'TurnInfo') return;
    const evt: SttTurnEvent = {
      transcript: (m.transcript ?? '').trim(),
      lastWordEndSec: m.words?.length ? this.baseSec + m.words[m.words.length - 1].end : null,
    };
    switch (m.event) {
      case 'StartOfTurn':
        this.emit('start');
        break;
      case 'Update':
        this.emit('update', evt);
        break;
      case 'EagerEndOfTurn':
        this.emit('eager', evt);
        break;
      case 'TurnResumed':
        this.emit('resumed');
        break;
      case 'EndOfTurn':
        this.emit('end', evt);
        break;
    }
  }

  send(pcm16k: Buffer): void {
    if (this.closed) return;
    this.bytesReceived += pcm16k.length;
    this.timeline.push([this.bytesReceived / BYTES_PER_SEC, performance.now()]);
    if (this.timeline.length > 4000) this.timeline.splice(0, 1000);
    this.pending.push(pcm16k);
    this.pendingBytes += pcm16k.length;
    if (this.pendingBytes >= CHUNK_BYTES) this.flush();
  }

  private flush(): void {
    if (!this.pendingBytes) return;
    const chunk = Buffer.concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(chunk);
  }

  receivedAt(streamSec: number): number | null {
    // First frame whose end reaches streamSec — binary search over the ordered timeline.
    let lo = 0;
    let hi = this.timeline.length - 1;
    if (hi < 0 || this.timeline[hi][0] < streamSec) return null;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.timeline[mid][0] >= streamSec) hi = mid;
      else lo = mid + 1;
    }
    return this.timeline[lo][1];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    this.removeAllListeners();
    if (!ws) return;
    ws.on('error', () => undefined);
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        setTimeout(() => ws.terminate(), 1000).unref();
      } else ws.terminate();
    } catch {
      /* already gone */
    }
  }
}
