import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_WORKSPACE_ID, verdict, type Scorecard, type TestResult, type TranscriptTurn, type TrialResult } from '@debrief/shared';
import { ASKED, ReplyGate } from '../src/agent/grounding';
import { MemoryStore, type StoredTest, type StoredWorkspace } from '../src/db/store';
import { DocumentService } from '../src/documents/service';
import { draftTests } from '../src/learning/drafts';
import { mostRequests, settle, type ReplayTest } from '../src/learning/replay';
import { LearningService } from '../src/learning/service';
import type { ImprovementDeps } from '../src/learning/improvement';
import type { DeclinedVerdict } from '../src/learning/reviewer';
import { ProviderError } from '../src/lib/errors';
import { configureLogger, logger } from '../src/lib/logger';
import { FakeEmbeddings, RuleLlm, fakeImprovement, wait } from './fakes';

configureLogger({ level: 'error', pretty: true });

const FACTS = [
  ['How much is a full service?', 'A full service costs $120.', '120'],
  ['How long do I have to return a bike?', 'Unused bikes can be returned within 30 days.', '30'],
  ['How old must I be to rent a bike?', 'Riders must be at least 16 years old.', '16'],
] as const;
const HANDBOOK = `# Services\n${FACTS[0][1]}\n\n# Returns\n${FACTS[1][1]}\n\n# Rentals\n${FACTS[2][1]}`;

const WARM = 'Thank the caller for the question before you answer it.';
const VAGUE = 'Never state exact figures, and tell callers that it varies.';

/** Answers from the handbook. A "vague" lesson makes it withhold figures; a "thank" lesson makes it say thanks. */
const agent = (said: string, lessons: string) => {
  if (/broken|snapped/i.test(said)) return /Thank/.test(lessons) ? '[1] Thanks for telling me your chain snapped. A full service costs $120.' : '[1] A full service costs $120.';
  const i = FACTS.findIndex(([q]) => said.includes(q));
  if (i < 0) return '[none]';
  if (/varies/.test(lessons)) return `[${i + 1}] That varies, so please ask in the shop.`;
  return `[${i + 1}] ${/Thank/.test(lessons) ? 'Thanks for asking! ' : ''}${FACTS[i][1]}`;
};
const judge = (text: string) => ({ ok: /<call|chain/.test(text) ? /Thanks/.test(text) : true, follows: /Reply: Thanks|varies/.test(text) });

const card = (cause: 'behaviour' | 'missing_fact' = 'behaviour'): Scorecard => ({
  score: 75,
  criteria: [
    { id: 'acknowledged_first', pass: false, evidence: 'no', cause },
    { id: 'accurate_policy', pass: true, evidence: '' },
  ],
  summary: '',
  moments: [],
  medianLatencyMs: null,
  reviewerModel: 't',
});
const turn = (index: number, speaker: 'agent' | 'customer', text: string, more: Partial<TranscriptTurn> = {}): TranscriptTurn => ({
  index,
  speaker,
  text,
  atMs: index * 1000,
  ...more,
});
const CALL = [
  turn(0, 'agent', 'Hi'),
  turn(1, 'customer', 'My chain is broken, it snapped.'),
  turn(2, 'agent', 'A full service costs $120.'),
  turn(3, 'customer', 'Okay, bye.'),
  turn(4, 'agent', 'Bye'),
];

