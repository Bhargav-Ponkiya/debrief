import { describe, expect, it } from 'vitest';
import type { ServerToClientEvents } from '@debrief/shared';
import { CallSession } from '../src/agent/session';
import { MemoryStore } from '../src/db/store';
import { LearningService } from '../src/learning/service';
import { configureLogger, logger } from '../src/lib/logger';
import { ProviderError } from '../src/lib/errors';
import { FakeLlm, FakeMedia, FakeStt, FakeTts, RATE, until, wait } from './fakes';

configureLogger({ level: 'error', pretty: true });

async function setup(opts: { maxCallSeconds?: number } = {}) {
  const store = new MemoryStore();
  const learning = new LearningService(store, { enabled: true, maxGuidelines: 8, maxGuidelineChars: 240, cooldownMinutes: 0 }, logger);
  await learning.seedIfEmpty();
  await store.createCall({ callId: 'call-1', sessionId: 's', ipHash: 'h', roomName: 'r', promptVersion: 1 });
  const stt = new FakeStt();
  const tts = new FakeTts();
  const media = new FakeMedia();
  const llm = new FakeLlm();
  const events: Array<[string, unknown]> = [];
  let closed = false;
  const session = new CallSession(
    'call-1',
    1,
    { maxCallSeconds: opts.maxCallSeconds ?? 120, idleSeconds: 60, maxGuidelines: 8, maxGuidelineChars: 240 },
    {
      stt,
      tts,
      media,
      llm,
      store,
      learning,
      log: logger,
      emit: ((e: keyof ServerToClientEvents, p?: unknown) => events.push([e, p])) as never,
      onClosed: () => (closed = true),
      ttsSampleRate: RATE,
      greetingCache: new Map(),
      voice: 'v',
    },
  );
  const of = (name: string) => events.filter(([e]) => e === name).map(([, p]) => p);
  const turns = () => of('transcript:turn') as Array<{ speaker: string; text: string; interrupted?: boolean }>;
  return { store, learning, stt, tts, media, llm, session, events, of, turns, isClosed: () => closed };
}

async function greeted(t: Awaited<ReturnType<typeof setup>>) {
  await t.session.start();
  t.session.markMediaReady();
  await until(() => t.turns().some((x) => x.speaker === 'agent'));
}

describe('CallSession', () => {
  it('greets as soon as the browser can hear, and records the greeting', async () => {
    const t = await setup();
    await greeted(t);
    expect(t.turns()[0].text).toMatch(/NovaTel/);
    expect(t.of('call:ready')).toHaveLength(1);
  });

  it('answers a customer turn and reports latency for it', async () => {
    const t = await setup();
    await greeted(t);
    t.llm.replies.push('I am sorry about the double charge. What is your account number?');
    t.stt.emit('end', { transcript: 'I was charged twice', lastWordEndSec: null });
    await until(() => t.turns().length >= 3);
    const metrics = t.of('turn:metrics') as Array<{ totalMs: number }>;
    expect(metrics).toHaveLength(1);
    expect(metrics[0].totalMs).toBeGreaterThanOrEqual(0);
    expect(t.turns()[2].text).toMatch(/double charge/);
  });

  it('uses the speculative reply when the final transcript matches', async () => {
    const t = await setup();
    await greeted(t);
    t.stt.emit('eager', { transcript: 'I was charged twice', lastWordEndSec: null });
    await wait(60);
    // While held, nothing has been played for this reply yet.
    const playedBefore = t.media.played;
    t.stt.emit('end', { transcript: 'I was charged twice.', lastWordEndSec: null });
    await until(() => t.turns().length >= 3);
    expect(t.media.played).toBeGreaterThan(playedBefore);
    expect((t.of('turn:metrics')[0] as { speculative: boolean }).speculative).toBe(true);
    expect(t.llm.histories).toHaveLength(1);
  });

  it('drops the speculative reply when the customer keeps talking', async () => {
    const t = await setup();
    await greeted(t);
    t.stt.emit('eager', { transcript: 'I was charged', lastWordEndSec: null });
    // Let the speculative reply reach TTS before the customer resumes.
    await until(() => t.tts.spoken.length > 1);
    t.stt.emit('resumed');
    t.stt.emit('end', { transcript: 'I was charged twice on the fifteenth', lastWordEndSec: null });
    await until(() => t.turns().length >= 3);
    expect(t.llm.histories).toHaveLength(2);
    expect(t.tts.clears).toBeGreaterThanOrEqual(1);
  });

  it('stops talking on a real interruption and keeps what was heard', async () => {
    const t = await setup();
    await greeted(t);
    t.llm.replies.push(Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ') + '.');
    t.stt.emit('end', { transcript: 'Tell me about plans', lastWordEndSec: null });
    await until(() => t.media.played > 0 && t.media.playoutEndsAt > performance.now() + 200);
    t.stt.emit('start');
    t.stt.emit('update', { transcript: 'Sorry, wait', lastWordEndSec: null });
    await until(() => t.turns().some((x) => x.interrupted));
    expect(t.media.stops).toBeGreaterThanOrEqual(1);
    const cut = t.turns().find((x) => x.interrupted)!;
    expect(cut.text.endsWith('…')).toBe(true);
  });

  it('ignores a backchannel and resumes the paused reply', async () => {
    const t = await setup();
    await greeted(t);
    t.llm.replies.push(Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ') + '.');
    t.stt.emit('end', { transcript: 'Tell me about plans', lastWordEndSec: null });
    await until(() => t.media.played > 0 && t.media.playoutEndsAt > performance.now() + 200);
    t.stt.emit('start');
    const turnsBefore = t.turns().length;
    t.stt.emit('end', { transcript: 'Mhmm.', lastWordEndSec: null });
    await wait(50);
    expect(t.turns().length).toBe(turnsBefore);
    expect(t.media.playoutEndsAt).toBeGreaterThan(performance.now());
  });

  it('speaks an apology and reports a quota error when the model fails', async () => {
    const t = await setup();
    await greeted(t);
    t.llm.failWith = new ProviderError('gemini', 429, 'quota', 'quota_exceeded');
    t.stt.emit('end', { transcript: 'Hello?', lastWordEndSec: null });
    await until(() => t.of('call:error').length > 0);
    const err = t.of('call:error')[0] as { code: string; fatal: boolean };
    expect(err.code).toBe('LLM_QUOTA');
    expect(err.fatal).toBe(true);
    expect(t.tts.spoken.join(' ')).toMatch(/trouble/);
  });

  it('on hang-up, saves the call, reviews it and applies one guarded global change', async () => {
    const t = await setup();
    await greeted(t);
    t.stt.emit('end', { transcript: 'I was charged twice', lastWordEndSec: null });
    await until(() => t.turns().length >= 3);
    t.stt.emit('end', { transcript: 'Account one two three four five', lastWordEndSec: null });
    await until(() => t.turns().length >= 5);
    await t.session.hangup();
    expect(t.isClosed()).toBe(true);
    const call = await t.store.getCall('call-1');
    expect(call?.status).toBe('complete');
    expect(call?.scorecard?.score).toBe(75);
    expect(call?.learning?.kind).toBe('applied');
    expect((await t.learning.current()).version).toBe(2);
    expect(t.of('review:done')).toHaveLength(1);
  });

  it('enforces the call time limit with a spoken goodbye', async () => {
    const t = await setup({ maxCallSeconds: 1 });
    await greeted(t);
    await until(() => t.isClosed(), 8000);
    expect(t.tts.spoken.join(' ')).toMatch(/time limit/);
    expect((await t.store.getCall('call-1'))?.endReason).toBe('time_limit');
  });
});
