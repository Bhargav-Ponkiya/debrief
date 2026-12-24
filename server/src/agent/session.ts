/**
 * One live call: LiveKit audio in → Flux STT (turn detection) → Gemini → Aura TTS → LiveKit audio out.
 *
 * Latency tactics:
 * - Flux EagerEndOfTurn starts a speculative LLM reply before the turn is final. If the final
 *   transcript matches, the reply is already streaming; if the customer resumes, it is dropped.
 * - The first clause goes to TTS as soon as it exists; the greeting audio is cached.
 * Barge-in: speech that is more than a backchannel stops agent audio within one STT update.
 */
import { performance } from 'node:perf_hooks';
import type { AgentState, ApiErrorBody, EndReason, LearningOutcome, ServerToClientEvents, TranscriptTurn, TurnMetrics } from '@debrief/shared';
import { classifyError, ProviderError, type AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import type { ChatMessage, LlmPort } from '../providers/gemini';
import type { SttPort, SttTurnEvent } from '../providers/deepgramStt';
import type { TtsPort } from '../providers/deepgramTts';
import type { MediaPort } from '../providers/livekit';
import type { Store } from '../db/store';
import type { LearningService } from '../learning/service';
import { reviewCall } from '../learning/reviewer';
import { buildSystemPrompt, type AgentProfile } from './prompt';
import { ReplyGate, UNKNOWN_LINES, UNSURE_LINE, renderPassages } from './grounding';
import type { Lookup } from './knowledge';
import { TextChunker, isBackchannel, isSubstantive, normalizeForCompare } from './chunker';

type Emit = <E extends keyof ServerToClientEvents>(event: E, ...args: Parameters<ServerToClientEvents[E]>) => void;

export interface SessionDeps {
  workspaceId: string;
  profile: AgentProfile;
  stt: SttPort;
  tts: TtsPort;
  media: MediaPort;
  llm: LlmPort;
  store: Store;
  learning: LearningService;
  log: Logger;
  emit: Emit;
  /** Called once everything (including the review) is finished. */
  onClosed: () => void;
  ttsSampleRate: number;
  greetingCache: Map<string, Buffer>;
  voice: string;
}

export interface SessionLimits {
  maxCallSeconds: number;
  idleSeconds: number;
  maxGuidelines: number;
  maxGuidelineChars: number;
}

interface Reply {
  id: number;
  abort: AbortController;
  chunker: TextChunker;
  text: string;
  /** Text handed to TTS so far. */
  spoken: string;
  llmDone: boolean;
  cancelled: boolean;
  committed: boolean;
  /** Speculative: synthesising, but audio is buffered rather than played. */
  held: boolean;
  heldAudio: Buffer[];
  /** Text sent to TTS since the last Flush. */
  unflushed: boolean;
  /** When TTS returned the first audio (played or held). */
  ttsFirstAudioAt: number | null;
  firstAudioAt: number | null;
  /** Total synthesised audio for this reply, in ms. */
  audioMs: number;
  /** Every audio chunk of this reply, kept so a paused reply can resume where it stopped. */
  allAudio: Buffer[];
  /** Audio heard before the current stretch of playback, and bytes queued since. */
  playedBaseMs: number;
  queuedBytes: number;
  /** Paused because the customer started speaking; resumes if it was only a noise or "mm-hmm". */
  paused: boolean;
  pausedHeardMs: number;
  lastAudioAt: number;
  firstTokenAt: number | null;
  firstTtsSendAt: number | null;
  /** Only when answering from documents: what was looked up, and the check on what may be said. */
  lookup: Lookup | null;
  gate: ReplyGate | null;
  sourcesSent: boolean;
  /** Set when this reply answers a customer turn. */
  timing: { turnIndex: number; speechEndAt: number; eotAt: number; speculative: boolean } | null;
  /** End the call once this reply has been heard. */
  hangupAfter: EndReason | null;
  isGreeting: boolean;
}

interface Speculation {
  transcript: string;
  reply: Reply;
  startedAt: number;
}

const FALLBACK_TRANSIENT = "Sorry, I didn't catch that on my end. Could you say it again?";
const FALLBACK_FATAL = "I'm sorry, our system is having trouble right now, so I have to end the call. Please try again a little later.";
const IDLE_PROMPT = 'Are you still there?';
/** ≈ -33 dBFS. Browser noise suppression keeps room noise well below this. */
const VAD_RMS = 700;
const VAD_TRIGGER_MS = 180;
/** Greetings kept per voice and text. Each is a few hundred kB. */
const MAX_CACHED_GREETINGS = 12;

export class CallSession {
  private turns: TranscriptTurn[] = [];
  private metrics: TurnMetrics[] = [];
  private system = '';
  private lineOpenAt: number | null = null;
  private greetingAtMs: number | null = null;
  private reply: Reply | null = null;
  private spec: Speculation | null = null;
  private nextReplyId = 1;
  private state: AgentState = 'connecting';
  private phase: 'starting' | 'live' | 'ending' | 'ended' = 'starting';
  private mediaReady = false;
  private agentReady = false;
  private customerSpeaking = false;
  private lastActivityAt = performance.now();
  private idlePrompted = false;
  private timers: NodeJS.Timeout[] = [];
  private tick: NodeJS.Timeout | null = null;
  private llmFailures = 0;
  /** Source tags of earlier replies, by turn index, so the model sees the format it must keep using. */
  private tags = new Map<number, string>();
  private unknowns = 0;
  private fatalError: ApiErrorBody | null = null;

  constructor(
    readonly callId: string,
    private readonly promptVersion: number,
    private readonly limits: SessionLimits,
    private readonly d: SessionDeps,
  ) {}

  // ───────────────────────────── lifecycle ─────────────────────────────

  async start(): Promise<void> {
    const { d } = this;
    const version = (await d.store.getVersion(d.workspaceId, this.promptVersion)) ?? (await d.learning.current(d.workspaceId));
    this.system = buildSystemPrompt(d.profile.core, version.guidelines);

    d.media.onCustomerAudio((pcm) => {
      d.stt.send(pcm);
      this.detectVoice(pcm);
    });
    d.media.onCustomerLeft(() => void this.end('disconnect'));
    this.wireStt();
    this.wireTts();

    try {
      await Promise.all([d.media.connect(), d.stt.connect(), d.tts.connect()]);
    } catch (err) {
      const appErr = classifyError(err);
      d.log.error('call setup failed', { code: appErr.code, err });
      this.fail(appErr);
      await this.end('provider_error');
      return;
    }
    if (this.phase !== 'starting') return;
    this.agentReady = true;
    await d.store.updateCall(d.workspaceId, this.callId, { status: 'live', startedAt: new Date() });
    d.emit('call:ready', { callId: this.callId, promptVersion: this.promptVersion, maxCallSeconds: this.limits.maxCallSeconds });
    this.setState('listening');
    // If the browser never reports it can hear us, start anyway rather than hang.
    this.timers.push(setTimeout(() => this.openLine('timeout'), 6000));
    this.maybeOpenLine();
  }

  /** The browser joined the room and subscribed to the agent's audio. */
  markMediaReady(): void {
    this.mediaReady = true;
    this.maybeOpenLine();
  }

  private maybeOpenLine(): void {
    if (this.mediaReady && this.agentReady) this.openLine('ready');
  }

  private openLine(why: 'ready' | 'timeout'): void {
    if (this.lineOpenAt !== null || this.phase !== 'starting' || !this.agentReady) return;
    this.phase = 'live';
    this.lineOpenAt = performance.now();
    this.lastActivityAt = this.lineOpenAt;
    this.d.log.info('line open', { why });
    const max = this.limits.maxCallSeconds * 1000;
    this.timers.push(setTimeout(() => this.d.emit('call:warning', { kind: 'time_limit_soon', secondsLeft: 20 }), Math.max(0, max - 20_000)));
    this.timers.push(setTimeout(() => this.timeLimit(), max));
    this.tick = setInterval(() => this.onTick(), 100);
    this.greet();
  }

  private get greetingKey(): string {
    return `${this.d.voice}|${this.d.profile.greeting}`;
  }

  private greet(): void {
    const reply = this.newReply({ isGreeting: true });
    this.reply = reply;
    const cached = this.d.greetingCache.get(this.greetingKey);
    if (cached) {
      reply.text = reply.spoken = this.d.profile.greeting;
      reply.llmDone = true;
      this.d.emit('agent:delta', { replyId: reply.id, text: this.d.profile.greeting });
      this.playAudio(reply, cached);
    } else {
      this.speakFixed(reply, this.d.profile.greeting);
      this.flushTts(reply);
    }
  }

  private timeLimit(): void {
    if (this.phase !== 'live') return;
    this.cancelReply('time limit');
    this.abortSpeculation();
    const reply = this.newReply({ hangupAfter: 'time_limit' });
    this.reply = reply;
    this.speakFixed(reply, this.d.profile.goodbye);
    this.flushTts(reply);
    // Hard stop even if TTS stalls.
    this.timers.push(setTimeout(() => void this.end('time_limit'), 9000));
  }

  hangup(): Promise<void> {
    return this.end('customer_hangup');
  }

  private fail(err: AppError): void {
    this.fatalError = err.toBody();
    this.d.emit('call:error', { ...err.toBody(), fatal: true });
  }

  async end(reason: EndReason): Promise<void> {
    if (this.phase === 'ending' || this.phase === 'ended') return;
    this.phase = 'ending';
    const { d } = this;
    for (const t of this.timers) clearTimeout(t);
    if (this.tick) clearInterval(this.tick);
    // Record only what the customer heard before the line closed.
    if (this.reply && !this.reply.committed) this.commitAgentTurn(this.reply, true);
    this.reply?.abort.abort();
    this.abortSpeculation();
    d.profile.knowledge?.close();
    d.stt.close();
    d.tts.close();
    await d.media.close().catch(() => undefined);

    const durationSec = this.lineOpenAt === null ? 0 : Math.round((performance.now() - this.lineOpenAt) / 1000);
    d.emit('call:ended', { reason, durationSec });
    d.log.info('call ended', { reason, durationSec, turns: this.turns.length });
    this.phase = 'ended';

    const failed = reason === 'provider_error' || reason === 'server_shutdown';
    try {
      await d.store.updateCall(d.workspaceId, this.callId, {
        status: failed && this.turns.length === 0 ? 'failed' : 'analyzing',
        endedAt: new Date(),
        durationSec,
        endReason: reason,
        greetingAtMs: this.greetingAtMs,
        // Passage text stays in the document store only, so deleting a document really removes it.
        turns: this.turns.map((t) => (t.sources ? { ...t, sources: t.sources.map((s) => ({ ...s, text: null })) } : t)),
        metrics: this.metrics,
        error: this.fatalError,
      });
    } catch (err) {
      d.log.error('saving call failed', { err });
    }
    if (failed && this.turns.length === 0) {
      d.onClosed();
      return;
    }
    if (reason === 'server_shutdown') {
      d.onClosed();
      return;
    }
    await this.review();
    d.onClosed();
  }

  // ───────────────────────────── review ─────────────────────────────

  private async review(): Promise<void> {
    const { d } = this;
    const customerTurns = this.turns.filter((t) => t.speaker === 'customer');
    if (!customerTurns.length) {
      const learning: LearningOutcome = { kind: 'skipped', reason: 'No customer speech was captured, so there was nothing to review.' };
      await d.store.updateCall(d.workspaceId, this.callId, { status: 'complete', learning }).catch(() => undefined);
      d.emit('review:done', { scorecard: null, learning });
      return;
    }
    d.emit('review:started');
    try {
      const version = (await d.store.getVersion(d.workspaceId, this.promptVersion)) ?? (await d.learning.current(d.workspaceId));
      const { scorecard, proposal } = await reviewCall(d.llm, {
        turns: this.turns,
        metrics: this.metrics,
        greetingAtMs: this.greetingAtMs,
        guidelines: version.guidelines,
        maxGuidelines: this.limits.maxGuidelines,
        maxGuidelineChars: this.limits.maxGuidelineChars,
        instructions: d.profile.core,
        ...(d.profile.knowledge ? { documents: renderPassages(d.profile.knowledge.shown) } : {}),
      });
      await d.store.updateCall(d.workspaceId, this.callId, { status: 'complete', scorecard });
      let learning = await d.learning.consider({ workspaceId: d.workspaceId, callId: this.callId, promptVersion: this.promptVersion, scorecard, proposal, turns: this.turns });
      const rollback = await d.learning.checkAutoRollback(d.workspaceId);
      if (rollback && learning.kind === 'skipped') learning = rollback;
      await d.store.updateCall(d.workspaceId, this.callId, { learning });
      d.log.info('call reviewed', { score: scorecard.score, learning: learning.kind });
      d.emit('review:done', { scorecard, learning });
    } catch (err) {
      const appErr = classifyError(err);
      d.log.error('review failed', { code: appErr.code, err });
      const learning: LearningOutcome = { kind: 'skipped', reason: 'The review failed, so the prompt was not changed.' };
      const body: ApiErrorBody = { code: 'ANALYSIS_FAILED', detail: appErr.code };
      await d.store.updateCall(d.workspaceId, this.callId, { status: 'complete', learning, error: body }).catch(() => undefined);
      d.emit('call:error', { ...body, fatal: false });
      d.emit('review:done', { scorecard: null, learning });
    }
  }

  // ───────────────────────────── STT events ─────────────────────────────

  private wireStt(): void {
    const { stt, log } = this.d;
    stt.on('start', () => {
      this.customerSpeaking = true;
      this.lastActivityAt = performance.now();
      // Stop talking the moment the customer starts; decide below whether it was a real interruption.
      const r = this.reply;
      if (r && !r.cancelled && !r.paused && r.firstAudioAt !== null && this.agentSpeaking()) this.pause(r);
    });
    stt.on('update', (e) => {
      this.lastActivityAt = performance.now();
      if (e.transcript) {
        this.d.emit('transcript:partial', { text: e.transcript });
        this.d.profile.knowledge?.hear(e.transcript);
      }
      if (this.agentSpeaking() && isSubstantive(e.transcript)) this.bargeIn(e.transcript);
    });
    stt.on('eager', (e) => this.onEager(e));
    stt.on('resumed', () => this.abortSpeculation());
    stt.on('end', (e) => this.onEndOfTurn(e));
    stt.on('error', (err) => {
      log.error('stt error', { err });
      this.fail(classifyError(err));
      void this.end('provider_error');
    });
  }

  private agentSpeaking(): boolean {
    const r = this.reply;
    if (!r || r.cancelled) return false;
    return r.paused || !r.llmDone || performance.now() < this.d.media.playoutEndsAt || r.firstAudioAt === null;
  }

  /**
   * Fast barge-in: speech energy sustained for ~180 ms while the agent talks pauses it at once.
   * Flux then confirms real words (cancel) or doesn't (resume), so a cough costs a short hiccup.
   */
  private detectVoice(pcm: Buffer): void {
    const samples = pcm.length >> 1;
    if (!samples) return;
    let sum = 0;
    for (let i = 0; i < samples; i++) {
      const v = pcm.readInt16LE(i * 2);
      sum += v * v;
    }
    const rms = Math.sqrt(sum / samples);
    const frameMs = (samples / 16000) * 1000;
    this.voicedMs = rms > VAD_RMS ? this.voicedMs + frameMs : Math.max(0, this.voicedMs - frameMs * 2);
    if (this.voicedMs < VAD_TRIGGER_MS) return;
    const r = this.reply;
    if (r && !r.cancelled && !r.paused && r.firstAudioAt !== null && performance.now() - r.firstAudioAt > 250 && this.agentSpeaking()) {
      this.pause(r);
    }
  }

  private bytesToMs(bytes: number): number {
    return (bytes / 2 / this.d.ttsSampleRate) * 1000;
  }

  /** How much of this reply the customer has heard so far. */
  private heardMs(r: Reply): number {
    if (r.paused) return r.pausedHeardMs;
    const remaining = Math.max(0, this.d.media.playoutEndsAt - performance.now());
    return Math.max(0, r.playedBaseMs + this.bytesToMs(r.queuedBytes) - remaining);
  }

  private pause(r: Reply): void {
    r.pausedHeardMs = this.heardMs(r);
    r.paused = true;
    this.d.media.stopPlayback();
    this.d.log.debug('paused for possible barge-in', { replyId: r.id, heardMs: Math.round(r.pausedHeardMs) });
    // No real words within 1.5 s: it was a noise, carry on.
    this.timers.push(
      setTimeout(() => {
        if (this.reply === r && r.paused && !r.cancelled) this.resume(r);
      }, 1300),
    );
  }

  private resume(r: Reply): void {
    if (!r.paused || r.cancelled) return;
    r.paused = false;
    const all = Buffer.concat(r.allAudio);
    // Back up 120 ms so the restart doesn't clip a syllable.
    let start = Math.floor((Math.max(0, r.pausedHeardMs - 120) / 1000) * this.d.ttsSampleRate) * 2;
    start = Math.min(start, all.length);
    const rest = all.subarray(start);
    r.playedBaseMs = this.bytesToMs(start);
    r.queuedBytes = 0;
    if (rest.length) {
      this.d.media.play(rest);
      r.queuedBytes = rest.length;
    }
    r.lastAudioAt = performance.now();
    this.d.log.debug('resumed after false barge-in', { replyId: r.id });
  }

  private bargeIn(heardSoFar: string): void {
    const r = this.reply;
    if (!r || (r.isGreeting && r.firstAudioAt === null)) return;
    this.d.log.info('barge-in', { replyId: r.id, chars: heardSoFar.length });
    this.cancelReply('barge-in');
  }

  private onEager(e: SttTurnEvent): void {
    if (this.phase !== 'live' || !e.transcript) return;
    if (this.agentSpeaking()) return; // handled by barge-in / end of turn
    this.abortSpeculation();
    // Generate AND synthesise now, but hold the audio until Flux confirms the turn ended.
    const reply = this.newReply({ held: true });
    this.spec = { transcript: e.transcript, reply, startedAt: performance.now() };
    void this.answer(reply, e.transcript, true);
  }

  private onEndOfTurn(e: SttTurnEvent): void {
    this.customerSpeaking = false;
    const eotAt = performance.now();
    this.lastActivityAt = eotAt;
    this.idlePrompted = false;
    if (this.phase !== 'live') return;
    const text = e.transcript.trim();
    if (!text) {
      this.abortSpeculation();
      return;
    }
    // A backchannel while the agent talks ("mm-hmm", "okay") is acknowledgement, not a turn.
    if (this.agentSpeaking() && isBackchannel(text)) {
      this.abortSpeculation();
      if (this.reply?.paused) this.resume(this.reply);
      return;
    }
    if (this.agentSpeaking()) this.cancelReply('customer took the turn');

    const speechEndAt = (e.lastWordEndSec !== null ? this.d.stt.receivedAt(e.lastWordEndSec) : null) ?? eotAt;
    const turn = this.pushTurn('customer', text, speechEndAt);
    const timing = { turnIndex: turn.index, speechEndAt, eotAt, speculative: false };

    const spec = this.spec;
    if (spec && normalizeForCompare(spec.transcript) === normalizeForCompare(text) && !spec.reply.cancelled) {
      this.spec = null;
      this.d.log.debug('speculation confirmed', { leadMs: Math.round(eotAt - spec.startedAt), heldChunks: spec.reply.heldAudio.length });
      timing.speculative = true;
      this.confirm(spec.reply, timing);
      return;
    }
    this.abortSpeculation();
    const reply = this.newReply({});
    reply.timing = timing;
    this.reply = reply;
    this.setState('thinking');
    void this.answer(reply, text, false);
  }

  // ───────────────────────────── LLM → TTS ─────────────────────────────

  private newReply(opts: { isGreeting?: boolean; hangupAfter?: EndReason; held?: boolean }): Reply {
    return {
      id: this.nextReplyId++,
      abort: new AbortController(),
      chunker: new TextChunker(),
      text: '',
      spoken: '',
      llmDone: false,
      cancelled: false,
      committed: false,
      held: opts.held ?? false,
      heldAudio: [],
      unflushed: false,
      firstAudioAt: null,
      ttsFirstAudioAt: null,
      audioMs: 0,
      allAudio: [],
      playedBaseMs: 0,
      queuedBytes: 0,
      paused: false,
      pausedHeardMs: 0,
      lastAudioAt: performance.now(),
      firstTokenAt: null,
      firstTtsSendAt: null,
      lookup: null,
      gate: null,
      sourcesSent: false,
      timing: null,
      hangupAfter: opts.hangupAfter ?? null,
      isGreeting: opts.isGreeting ?? false,
    };
  }

  /** Chat history for the model; `pending` is an uncommitted customer turn (speculation). */
  private historyWith(pending: string | null): ChatMessage[] {
    const msgs: ChatMessage[] = [{ role: 'user', text: '(The call connects.)' }];
    for (const t of this.turns) {
      const agent = t.speaker === 'agent';
      const tag = agent && this.d.profile.knowledge ? `${this.tags.get(t.index) ?? '[chat]'} ` : '';
      msgs.push({ role: agent ? 'model' : 'user', text: `${tag}${t.text}${t.interrupted ? ' [cut off by the customer]' : ''}` });
    }
    if (pending) msgs.push({ role: 'user', text: pending });
    return msgs;
  }

  /** Answers what the caller just said, looking it up first when the workspace has documents. */
  private async answer(reply: Reply, said: string, pending: boolean): Promise<void> {
    const history = this.historyWith(pending ? said : null);
    const { knowledge } = this.d.profile;
    if (!knowledge) return this.runLlm(reply, history);

    const earlier = this.turns.filter((t) => t.speaker === 'customer').map((t) => t.text);
    if (!pending) earlier.pop();
    const lookup = await knowledge.lookup(said, earlier.at(-1) ?? null);
    if (reply.cancelled) return;
    reply.lookup = lookup;
    this.d.log.debug('looked up', { via: lookup.via, waitedMs: lookup.waitedMs, passages: lookup.passages.length });
    const block = `<passages>\n${renderPassages(lookup.passages) || '(nothing relevant was found)'}\n</passages>`;
    // A small set stays at the front, where the provider can reuse it between turns; search results go with the question.
    const at = history[knowledge.whole ? 0 : history.length - 1];
    at.text = `${block}\n\n${knowledge.whole ? at.text : `The caller said: ${at.text}`}`;
    return this.runLlm(reply, history);
  }

  private newGate(lookup: Lookup): ReplyGate {
    return new ReplyGate(lookup.passages, this.turns.map((t) => t.text).join('\n'));
  }

  /** Streams the model into TTS. Held (speculative) replies synthesise silently until confirmed. */
  private async runLlm(reply: Reply, history: ChatMessage[], attempt = 1): Promise<void> {
    // Fresh on every attempt, so a retry doesn't inherit half a tag.
    const gate = reply.lookup ? this.newGate(reply.lookup) : null;
    reply.gate = gate;
    let refused = false;
    try {
      for await (const delta of this.d.llm.streamReply({ system: this.system, history, signal: reply.abort.signal })) {
        if (reply.cancelled) return;
        reply.firstTokenAt ??= performance.now();
        const text = gate ? gate.push(delta) : delta;
        if (gate?.grounding === 'unknown') {
          refused = true;
          break;
        }
        if (!gate) {
          reply.text += text;
          if (!reply.held) this.d.emit('agent:delta', { replyId: reply.id, text });
        }
        const hadSpoken = Boolean(reply.spoken);
        for (const chunk of reply.chunker.push(text)) {
          refused = !this.speakChecked(reply, chunk);
          if (refused) break;
        }
        // Flush once early so the first clause is synthesised immediately; the rest flushes at the end.
        if (!hadSpoken && reply.spoken) this.flushTts(reply);
        if (refused) break;
      }
      if (reply.cancelled) return;
      reply.llmDone = true;
      this.llmFailures = 0;
      const rest = refused ? null : reply.chunker.end();
      if (rest) refused = !this.speakChecked(reply, rest);
      if (gate && (refused || !reply.spoken)) this.refuse(reply);
      if (!reply.spoken) this.speakFixed(reply, FALLBACK_TRANSIENT);
      this.flushTts(reply);
      reply.lastAudioAt = performance.now();
    } catch (err) {
      if (reply.cancelled || reply.abort.signal.aborted) return;
      const appErr = classifyError(err);
      this.d.log.warn('llm failed', { code: appErr.code, attempt, held: reply.held, err });
      const transient = err instanceof ProviderError && err.transient;
      if (transient && attempt === 1 && !reply.text) {
        await new Promise((r) => setTimeout(r, 400));
        if (!reply.cancelled) return this.runLlm(reply, history, 2);
        return;
      }
      if (reply.held) {
        // A failed speculation is silent; the confirmed turn will try again.
        reply.cancelled = true;
        return;
      }
      this.llmFailures++;
      const fatal = !transient || this.llmFailures >= 2;
      this.d.emit('call:error', { ...appErr.toBody(), fatal });
      if (fatal) this.fatalError = appErr.toBody();
      reply.hangupAfter = fatal ? 'provider_error' : null;
      reply.spoken = '';
      reply.lookup = null; // an apology for a fault, not an answer
      reply.gate = null;
      reply.chunker = new TextChunker();
      this.speakFixed(reply, fatal ? FALLBACK_FATAL : FALLBACK_TRANSIENT);
      this.flushTts(reply);
      if (fatal) this.timers.push(setTimeout(() => void this.end('provider_error'), 10_000));
    }
  }

  /** Speaks a clause, unless it came from documents and contains a figure nothing backs up. */
  private speakChecked(reply: Reply, chunk: string): boolean {
    const { gate } = reply;
    if (gate) {
      if (!gate.supports(chunk)) {
        this.d.log.info('unsupported figure held back', { replyId: reply.id });
        return false;
      }
      const text = reply.text ? ` ${chunk}` : chunk;
      reply.text += text;
      this.sendSources(reply);
      if (!reply.held) this.d.emit('agent:delta', { replyId: reply.id, text });
    }
    this.speakChunk(reply, chunk);
    return true;
  }

  /** The documents don't answer this: says so in fixed words, so nothing can be made up. */
  private refuse(reply: Reply): void {
    if (reply.spoken) {
      reply.text += ` ${UNSURE_LINE}`;
      if (!reply.held) this.d.emit('agent:delta', { replyId: reply.id, text: ` ${UNSURE_LINE}` });
      this.speakChunk(reply, UNSURE_LINE);
      return;
    }
    reply.gate = null;
    this.sendSources(reply);
    this.speakFixed(reply, UNKNOWN_LINES[this.unknowns % UNKNOWN_LINES.length]);
  }

  /** Shows where the reply comes from as it starts, not after it ends. */
  private sendSources(reply: Reply): void {
    if (!reply.lookup || reply.held || reply.sourcesSent) return;
    reply.sourcesSent = true;
    this.d.emit('agent:sources', { replyId: reply.id, grounding: reply.gate?.grounding ?? 'unknown', sources: reply.gate?.sources ?? [] });
  }

  /** Replaces a reply's text with a fixed line (fallbacks, idle prompt, goodbye). */
  private speakFixed(reply: Reply, text: string): void {
    reply.text = text;
    reply.llmDone = true;
    if (!reply.held) this.d.emit('agent:delta', { replyId: reply.id, text });
    this.speakChunk(reply, text);
  }

  /** A speculative reply was confirmed: play its held audio now and let it keep streaming. */
  private confirm(reply: Reply, timing: NonNullable<Reply['timing']>): void {
    reply.held = false;
    reply.timing = timing;
    this.reply = reply;
    this.setState('thinking');
    if (reply.text) {
      this.sendSources(reply);
      this.d.emit('agent:delta', { replyId: reply.id, text: reply.text });
    }
    const held = reply.heldAudio;
    reply.heldAudio = [];
    for (const pcm of held) this.playAudio(reply, pcm);
  }

  private speakChunk(reply: Reply, chunk: string): void {
    if (reply.cancelled) return;
    reply.firstTtsSendAt ??= performance.now();
    reply.spoken += (reply.spoken ? ' ' : '') + chunk;
    reply.unflushed = true;
    this.d.tts.speak(chunk);
  }

  /** Deepgram allows 20 flushes a minute, so only flush when there is new text. */
  private flushTts(reply: Reply): void {
    if (!reply.unflushed || reply.cancelled) return;
    reply.unflushed = false;
    this.d.tts.flush();
  }

  private wireTts(): void {
    this.d.tts.on('audio', (pcm) => this.onAudio(pcm));
    this.d.tts.on('error', (err) => {
      this.d.log.error('tts error', { err });
      this.fail(classifyError(err));
      void this.end('provider_error');
    });
  }

  private onAudio(pcm: Buffer): void {
    // TTS output belongs to the live reply, or to the speculative one being prepared.
    const reply = this.reply ?? this.spec?.reply ?? null;
    if (!reply || reply.cancelled || this.phase === 'ended') return;
    reply.ttsFirstAudioAt ??= performance.now();
    if (reply.held) {
      reply.heldAudio.push(pcm);
      return;
    }
    this.playAudio(reply, pcm);
  }

  private playAudio(reply: Reply, pcm: Buffer): void {
    const now = performance.now();
    if (reply.isGreeting && !this.d.greetingCache.has(this.greetingKey)) (this.greetingBuffer ??= []).push(pcm);
    reply.allAudio.push(pcm);
    reply.audioMs += this.bytesToMs(pcm.length);
    reply.lastAudioAt = now;
    if (!reply.paused) {
      this.d.media.play(pcm);
      reply.queuedBytes += pcm.length;
    }
    if (reply.firstAudioAt !== null) return;
    reply.firstAudioAt = now;
    this.setState('speaking');
    if (reply.isGreeting && this.lineOpenAt !== null) this.greetingAtMs = Math.round(now - this.lineOpenAt);
    if (!reply.timing) return;
    const t = reply.timing;
    const m: TurnMetrics = {
      turnIndex: t.turnIndex,
      endOfTurnMs: Math.max(0, Math.round(t.eotAt - t.speechEndAt)),
      llmMs: reply.firstTokenAt === null ? 0 : Math.max(0, Math.round(reply.firstTokenAt - t.eotAt)),
      ttsMs: Math.max(0, Math.round((reply.ttsFirstAudioAt ?? now) - (reply.firstTtsSendAt ?? now))),
      totalMs: Math.max(0, Math.round(now - t.speechEndAt)),
      speculative: t.speculative,
      ...(reply.lookup && reply.lookup.via !== 'whole' ? { retrievalMs: reply.lookup.waitedMs } : {}),
    };
    this.metrics.push(m);
    this.d.emit('turn:metrics', m);
    this.d.log.info('turn latency', { ...m });
  }

  private greetingBuffer: Buffer[] | null = null;
  private voicedMs = 0;

  /** Runs every 100 ms: finishes replies once heard, handles idle customers. */
  private onTick(): void {
    const now = performance.now();
    const r = this.reply;
    if (r && !r.cancelled && !r.paused && r.llmDone && r.firstAudioAt !== null && now > this.d.media.playoutEndsAt + 150 && now - r.lastAudioAt > 700) {
      this.completeReply(r);
    } else if (r && !r.cancelled && r.llmDone && r.firstAudioAt === null && now - r.lastAudioAt > 8000) {
      // TTS never produced audio for this reply.
      this.d.log.warn('tts produced no audio', { replyId: r.id });
      this.completeReply(r);
    }

    if (!this.reply && !this.customerSpeaking && this.phase === 'live') {
      const idleMs = now - this.lastActivityAt;
      if (!this.idlePrompted && idleMs > this.limits.idleSeconds * 1000) {
        this.idlePrompted = true;
        this.lastActivityAt = now;
        const reply = this.newReply({});
        this.reply = reply;
        this.speakFixed(reply, IDLE_PROMPT);
        this.flushTts(reply);
      } else if (this.idlePrompted && idleMs > 15_000) {
        void this.end('idle');
      }
    }
  }

  private completeReply(r: Reply): void {
    if (r.isGreeting && this.greetingBuffer && r.firstAudioAt !== null) {
      const cache = this.d.greetingCache;
      if (cache.size >= MAX_CACHED_GREETINGS) cache.delete(cache.keys().next().value!);
      cache.set(this.greetingKey, Buffer.concat(this.greetingBuffer));
      this.greetingBuffer = null;
    }
    this.commitAgentTurn(r, false);
    if (this.reply === r) this.reply = null;
    this.lastActivityAt = performance.now();
    this.setState('listening');
    if (r.hangupAfter) void this.end(r.hangupAfter);
  }

  private cancelReply(why: string): void {
    const r = this.reply;
    if (!r || r.cancelled) return;
    const heard = r.firstAudioAt !== null;
    this.commitAgentTurn(r, true);
    r.cancelled = true;
    r.abort.abort();
    this.d.media.stopPlayback();
    this.d.tts.clear();
    this.reply = null;
    if (r.isGreeting) this.greetingBuffer = null;
    this.d.log.debug('reply cancelled', { why, heard });
    this.setState('listening');
  }

  private abortSpeculation(): void {
    const spec = this.spec;
    if (!spec) return;
    this.spec = null;
    spec.reply.cancelled = true;
    spec.reply.abort.abort();
    // Drop any speech already queued at Deepgram for the abandoned reply.
    if (spec.reply.spoken) this.d.tts.clear();
  }

  /** Records what the customer actually heard. On interruption that's an estimate from playback time. */
  private commitAgentTurn(r: Reply, interrupted: boolean): void {
    if (r.committed) return;
    r.committed = true;
    let text = r.spoken || r.text;
    if (interrupted) {
      if (r.firstAudioAt === null) return; // nothing was heard
      const fraction = r.audioMs > 0 ? Math.min(1, this.heardMs(r) / r.audioMs) : 1;
      if (fraction < 1) {
        const cut = Math.max(1, Math.round(r.spoken.length * fraction));
        const space = r.spoken.lastIndexOf(' ', cut);
        text = `${r.spoken.slice(0, space > 0 ? space : cut).trim()}…`;
      } else interrupted = false;
    }
    const about = r.lookup ? { grounding: r.gate?.grounding ?? ('unknown' as const), sources: r.gate?.sources ?? [] } : undefined;
    if (r.lookup) this.tags.set(this.turns.length, r.gate?.tag ?? '[none]');
    if (about?.grounding === 'unknown') this.unknowns++;
    this.pushTurn('agent', text.trim(), r.firstAudioAt ?? performance.now(), interrupted, about);
  }

  private pushTurn(speaker: 'agent' | 'customer', text: string, at: number, interrupted = false, about?: Pick<TranscriptTurn, 'grounding' | 'sources'>): TranscriptTurn {
    const turn: TranscriptTurn = {
      index: this.turns.length,
      speaker,
      text,
      atMs: Math.max(0, Math.round(at - (this.lineOpenAt ?? at))),
      ...(interrupted ? { interrupted: true } : {}),
      ...about,
    };
    this.turns.push(turn);
    this.d.emit('transcript:turn', turn);
    return turn;
  }

  private setState(state: AgentState): void {
    if (state === this.state) return;
    this.state = state;
    this.d.emit('agent:state', { state });
  }
}