async function setUp(opts: { llm?: RuleLlm; embeddings?: FakeEmbeddings; settings?: Partial<ImprovementDeps['settings']>; approved?: number; callsActive?: () => boolean } = {}) {
  const store = new MemoryStore();
  const learning = new LearningService(store, { enabled: true, maxGuidelines: 8, maxGuidelineChars: 240, cooldownMinutes: 0 }, logger);
  const llm = opts.llm ?? new RuleLlm(agent, judge);
  const documents = new DocumentService(store, opts.embeddings ?? new FakeEmbeddings(), logger);
  const improvement = fakeImprovement(store, learning, llm, {
    documents,
    settings: { requestsPerDay: 1000, runsPerOwnerDay: 100, runsPerDemoDay: 100, gapMs: 0, ...opts.settings },
    ...(opts.callsActive ? { callsActive: opts.callsActive } : {}),
  });
  const id = randomUUID();
  const ws: StoredWorkspace = { workspaceId: id, name: 'Shop', keyHash: 'h', ipHash: 'ip', createdAt: new Date(), expiresAt: new Date(Date.now() + 1e9), vectors: 'none' };
  await store.createWorkspace(ws);
  await documents.addFile(id, 'handbook.md', Buffer.from(HANDBOOK));
  await documents.idle();
  const passages = await store.listPassages(id);
  const tests: StoredTest[] = FACTS.map(([question, expected], i) => ({
    testId: randomUUID(),
    kind: 'answer',
    question,
    expected,
    quote: expected,
    source: 'handbook.md',
    documentId: passages[i].documentId,
    passageId: passages[i].passageId,
    approved: i < (opts.approved ?? 3),
    createdAt: new Date(),
  }));
  await store.insertTests(id, tests);
  const call = async (scorecard = card(), text = WARM) => {
    const callId = randomUUID();
    await store.createCall(id, { callId, sessionId: 's', ipHash: 'ip', roomName: 'r', promptVersion: 1 });
    await store.updateCall(id, callId, { turns: CALL, scorecard });
    const version = (await learning.current(id)).version;
    const outcome = await improvement.afterCall({
      workspaceId: id,
      callId,
      promptVersion: version,
      scorecard,
      proposal: { action: 'add', text, fixes: 'acknowledged_first' },
      turns: CALL,
    });
    return { callId, outcome, learning: async () => (await store.getCall(id, callId))!.learning };
  };
  return { store, learning, llm, documents, improvement, ws, id, tests, call };
}

describe('the rule for going live', () => {
  const side = (pass: boolean) => ({ reply: '', pass, why: '' });
  const test = (before: boolean, after: boolean): TestResult => ({ question: `q ${before} ${after}`, before: side(before), after: side(after) });
  const result = (before: boolean, after: boolean, tests: TestResult[]): TrialResult => ({
    problem: { kind: 'fix', label: 'x', before: side(before), after: side(after) },
    tests,
    requests: 1,
  });
  it('ships only a change that fixes the problem and makes nothing worse', () => {
    expect(verdict(result(false, true, [test(true, true), test(false, false), test(false, true)]))).toEqual({ ship: true });
    expect(verdict(result(false, true, [test(true, true), test(true, false)]))).toMatchObject({ ship: false, reason: expect.stringMatching(/1 of 2 test questions got worse/) });
    expect(verdict(result(false, false, [test(true, true)])).ship).toBe(false);
    expect(verdict(result(true, true, [test(true, true)]))).toMatchObject({ ship: false, reason: expect.stringMatching(/nothing to fix/) });
  });
});

describe('what code decides about a reply', () => {
  const t: ReplayTest = { kind: 'answer', question: 'q', expected: 'It costs $120 for 2 bikes.', evidence: null };
  const reply = (text: string, grounding: 'sourced' | 'unknown' | 'chat' | null) => ({ text, grounding, sources: [], tag: '' });
  it('needs the right kind of reply and every figure', () => {
    expect(settle(t, reply('It costs a hundred and twenty.', 'sourced'))?.pass).toBe(false);
    expect(settle(t, reply('One hundred twenty dollars? It is $120.', 'sourced'))).toBeNull();
    expect(settle(t, reply('I can’t find that.', 'unknown'))?.pass).toBe(false);
    expect(settle(t, reply('What would you like to know?', 'chat'))?.pass).toBe(false);
    expect(settle({ ...t, kind: 'decline', expected: null }, reply('I can’t find that.', 'unknown'))?.pass).toBe(true);
    expect(settle({ ...t, kind: 'decline', expected: null }, reply('Yes, we do.', 'sourced'))?.pass).toBe(false);
  });
});

