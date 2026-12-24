/**
 * LiveKit: short-lived access tokens for the browser and the agent, and the agent's
 * presence in the room via @livekit/rtc-node (receive customer audio, publish agent audio).
 */
import { performance } from 'node:perf_hooks';
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room, RoomEvent, TrackKind, TrackPublishOptions, TrackSource, type RemoteTrack } from '@livekit/rtc-node';
import { AccessToken, RoomServiceClient, TrackSource as GrantSource } from 'livekit-server-sdk';
import { ProviderError } from '../lib/errors';
import type { Logger } from '../lib/logger';

export const STT_SAMPLE_RATE = 16000;

export interface LiveKitCreds {
  url: string;
  apiKey: string;
  apiSecret: string;
}

export interface TokenIssuer {
  customerToken(room: string, identity: string, ttlSec: number): Promise<string>;
  agentToken(room: string): Promise<string>;
  deleteRoom(room: string): Promise<void>;
  ping(): Promise<void>;
}

export class LiveKitTokens implements TokenIssuer {
  private readonly rooms: RoomServiceClient;
  constructor(private readonly creds: LiveKitCreds) {
    this.rooms = new RoomServiceClient(creds.url.replace(/^ws/, 'http'), creds.apiKey, creds.apiSecret);
  }

  customerToken(room: string, identity: string, ttlSec: number): Promise<string> {
    const at = new AccessToken(this.creds.apiKey, this.creds.apiSecret, { identity, ttl: ttlSec });
    // The browser may only publish its microphone; it cannot publish data or video.
    at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: [GrantSource.MICROPHONE] });
    return at.toJwt();
  }

  agentToken(room: string): Promise<string> {
    const at = new AccessToken(this.creds.apiKey, this.creds.apiSecret, { identity: 'agent', name: 'NovaTel agent', ttl: 20 * 60 });
    at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, hidden: false });
    return at.toJwt();
  }

  async deleteRoom(room: string): Promise<void> {
    await this.rooms.deleteRoom(room).catch(() => undefined);
  }

  async ping(): Promise<void> {
    try {
      await this.rooms.listRooms();
    } catch (err) {
      const status = (err as { status?: number }).status ?? null;
      throw new ProviderError('livekit', status, (err as Error).message);
    }
  }
}

export interface MediaPort {
  connect(): Promise<void>;
  /** Queue agent audio (linear16 mono at `sampleRate`). Returns when the audio would finish playing. */
  play(pcm: Buffer): number;
  /** Stop agent audio immediately (barge-in). */
  stopPlayback(): void;
  /** Monotonic ms when currently queued agent audio finishes playing. */
  readonly playoutEndsAt: number;
  close(): Promise<void>;
  onCustomerAudio(fn: (pcm16k: Buffer) => void): void;
  onCustomerLeft(fn: () => void): void;
}

export class LiveKitMedia implements MediaPort {
  private room: Room | null = new Room();
  private source: AudioSource | null = null;
  private stream: AudioStream | null = null;
  private onAudio: (pcm: Buffer) => void = () => undefined;
  private onLeft: () => void = () => undefined;
  private chain: Promise<void> = Promise.resolve();
  private generation = 0;
  private endsAt = 0;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly roomName: string,
    private readonly tokens: TokenIssuer,
    private readonly sampleRate: number,
    private readonly log: Logger,
  ) {}

  get playoutEndsAt(): number {
    return this.endsAt;
  }

  onCustomerAudio(fn: (pcm16k: Buffer) => void): void {
    this.onAudio = fn;
  }

  onCustomerLeft(fn: () => void): void {
    this.onLeft = fn;
  }

  async connect(): Promise<void> {
    const room = this.room;
    if (!room) throw new Error('media closed');
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === TrackKind.KIND_AUDIO) this.readCustomerAudio(track);
    });
    room.on(RoomEvent.ParticipantDisconnected, (p) => {
      if (p.identity !== 'agent') this.onLeft();
    });
    room.on(RoomEvent.Disconnected, () => {
      if (!this.closed) this.onLeft();
    });

    const token = await this.tokens.agentToken(this.roomName);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        room.connect(this.url, token, { autoSubscribe: true, dynacast: false }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ProviderError('livekit', null, 'agent connect timed out')), 15_000);
        }),
      ]);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('livekit', null, (err as Error).message);
    } finally {
      clearTimeout(timer);
    }
    if (this.closed) return;

    // 20 s of queue lets TTS run ahead of playback; clearQueue() empties it on barge-in.
    this.source = new AudioSource(this.sampleRate, 1, 20_000);
    const track = LocalAudioTrack.createAudioTrack('agent-voice', this.source);
    const opts = new TrackPublishOptions();
    opts.source = TrackSource.SOURCE_MICROPHONE;
    await room.localParticipant?.publishTrack(track, opts);

    // A customer who joined before us is already subscribed.
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        if (pub.track && pub.track.kind === TrackKind.KIND_AUDIO) this.readCustomerAudio(pub.track as RemoteTrack);
      }
    }
  }

  private readCustomerAudio(track: RemoteTrack): void {
    if (this.stream) return;
    const stream = new AudioStream(track, { sampleRate: STT_SAMPLE_RATE, numChannels: 1 });
    this.stream = stream;
    void (async () => {
      try {
        const reader = stream.getReader();
        for (;;) {
          const { value: frame, done } = await reader.read();
          if (done || this.closed || this.stream !== stream) {
            reader.releaseLock();
            break;
          }
          // rtc-node reuses frame memory; copy before handing the bytes on.
          const d = frame.data;
          this.onAudio(Buffer.from(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));
        }
      } catch (err) {
        if (!this.closed) this.log.warn('customer audio stream ended', { err });
      } finally {
        if (this.stream === stream) this.stream = null;
      }
    })();
  }

  play(pcm: Buffer): number {
    const source = this.source;
    if (!source || this.closed) return this.endsAt;
    const gen = this.generation;
    const frameBytes = (this.sampleRate / 100) * 2; // 10 ms frames
    const now = performance.now();
    this.endsAt = Math.max(this.endsAt, now) + (pcm.length / 2 / this.sampleRate) * 1000;
    for (let off = 0; off < pcm.length; off += frameBytes) {
      // AudioFrame reads from the start of its ArrayBuffer and ignores byteOffset,
      // so every frame needs a buffer of its own.
      const bytes = new Uint8Array(pcm.subarray(off, Math.min(off + frameBytes, pcm.length)));
      if (bytes.length < 2) continue;
      const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
      const frame = new AudioFrame(samples, this.sampleRate, 1, samples.length);
      this.chain = this.chain.then(async () => {
        if (gen !== this.generation || !this.source) return;
        try {
          await this.source.captureFrame(frame);
        } catch (err) {
          this.log.warn('captureFrame failed', { err });
        }
      });
    }
    return this.endsAt;
  }

  stopPlayback(): void {
    this.generation++;
    this.endsAt = 0;
    try {
      this.source?.clearQueue();
    } catch (err) {
      this.log.warn('clearQueue failed', { err });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.stream = null;
    const room = this.room;
    this.room = null;
    try {
      await this.source?.close();
    } catch {
      /* ignore */
    }
    this.source = null;
    try {
      await room?.disconnect();
    } catch {
      /* ignore */
    }
  }
}