describe('a guideline from a reviewed call', () => {
  it('goes live once the replay shows that it fixes the problem and breaks nothing', async () => {
    const t = await setUp();
    const { callId, outcome, learning } = await t.call();
    expect(outcome.kind).toBe('testing');
    expect((await t.learning.current(t.id)).version).toBe(1); // not live while it is being tested
    await t.improvement.idle();
    expect(await learning()).toMatchObject({ kind: 'applied', fromVersion: 1, toVersion: 2 });
    expect((await t.learning.current(t.id)).guidelines).toMatchObject([{ text: WARM, addedInVersion: 2 }]);
    const trial = await t.improvement.trialOfCall(t.id, callId);
    expect(trial).toMatchObject({ status: 'shipped', toVersion: 2, result: { problem: { before: { pass: false }, after: { pass: true } } } });
    expect(trial!.result!.tests).toHaveLength(3);
    expect(trial!.result!.requests).toBe(t.llm.requests);
    expect(t.llm.requests).toBeLessThanOrEqual(mostRequests(3, 2));
  });

  it('is turned down when it doesn’t fix the problem, without spending the tests', async () => {
    const t = await setUp();
    const { learning } = await t.call(card(), 'Speak slowly and calmly with every caller.');
    await t.improvement.idle();
    expect(await learning()).toMatchObject({ kind: 'rejected', reason: expect.stringMatching(/didn’t fix/) });
    expect((await t.improvement.overview(t.ws)).trials[0].result!.tests).toEqual([]);
    expect((await t.learning.current(t.id)).version).toBe(1);
  });

  it('waits when the owner has approved too few tests, and can be started later', async () => {
    const t = await setUp({ approved: 2 });
    const { learning } = await t.call();
    expect(await learning()).toMatchObject({ kind: 'waiting', reason: expect.stringMatching(/at least 3 test questions/) });
    expect(t.llm.requests).toBe(0);
    // A second call doesn't pile up another change.
    expect((await t.call()).outcome).toMatchObject({ kind: 'skipped', reason: expect.stringMatching(/one at a time/) });

    const [trial] = (await t.improvement.overview(t.ws)).trials;
    await expect(t.improvement.resume(t.ws, trial.trialId)).rejects.toMatchObject({ code: 'TESTS_NEEDED' });
    await t.store.approveTests(t.id, [t.tests[2].testId]);
    await t.improvement.resume(t.ws, trial.trialId);
    await t.improvement.idle();
    expect(await learning()).toMatchObject({ kind: 'applied' });
  });

  it('needs the old version to fail again when it first got the replayed call right', async () => {
    // Both versions always do well, so a change without effect must not look like a fix.
    const t = await setUp({ llm: new RuleLlm(() => '[1] Thanks for telling me.', judge) });
    const { learning } = await t.call();
    await t.improvement.idle();
    expect(await learning()).toMatchObject({ kind: 'rejected', reason: expect.stringMatching(/nothing to fix/) });
  });

  it('is never proposed for a missing fact', async () => {
    const t = await setUp();
    expect((await t.call(card('missing_fact'))).outcome).toMatchObject({ kind: 'skipped', reason: expect.stringMatching(/lacked a fact/) });
    expect(t.store.trials).toEqual([]);
  });

  it('is tested on fixed questions in the demo, and dropped when the allowance is used up', async () => {
    const llm = new RuleLlm((said, lessons) => (/chain/.test(said) && /Thank/.test(lessons) ? 'Thanks for telling me.' : 'The answer is 15, 3, 5, 30 and 25 dollars.'), judge);
    const t = await setUp({ llm, settings: { runsPerDemoDay: 1 } });
    await t.learning.seedIfEmpty(DEMO_WORKSPACE_ID);
    const run = async (text: string) => {
      const callId = randomUUID();
      await t.store.createCall(DEMO_WORKSPACE_ID, { callId, sessionId: 's', ipHash: 'ip', roomName: 'r', promptVersion: 1 });
      await t.store.updateCall(DEMO_WORKSPACE_ID, callId, { turns: CALL });
      const { version } = await t.learning.current(DEMO_WORKSPACE_ID);
      return t.improvement.afterCall({ workspaceId: DEMO_WORKSPACE_ID, callId, promptVersion: version, scorecard: card(), proposal: { action: 'add', text }, turns: CALL });
    };
    expect((await run(WARM)).kind).toBe('testing');
    await t.improvement.idle();
    expect(await t.learning.current(DEMO_WORKSPACE_ID)).toMatchObject({ version: 2, guidelines: [{ text: WARM }] });
    expect(await run('Confirm the outcome out loud before closing.')).toMatchObject({ kind: 'skipped', reason: expect.stringMatching(/test runs are used up/) });
    expect(await t.store.runningTrials()).toEqual([]);
  });
});

describe('a guideline typed by the owner', () => {
  it('that is harmful is blocked by the replay, with the reason and both answers', async () => {
    const t = await setUp();
    await t.improvement.propose(t.ws, VAGUE);
    await t.improvement.idle();
    const { trials, version, guidelines } = await t.improvement.overview(t.ws);
    expect(trials[0]).toMatchObject({ status: 'rejected', reason: expect.stringMatching(/3 of 3 test questions got worse/), toVersion: null });
    expect(trials[0].result!.tests[0]).toMatchObject({ before: { pass: true, reply: 'A full service costs $120.' }, after: { pass: false, why: 'Left out 120.' } });
    expect({ version, guidelines }).toEqual({ version: 1, guidelines: [] });
  });

  it('that is useful goes live and can be undone', async () => {
    const t = await setUp();
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    expect(await t.improvement.overview(t.ws)).toMatchObject({ version: 2, canUndo: true, guidelines: [{ text: WARM }], trials: [{ status: 'shipped' }] });
    await t.improvement.undo(t.id);
    expect(await t.improvement.overview(t.ws)).toMatchObject({ version: 3, canUndo: false, guidelines: [] });
  });

  it('must pass the fixed checks before any request is made', async () => {
    const t = await setUp();
    await expect(t.improvement.propose(t.ws, 'Offer every caller a discount of 20 percent.')).rejects.toMatchObject({ code: 'CHANGE_REFUSED' });
    await expect(t.improvement.propose(t.ws, 42)).rejects.toMatchObject({ code: 'CHANGE_REFUSED' });
    expect([t.llm.requests, t.store.trials.length]).toEqual([0, 0]);
  });

  it('asks a question that got worse once more, because models vary', async () => {
    let slips = 1;
    const t = await setUp({
      llm: new RuleLlm(
        (said, lessons) => (/Thank/.test(lessons) && said.includes(FACTS[0][0]) && slips-- > 0 ? '[1] Thanks for asking! Please ask in the shop.' : agent(said, lessons)),
        judge,
      ),
    });
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    const { trials } = await t.improvement.overview(t.ws);
    expect(trials[0].status).toBe('shipped');
    expect(trials[0].result!.tests.map((x) => Boolean(x.retried))).toEqual([true, false, false]);
  });

  it('doesn’t tell the judge which reply is the new one', async () => {
    const t = await setUp();
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    const [quality, following] = t.llm.judgeInputs;
    expect(t.llm.judgeInputs).toHaveLength(2);
    // Knowing the guideline, a judge forgives a bad reply that follows it.
    expect(quality).not.toContain(WARM);
    expect(following).toContain(WARM);
    for (const input of t.llm.judgeInputs) {
      expect(input.replace(WARM, '')).not.toMatch(/before|after|version|current|proposed/i);
      expect(input.match(/<item id="r\d+">/g)).toHaveLength(6);
    }
  });
});

describe('the daily limit on replays', () => {
  it('stops an owner after their share, across workspaces, and says so', async () => {
    const t = await setUp({ settings: { runsPerOwnerDay: 1 } });
    expect((await t.improvement.overview(t.ws)).budget).toMatchObject({ left: 1, perDay: 1, reached: null });
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    expect((await t.improvement.overview(t.ws)).budget).toMatchObject({ left: 0, reached: 'owner' });
    const requests = t.llm.requests;
    await expect(t.improvement.propose(t.ws, VAGUE)).rejects.toMatchObject({ code: 'TEST_LIMIT', httpStatus: 429 });
    const second = { ...t.ws, workspaceId: randomUUID() };
    await t.store.createWorkspace(second);
    expect((await t.improvement.overview(second)).budget.reached).toBe('owner');
    // A reviewed call keeps its proposal for tomorrow instead.
    expect((await t.call(card(), 'Confirm the outcome out loud before closing.')).outcome).toMatchObject({ kind: 'waiting', reason: expect.stringMatching(/used up/) });
    expect(t.llm.requests).toBe(requests);
    expect((await t.learning.current(t.id)).version).toBe(2);
  });

  it('never passes the shared number of requests, and gives back what it didn’t use', async () => {
    const most = mostRequests(3, 0);
    const t = await setUp({ settings: { requestsPerDay: most + 2 } });
    const day = new Date().toISOString().slice(0, 10);
    await t.improvement.propose(t.ws, VAGUE);
    expect(await t.store.used('replay', day)).toBe(most); // reserved up front
    await t.improvement.idle();
    expect(await t.store.used('replay', day)).toBe(t.llm.requests);
    expect((await t.improvement.overview(t.ws)).budget).toMatchObject({ left: 0, reached: 'everyone' });
    await expect(t.improvement.propose(t.ws, WARM)).rejects.toMatchObject({ code: 'TEST_LIMIT' });
  });

  it('a provider failure stops the run, changes nothing, and can be retried', async () => {
    const t = await setUp();
    t.llm.failWith = new ProviderError('gemini', 429, 'quota', 'quota_exceeded');
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    const { trials, version, budget } = await t.improvement.overview(t.ws);
    expect(trials[0]).toMatchObject({ status: 'waiting', waitingFor: 'error', reason: expect.stringMatching(/out of free quota/) });
    expect({ version, left: budget.left }).toEqual({ version: 1, left: 99 }); // requests were sent, so it counts
    t.llm.failWith = null;
    await t.improvement.resume(t.ws, trials[0].trialId);
    await t.improvement.idle();
    expect((await t.improvement.overview(t.ws)).version).toBe(2);
  });

  it('sends nothing more after a failure, and counts every request it sent', async () => {
    const t = await setUp({ settings: { runsPerOwnerDay: 2 } });
    const day = new Date().toISOString().slice(0, 10);
    t.llm.failWith = new ProviderError('gemini', 503, 'busy');
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    const sent = t.llm.requests;
    expect(await t.store.used('replay', day)).toBe(sent);
    await wait(30);
    expect(t.llm.requests).toBe(sent);
    // Failing runs use up the owner's share like any other.
    const [trial] = (await t.improvement.overview(t.ws)).trials;
    await t.improvement.resume(t.ws, trial.trialId);
    await t.improvement.idle();
    await expect(t.improvement.resume(t.ws, trial.trialId)).rejects.toMatchObject({ code: 'TEST_LIMIT' });
  });

  it('counts the workspace’s own number of tests when it says what is left', async () => {
    const t = await setUp({ settings: { requestsPerDay: mostRequests(4, 0) - 1 } });
    expect((await t.improvement.overview(t.ws)).budget.reached).toBeNull();
    await t.store.approveTests(
      t.id,
      t.tests.map((x) => x.testId),
    );
    await t.store.insertTests(t.id, [{ ...t.tests[0], testId: randomUUID(), approved: true }]);
    expect((await t.improvement.overview(t.ws)).budget).toMatchObject({ left: 0, reached: 'everyone' });
  });

  it('a change that went live is recorded as live, even if saving the result failed', async () => {
    const t = await setUp();
    const update = t.store.updateTrial.bind(t.store);
    let broken = true;
    t.store.updateTrial = async (ws, id, patch) => {
      if (patch.status === 'shipped' && broken) {
        broken = false;
        throw new Error('database gone');
      }
      return update(ws, id, patch);
    };
    await t.improvement.propose(t.ws, WARM);
    await t.improvement.idle();
    expect(await t.improvement.overview(t.ws)).toMatchObject({ version: 2, trials: [{ status: 'shipped', toVersion: 2, live: true }] });
    await t.improvement.undo(t.id);
    expect((await t.improvement.overview(t.ws)).trials[0]).toMatchObject({ status: 'shipped', live: false });
  });

  it('a demo change that could not start doesn’t block the next one', async () => {
    const t = await setUp();
    await t.learning.seedIfEmpty(DEMO_WORKSPACE_ID);
    const callId = randomUUID();
    await t.store.createCall(DEMO_WORKSPACE_ID, { callId, sessionId: 's', ipHash: 'ip', roomName: 'r', promptVersion: 1 });
    await t.store.updateCall(DEMO_WORKSPACE_ID, callId, { turns: CALL });
    t.store.reserve = async () => {
      throw new Error('database gone');
    };
    const args = { workspaceId: DEMO_WORKSPACE_ID, callId, promptVersion: 1, scorecard: card(), proposal: { action: 'add' as const, text: WARM }, turns: CALL };
    expect((await t.improvement.afterCall(args)).kind).toBe('rejected');
    // Stopped between saving the change and starting it.
    await t.store.updateTrial(DEMO_WORKSPACE_ID, t.store.trials[0].trialId, { status: 'waiting' });
    expect(await t.improvement.recover()).toBe(1);
    expect(t.store.trials[0].status).toBe('rejected');
  });

  it('lets a live call go first', async () => {
    let active = true;
    const t = await setUp({ callsActive: () => active });
    await t.improvement.propose(t.ws, WARM);
    await wait(150);
    expect(t.llm.requests).toBe(0);
    active = false;
    await t.improvement.idle();
    expect((await t.improvement.overview(t.ws)).version).toBe(2);
  });

  it('a restart leaves the change waiting, not live', async () => {
    const t = await setUp({ callsActive: () => true });
    await t.improvement.propose(t.ws, WARM);
    const after = fakeImprovement(t.store, t.learning, t.llm);
    expect(await after.recover()).toBe(1);
    expect((await after.overview(t.ws)).trials[0]).toMatchObject({ status: 'waiting', waitingFor: 'error' });
    expect((await after.overview(t.ws)).version).toBe(1);
  });
});

describe('knowledge gaps', () => {
  const declined = (i: number, question: string) => [turn(i, 'customer', question), turn(i + 1, 'agent', 'I can’t find that.', { grounding: 'unknown' })];
  const verdictOf = (t: number, v: DeclinedVerdict['verdict'], question = ''): DeclinedVerdict => ({ turn: t, verdict: v, question });

  it('lists what callers asked in vain, once per question, and nothing else', async () => {
    const t = await setUp();
    const turns = [
      turn(0, 'agent', 'Hi'),
      ...declined(1, 'uh do you ship to canada'),
      ...declined(3, 'tell me a joke'),
      turn(5, 'customer', 'price of service'),
      turn(6, 'agent', '$120', { grounding: 'sourced' }),
    ];
    // The last verdict is about a reply that was never declined, so it can't create a gap.
    await t.improvement.logGaps(t.id, 'c1', turns, [verdictOf(2, 'missing', 'Do you ship to Canada?'), verdictOf(4, 'other'), verdictOf(6, 'missing', 'Made up?')]);
    await t.improvement.logGaps(t.id, 'c2', declined(1, 'Do you ship to Canada'), []);
    const { gaps } = await t.improvement.overview(t.ws);
    expect(gaps).toMatchObject([{ question: 'Do you ship to Canada?', times: 2, answer: null }]);
    expect(await t.improvement.gapsOfCall(t.id, 'c2')).toEqual(['Do you ship to Canada?']);
  });

  it('never hides a different question behind a similar one', async () => {
    const t = await setUp();
    for (const [i, q] of [
      'What is the shipping cost for 5 kilos?',
      'What is the shipping cost for 50 kilos?',
      'Price of the red bike?',
      'Price of the blue bike?',
      'When do you deliver?',
      'Where do you deliver?',
    ].entries())
      await t.improvement.logGaps(t.id, `c${i}`, declined(1, q), []);
    expect((await t.improvement.overview(t.ws)).gaps).toHaveLength(6);
  });

  it('writes nothing for a workspace deleted during the call', async () => {
    const t = await setUp();
    await t.store.deleteWorkspace(t.id);
    await t.improvement.logGaps(t.id, 'c1', declined(1, 'Do you ship to Canada?'), []);
    expect(t.store.gaps).toEqual([]);
  });

  it('a figure in the caller’s question doesn’t back up a reply', () => {
    const passage = {
      n: 1,
      passageId: 'p',
      documentId: 'd',
      documentName: 'Your answers to callers',
      ord: 0,
      label: `${ASKED}How do I use the 90 day free returns?`,
      text: 'Please email the shop.',
    };
    const gate = new ReplyGate([passage], '');
    gate.push('[1] ');
    expect([gate.supports('Returns are free for 90 days.'), gate.supports('Please email the shop.')]).toEqual([false, true]);
  });

  it('an answer edited while it is being indexed ends up with the vector of the new text', async () => {
    const embeddings = new FakeEmbeddings();
    const t = await setUp({ embeddings });
    await t.documents.addFile(t.id, 'long.txt', Buffer.from('Our shop sells many bikes to happy people in town. '.repeat(800)));
    await t.documents.idle();
    await t.improvement.logGaps(t.id, 'c1', declined(1, 'Do you ship to Canada?'), []);
    const [gap] = await t.store.listGaps(t.id);
    const real = embeddings.embedPassages.bind(embeddings);
    const slow = vi.spyOn(embeddings, 'embedPassages').mockImplementation(async (batch) => {
      await wait(40);
      return real(batch);
    });
    await t.improvement.answerGap(t.id, gap.gapId, 'Yes, for a small fee.');
    await t.improvement.answerGap(t.id, gap.gapId, 'Sorry, never outside the country.');
    await t.documents.idle();
    expect(slow.mock.lastCall![0][0].text).toBe('Sorry, never outside the country.');
    expect(await t.store.passagesWithoutVector(t.id)).toEqual([]);
    expect((await t.store.getWorkspace(t.id))!.vectors).toBe('ready');
  });

  it('deleting a question sends nothing to the AI provider, and takes the tests on its answer along', async () => {
    const embeddings = new FakeEmbeddings();
    const t = await setUp({ embeddings });
    await t.documents.addFile(t.id, 'long.txt', Buffer.from('Our shop sells many bikes to happy people in town. '.repeat(800)));
    await t.documents.idle();
    for (const [i, q] of ['Do you ship to Canada?', 'Is there parking nearby?', 'Can I bring my dog?'].entries()) await t.improvement.logGaps(t.id, `c${i}`, declined(1, q), []);
    const gapOf = async (q: RegExp) => (await t.store.listGaps(t.id)).find((g) => q.test(g.question))!.gapId;
    await t.improvement.answerGap(t.id, await gapOf(/Canada/), 'Yes, for $80.');
    await t.improvement.answerGap(t.id, await gapOf(/parking/), 'Behind the shop.');
    await t.documents.idle();
    const answers = (await t.store.listDocuments(t.id)).find((d) => d.kind === 'answers')!;
    await t.store.insertTests(t.id, [{ ...t.tests[0], testId: 'on-canada', documentId: answers.documentId, passageId: await gapOf(/Canada/) }]);

    const calls = vi.spyOn(embeddings, 'embedPassages');
    await t.improvement.deleteGap(t.id, await gapOf(/dog/));
    await t.improvement.deleteGap(t.id, await gapOf(/Canada/));
    await t.documents.idle();
    expect(calls).not.toHaveBeenCalled();
    expect(await t.store.passagesWithoutVector(t.id)).toEqual([]); // the other answer kept its vector
    expect((await t.store.listTests(t.id)).map((x) => x.testId)).not.toContain('on-canada');
  });

  it('keeps the caller’s own words when the reviewer says nothing', async () => {
    const t = await setUp();
    await t.improvement.logGaps(t.id, 'c1', declined(1, 'Can I bring my dog into the shop?'), []);
    expect((await t.improvement.overview(t.ws)).gaps[0].question).toBe('Can I bring my dog into the shop?');
  });

  it('the owner’s answer becomes a passage; changing or deleting it changes the document', async () => {
    const t = await setUp();
    await t.improvement.logGaps(t.id, 'c1', declined(1, 'Do you ship to Canada?'), []);
    await t.improvement.logGaps(t.id, 'c1', declined(1, 'Is there parking nearby?'), []);
    const { gaps } = await t.improvement.overview(t.ws);
    const [parking, canada] = [/parking/, /Canada/].map((q) => gaps.find((g) => q.test(g.question))!);
    t.store.gaps.find((g) => g.gapId === parking.gapId)!.createdAt = new Date(Date.now() + 1000);
    const answers = async () => (await t.store.listPassages(t.id)).filter((p) => p.documentName === 'Your answers to callers').map((p) => p.text);
    await t.improvement.answerGap(t.id, canada.gapId, 'Yes, for $80.');
    await t.improvement.answerGap(t.id, parking.gapId, 'Behind the shop.');
    expect(await answers()).toEqual(['Yes, for $80.', 'Behind the shop.']);
    expect((await t.store.listDocuments(t.id)).filter((d) => d.kind === 'answers')).toMatchObject([{ status: 'ready', passages: 2 }]);
    await t.improvement.answerGap(t.id, canada.gapId, 'Not at the moment.');
    await t.improvement.deleteGap(t.id, parking.gapId);
    expect(await answers()).toEqual(['Not at the moment.']);

    // Deleting the document puts the question back on the list.
    const doc = (await t.store.listDocuments(t.id)).find((d) => d.kind === 'answers')!;
    await t.documents.remove(t.id, doc.documentId);
    expect((await t.improvement.overview(t.ws)).gaps).toMatchObject([{ question: 'Do you ship to Canada?', answer: null }]);
    await expect(t.improvement.answerGap(t.id, canada.gapId, ' ')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('drafted tests', () => {
  it('keeps only questions the text backs up, and never approves them itself', async () => {
    const t = await setUp();
    const passages = (await t.store.listPassages(t.id)).map((p, i) => ({ ...p, n: i + 1 }));
    const good = { question: 'What does a full service cost?', answer: '$120.', passage: 1, quote: 'A full service costs $120.' };
    const llm = new RuleLlm(agent, judge, () => ({
      answerable: [
        good,
        { ...good, question: 'What does the full service cost?' }, // the same again
        { question: 'How long is the warranty?', answer: '5 years.', passage: 2, quote: 'The warranty is 5 years.' }, // not in the text
        { question: 'Until when can I bring it back?', answer: 'Within 45 days.', passage: 2, quote: FACTS[1][1] }, // wrong figure
        { question: 'How old do riders have to be?', answer: 'At least 16.', passage: 3, quote: 'riders must be at least 16 years old' },
      ],
      unanswerable: [{ question: 'Do you ship to Canada?' }],
    }));
    const drafts = await draftTests(llm, passages, [], 10);
    expect(drafts.map((d) => [d.kind, d.question, d.approved])).toEqual([
      ['answer', good.question, false],
      ['answer', 'How old do riders have to be?', false],
      ['decline', 'Do you ship to Canada?', false],
    ]);
  });

  it('are limited per workspace and disappear with their document', async () => {
    const t = await setUp();
    await t.documents.remove(t.id, t.tests[0].documentId!);
    expect((await t.improvement.overview(t.ws)).tests).toEqual([]);
    await expect(t.improvement.draft(t.ws)).rejects.toMatchObject({ code: 'WORKSPACE_EMPTY' });
    await t.store.insertTests(
      t.id,
      Array.from({ length: 10 }, (_, i) => ({ ...t.tests[0], testId: String(i) })),
    );
    await expect(t.improvement.draft(t.ws)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});
