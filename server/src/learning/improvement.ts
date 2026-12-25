/**
 * Improvement that is proven. After a reviewed call, a failure goes one of two ways:
 * - The agent lacked a fact: the question goes on the owner's list. Only the owner's own answer can fill it.
 * - The agent behaved badly: a proposed guideline becomes a trial. It goes live only if a replay shows that it
 *   fixes the problem and makes no test question worse.
 *
 * Replays run one at a time in the background, within a daily allowance that is kept in the database.
 */
import { randomUUID } from 'node:crypto';
import {
  DEMO_WORKSPACE_ID,
  ERROR_INFO,
  IMPROVE_LIMITS,
  verdict,
  type GapDto,
  type Guideline,
  type GuidelineChange,
  type ImproveDto,
  type LearningOutcome,
  type ReplayBudget,
  type Scorecard,
  type TestDto,
  type TestSide,
  type TranscriptTurn,
  type TrialResult,
  type TrialDto,
  type TrialWait,
} from '@debrief/shared';
import { loadProfile } from '../agent/profile';
import type { Store, StoredGap, StoredTest, StoredTrial, StoredWorkspace, TrialPatch } from '../db/store';
import { cleanText } from '../documents/extract';
import type { DocumentService } from '../documents/service';
import { AppError, classifyError } from '../lib/errors';
import { KeyedLock } from '../lib/locks';
import type { Logger } from '../lib/logger';
import type { EmbeddingPort } from '../providers/embeddings';
import type { LlmPort } from '../providers/gemini';
import { DEMO_TESTS } from './demoTests';
import { draftTests } from './drafts';
import { sanitizeCustomerText, type Proposal } from './guidelines';
import { MAX_LINES, mostRequests, replay, type ReplayTest } from './replay';
import type { DeclinedVerdict } from './reviewer';
import type { LearningService } from './service';

export interface ReplaySettings {
  /** Model requests a day for all replays together. */
  requestsPerDay: number;
  /** Replays a day for one owner, across all their workspaces. */
  runsPerOwnerDay: number;
  /** Replays a day for the shared demo agent. */
  runsPerDemoDay: number;
  /** Shortest time between two requests, so that a replay leaves room for live calls under the per-minute limit. */
  gapMs: number;
}

export interface ImprovementDeps {
  store: Store;
  learning: LearningService;
  documents: DocumentService;
  llm: LlmPort;
  embeddings: EmbeddingPort;
  settings: ReplaySettings;
  log: Logger;
  /** Whether a live call is using the model right now. */
  callsActive: () => boolean;
}

const EVERYONE = 'replay';
const DRAFTS_PER_OWNER_DAY = 10;
/** How long one replay lets live calls go first, in total. */
const MAX_YIELD_MS = 5 * 60_000;
const INTERRUPTED = 'The server restarted during the test run.';

const today = () => new Date().toISOString().slice(0, 10);
const midnight = () => new Date(Date.parse(today()) + 24 * 3600_000);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const customerLines = (turns: TranscriptTurn[]) => turns.filter((t) => t.speaker === 'customer').map((t) => sanitizeCustomerText(t.text));

/** Every word has to match: "when" and "where" ask different things. Listing a question twice costs a glance; merging two hides one from the owner. */
const sameQuestion = (a: string, b: string) => {
  const key = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
  return key(a) === key(b);
};

interface Reservation {
  day: string;
  owner: string;
  requests: number;
}

export class ImprovementService {
  private readonly locks = new KeyedLock();
  private readonly running = new Set<Promise<void>>();
  private nextRequestAt = 0;

  constructor(private readonly d: ImprovementDeps) {}

  // ───────────────────────────── after a call ─────────────────────────────

  /**
   * Puts the questions a call couldn't answer on the owner's list. Which replies were declined comes from the
   * call itself; the reviewer only says whether it was a real gap. Without its word, the question is kept.
   */
  logGaps(workspaceId: string, callId: string, turns: TranscriptTurn[], verdicts: DeclinedVerdict[]): Promise<void> {
    return this.locks.run(`gaps ${workspaceId}`, async () => {
      // Deleted during the call: nothing may be written for it any more.
      if (!(await this.d.store.getWorkspace(workspaceId))) return;
      const known = await this.d.store.listGaps(workspaceId);
      for (const [i, t] of turns.entries()) {
        if (t.speaker !== 'agent' || t.grounding !== 'unknown') continue;
        const v = verdicts.find((x) => x.turn === t.index);
        if (v && v.verdict !== 'missing') continue;
        const asked = turns.slice(0, i).findLast((x) => x.speaker === 'customer')?.text ?? '';
        const question = cleanText(sanitizeCustomerText(v?.question?.trim() || asked))
          .replace(/\n/g, ' ')
          .slice(0, 200);
        if (question.length < 5) continue;
        const now = new Date();
        const same = known.find((g) => sameQuestion(g.question, question));
        if (same) {
          if (same.callIds.includes(callId)) continue; // counted once per call
          Object.assign(same, { times: same.times + 1, lastAskedAt: now, callIds: [...new Set([callId, ...same.callIds])].slice(0, 20) });
          await this.d.store.updateGap(workspaceId, same.gapId, { times: same.times, lastAskedAt: now, callIds: same.callIds });
          continue;
        }
        if (known.length >= IMPROVE_LIMITS.maxGaps) return;
        const gap: StoredGap = { gapId: randomUUID(), question, callIds: [callId], times: 1, createdAt: now, lastAskedAt: now, answer: null, documentId: null };
        await this.d.store.createGap(workspaceId, gap);
        known.push(gap);
      }
    });
  }

  /** Turns a reviewed call into a trial, if there is something to improve. Saves the outcome on the call. */
  async afterCall(args: {
    workspaceId: string;
    callId: string;
    promptVersion: number;
    scorecard: Scorecard;
    proposal: Proposal;
    turns: TranscriptTurn[];
  }): Promise<LearningOutcome> {
    const { workspaceId, callId } = args;
    const save = async (learning: LearningOutcome) => {
      await this.d.store.updateCall(workspaceId, callId, { learning });
      return learning;
    };
    const found = await this.d.learning.consider(args);
    if ('kind' in found) return save(found);
    return this.locks.run(`trials ${workspaceId}`, async () => {
      if (await this.openTrial(workspaceId)) return save({ kind: 'skipped', reason: 'Another change is still waiting or being tested. Changes are tested one at a time.' });
      const trial = await this.create(workspaceId, { source: 'call', callId, goal: { criterion: found.criterion }, change: found.change });
      const started = await this.start(workspaceId, trial);
      if (started.status === 'waiting' && workspaceId === DEMO_WORKSPACE_ID) {
        // Nobody owns the demo, so nobody could start it later.
        await this.d.store.deleteTrial(workspaceId, trial.trialId);
        return save({ kind: 'skipped', reason: `A change was proposed, but not used. ${started.reason}` });
      }
      return learningOf(started);
    });
  }

  // ───────────────────────────── the owner's page ─────────────────────────────

  async overview(ws: StoredWorkspace): Promise<ImproveDto> {
    const { store, learning } = this.d;
    const [gaps, tests, trials, version, budget] = await Promise.all([
      store.listGaps(ws.workspaceId),
      store.listTests(ws.workspaceId),
      store.listTrials(ws.workspaceId, 20),
      learning.current(ws.workspaceId),
      this.budget(ws),
    ]);
    return {
      gaps: gaps.map(toGapDto),
      tests: tests.map(toTestDto),
      trials: trials.map((t) => ({ ...toTrialDto(t), live: t.status === 'shipped' && isLive(t.change, version.guidelines) })),
      version: version.version,
      guidelines: version.guidelines,
      canUndo: version.kind === 'learned',
      budget,
    };
  }

  private async budget(ws: StoredWorkspace): Promise<ReplayBudget> {
    const { settings, store } = this.d;
    const day = today();
    const [mine, all, tests, trials] = await Promise.all([
      store.used(ownerKey(ws), day),
      store.used(EVERYONE, day),
      store.listTests(ws.workspaceId),
      store.listTrials(ws.workspaceId, 20),
    ]);
    const approved = Math.max(IMPROVE_LIMITS.minTests, tests.filter((t) => t.approved).length);
    const lines = trials.some((t) => t.status === 'waiting' && t.goal) ? MAX_LINES : 0;
    const left = Math.max(0, settings.runsPerOwnerDay - mine);
    // What the next run of this workspace would have to reserve.
    const everyone = all + mostRequests(approved, lines) > settings.requestsPerDay;
    return { left: everyone ? 0 : left, perDay: settings.runsPerOwnerDay, reached: everyone ? 'everyone' : left === 0 ? 'owner' : null, resetsAt: midnight().toISOString() };
  }

  /** The owner's answer becomes part of a document, which is the only way a missing fact gets in. */
  async answerGap(workspaceId: string, gapId: string, raw: unknown): Promise<GapDto> {
    const answer = typeof raw === 'string' ? cleanText(raw) : '';
    if (answer.length < 2 || answer.length > IMPROVE_LIMITS.maxAnswerChars)
      throw new AppError('INVALID_REQUEST', `an answer of 2 to ${IMPROVE_LIMITS.maxAnswerChars} characters is required`, 400);
    return this.locks.run(`gaps ${workspaceId}`, async () => {
      const gap = (await this.d.store.listGaps(workspaceId)).find((g) => g.gapId === gapId);
      if (!gap) throw new AppError('INVALID_REQUEST', 'no such question', 404);
      await this.d.store.updateGap(workspaceId, gapId, { answer });
      try {
        await this.d.documents.syncAnswers(workspaceId, { embed: true });
      } catch (err) {
        await this.d.store.updateGap(workspaceId, gapId, { answer: gap.answer });
        throw err;
      }
      return toGapDto({ ...gap, answer });
    });
  }

  deleteGap(workspaceId: string, gapId: string): Promise<boolean> {
    return this.locks.run(`gaps ${workspaceId}`, async () => {
      const gap = (await this.d.store.listGaps(workspaceId)).find((g) => g.gapId === gapId);
      if (!gap || !(await this.d.store.deleteGap(workspaceId, gapId))) return false;
      if (gap.answer !== null) await this.d.documents.syncAnswers(workspaceId, { embed: false });
      return true;
    });
  }

  draft(ws: StoredWorkspace): Promise<TestDto[]> {
    return this.locks.run(`tests ${ws.workspaceId}`, async () => {
      const { store, settings } = this.d;
      const existing = await store.listTests(ws.workspaceId);
      const room = IMPROVE_LIMITS.maxTests - existing.length;
      if (room <= 0) throw new AppError('INVALID_REQUEST', 'the list of tests is full', 409);
      const profile = await loadProfile(store, this.d.embeddings, this.d.log, ws);
      const day = today();
      if (!(await store.reserve(`drafts ${ws.ipHash}`, day, 1, DRAFTS_PER_OWNER_DAY)) || !(await store.reserve(EVERYONE, day, 1, settings.requestsPerDay))) throw limitReached();
      const tests = await draftTests(
        this.d.llm,
        profile.knowledge!.passages,
        existing.map((t) => t.question),
        room,
      );
      // The documents may be gone by now, and a test without its document would be left behind for good.
      const documents = new Set((await store.listDocuments(ws.workspaceId)).map((x) => x.documentId));
      const kept = tests.filter((t) => !t.documentId || documents.has(t.documentId));
      if (documents.size) await store.insertTests(ws.workspaceId, kept);
      return kept.map(toTestDto);
    });
  }

  /** A guideline typed by the owner. It passes the same fixed checks and the same replay as the reviewer's. */
  propose(ws: StoredWorkspace, raw: unknown): Promise<TrialDto> {
    const { workspaceId } = ws;
    return this.locks.run(`trials ${workspaceId}`, async () => {
      if (await this.openTrial(workspaceId)) throw new AppError('CHANGE_PENDING', undefined, 409);
      const checked = await this.d.learning.checkOwn(workspaceId, typeof raw === 'string' ? cleanText(raw).replace(/\n/g, ' ') : '');
      if (!checked.ok) throw new AppError('CHANGE_REFUSED', checked.reason, 422);
      if ((await this.testsOf(workspaceId)).length < IMPROVE_LIMITS.minTests) throw new AppError('TESTS_NEEDED', undefined, 409);
      if ((await this.budget(ws)).reached) throw limitReached();
      const trial = await this.create(workspaceId, { source: 'owner', callId: null, goal: null, change: checked.change });
      return toTrialDto(await this.start(workspaceId, trial));
    });
  }

  /** Starts a trial that had to wait. */
  resume(ws: StoredWorkspace, trialId: string): Promise<TrialDto> {
    const { workspaceId } = ws;
    return this.locks.run(`trials ${workspaceId}`, async () => {
      const trial = await this.d.store.getTrial(workspaceId, trialId);
      if (trial?.status !== 'waiting') throw new AppError('INVALID_REQUEST', 'no such waiting change', 404);
      if ((await this.testsOf(workspaceId)).length < IMPROVE_LIMITS.minTests) throw new AppError('TESTS_NEEDED', undefined, 409);
      if ((await this.budget(ws)).reached) throw limitReached();
      return toTrialDto(await this.start(workspaceId, trial));
    });
  }

  discard(workspaceId: string, trialId: string): Promise<void> {
    return this.locks.run(`trials ${workspaceId}`, async () => {
      const trial = await this.d.store.getTrial(workspaceId, trialId);
      if (trial?.status !== 'waiting') throw new AppError('INVALID_REQUEST', 'no such waiting change', 404);
      await this.settle(workspaceId, trial, { status: 'rejected', waitingFor: null, reason: 'You discarded it before it was tested.' });
    });
  }

  /** Goes back to the guidelines from before the newest change. */
  undo(workspaceId: string): Promise<void> {
    return this.locks.run(`trials ${workspaceId}`, async () => {
      const latest = await this.d.learning.current(workspaceId);
      if (latest.kind !== 'learned' || latest.parentVersion === null) throw new AppError('INVALID_REQUEST', 'there is no change to undo', 409);
      await this.d.learning.manualRollback(workspaceId, latest.parentVersion);
    });
  }

  // ───────────────────────────── trials ─────────────────────────────

  private async openTrial(workspaceId: string): Promise<boolean> {
    return (await this.d.store.listTrials(workspaceId, 20)).some((t) => t.status === 'waiting' || t.status === 'running');
  }

  private async create(workspaceId: string, t: Pick<StoredTrial, 'source' | 'callId' | 'goal' | 'change'>): Promise<StoredTrial> {
    const trial: StoredTrial = {
      ...t,
      trialId: randomUUID(),
      status: 'waiting',
      waitingFor: null,
      reason: null,
      progress: null,
      result: null,
      toVersion: null,
      createdAt: new Date(),
    };
    await this.d.store.createTrial(workspaceId, trial);
    return trial;
  }

  /** Saves where a trial stands, and the same on the call that led to it. */
  private async settle(workspaceId: string, trial: StoredTrial, patch: TrialPatch): Promise<StoredTrial> {
    const next = { ...trial, ...patch };
    await this.d.store.updateTrial(workspaceId, trial.trialId, patch);
    if (trial.callId) await this.d.store.updateCall(workspaceId, trial.callId, { learning: learningOf(next) });
    return next;
  }

  private wait(workspaceId: string, trial: StoredTrial, waitingFor: TrialWait, reason: string): Promise<StoredTrial> {
    return this.settle(workspaceId, trial, { status: 'waiting', waitingFor, reason, progress: null });
  }

  private async testsOf(workspaceId: string): Promise<ReplayTest[]> {
    if (workspaceId === DEMO_WORKSPACE_ID) return DEMO_TESTS;
    const tests = (await this.d.store.listTests(workspaceId)).filter((t) => t.approved);
    const ids = tests.flatMap((t) => (t.passageId ? [t.passageId] : []));
    const texts = new Map((ids.length ? await this.d.store.listPassages(workspaceId, ids) : []).map((p) => [p.passageId, p.text]));
    return tests.map((t) => ({ kind: t.kind, question: t.question, expected: t.expected, evidence: (t.passageId && texts.get(t.passageId)) ?? t.quote }));
  }

  private async linesOf(workspaceId: string, trial: StoredTrial): Promise<string[]> {
    const call = trial.callId ? await this.d.store.getCall(workspaceId, trial.callId) : null;
    return customerLines(call?.turns ?? []).slice(0, MAX_LINES);
  }

  /** Reserves the allowance and queues the replay, or leaves the trial waiting and says why. */
  private async start(workspaceId: string, trial: StoredTrial): Promise<StoredTrial> {
    try {
      return await this.begin(workspaceId, trial);
    } catch (err) {
      this.d.log.warn('replay could not start', { workspaceId, trialId: trial.trialId, err });
      return this.giveUp(workspaceId, trial, 'The test run could not start.');
    }
  }

  private async begin(workspaceId: string, trial: StoredTrial): Promise<StoredTrial> {
    const { store, settings } = this.d;
    const tests = await this.testsOf(workspaceId);
    if (tests.length < IMPROVE_LIMITS.minTests)
      return this.wait(workspaceId, trial, 'tests', `It has to pass at least ${IMPROVE_LIMITS.minTests} test questions you approved first.`);
    const lines = trial.goal ? await this.linesOf(workspaceId, trial) : [];
    if (trial.goal && !lines.length)
      return this.settle(workspaceId, trial, { status: 'rejected', waitingFor: null, reason: 'The call it came from is no longer stored, so there was nothing to test it on.' });

    const ws = workspaceId === DEMO_WORKSPACE_ID ? null : await store.getWorkspace(workspaceId);
    const mine = { day: today(), owner: ws ? ownerKey(ws) : `${EVERYONE} ${DEMO_WORKSPACE_ID}`, requests: mostRequests(tests.length, lines.length) };
    const limit = 'Today’s test runs are used up, and a change goes live only after a test run.';
    if (!(await store.reserve(mine.owner, mine.day, 1, ws ? settings.runsPerOwnerDay : settings.runsPerDemoDay))) return this.wait(workspaceId, trial, 'limit', limit);
    if (!(await store.reserve(EVERYONE, mine.day, mine.requests, settings.requestsPerDay))) {
      await store.release(mine.owner, mine.day, 1);
      return this.wait(workspaceId, trial, 'limit', limit);
    }
    const running = await this.settle(workspaceId, trial, {
      status: 'running',
      waitingFor: null,
      reason: null,
      result: null,
      progress: { done: 0, total: mine.requests - SPARE_SHOWN },
    }).catch(async (err: unknown) => {
      await Promise.all([store.release(mine.owner, mine.day, 1), store.release(EVERYONE, mine.day, mine.requests)]);
      throw err;
    });
    // One replay at a time for the whole server.
    const job = this.locks
      .run('replay', () => this.run(workspaceId, running, tests, lines, mine))
      .catch((err: unknown) => this.d.log.error('replay could not be recorded', { err }))
      .finally(() => this.running.delete(job));
    this.running.add(job);
    return running;
  }

  private async run(workspaceId: string, trial: StoredTrial, tests: ReplayTest[], lines: string[], reserved: Reservation): Promise<void> {
    const { store, learning, llm } = this.d;
    const log = this.d.log.child({ workspaceId, trialId: trial.trialId });
    const started = Date.now();
    let spent = 0;
    let yieldLeft = MAX_YIELD_MS;
    let result: TrialResult | null = null;
    const spend = async (cancelled: () => boolean) => {
      // Callers come first: they would hear a rate limit, a replay only takes longer.
      while (yieldLeft > 0 && this.d.callsActive()) {
        await pause(500);
        yieldLeft -= 500;
      }
      const at = Math.max(Date.now(), this.nextRequestAt);
      this.nextRequestAt = at + this.d.settings.gapMs;
      await pause(at - Date.now());
      if (cancelled()) return;
      // Counted at the moment of sending, so what never went out isn't charged.
      if (spent >= reserved.requests) throw new AppError('TEST_LIMIT', 'the replay used up its allowance', 429);
      spent++;
    };
    try {
      const ws = workspaceId === DEMO_WORKSPACE_ID ? null : await store.getWorkspace(workspaceId);
      if (!ws && workspaceId !== DEMO_WORKSPACE_ID) return; // deleted meanwhile
      const current = await learning.current(workspaceId);
      const next = learning.preview(current, trial.change);
      if (!next) {
        await this.settle(workspaceId, trial, { status: 'rejected', progress: null, reason: 'The guidelines changed since, and this change no longer fits.' });
        return;
      }
      const profile = await loadProfile(store, this.d.embeddings, log, ws);
      const total = trial.progress!.total;
      result = await replay({
        llm,
        profile,
        before: current.guidelines,
        after: next,
        tests,
        goal: trial.goal ? { kind: 'criterion', criterion: trial.goal.criterion, lines } : { kind: 'followed', rule: trial.change.added!.text },
        spend,
        onProgress: (done) => void store.updateTrial(workspaceId, trial.trialId, { progress: { done: Math.min(done, total), total } }).catch(() => undefined),
      });
      const decision = verdict(result);
      const call = trial.callId ? await store.getCall(workspaceId, trial.callId) : null;
      const saved = decision.ship
        ? await learning.ship({
            workspaceId,
            baseVersion: current.version,
            change: trial.change,
            trialId: trial.trialId,
            callId: trial.callId,
            score: call?.scorecard?.score ?? null,
          })
        : null;
      if (decision.ship && !saved) {
        await this.settle(workspaceId, trial, { status: 'rejected', progress: null, result, reason: 'The guidelines changed during the test, so the result no longer counts.' });
        return;
      }
      await this.settle(workspaceId, trial, {
        status: saved ? 'shipped' : 'rejected',
        progress: null,
        result,
        reason: decision.ship ? null : decision.reason,
        toVersion: saved?.version ?? null,
      });
      log.info('replay finished', { shipped: Boolean(saved), requests: spent, ms: Date.now() - started });
    } catch (err) {
      const appErr = classifyError(err);
      log.warn('replay failed', { code: appErr.code, requests: spent, err });
      // A run that sent anything counts, or failing runs could use up everyone's requests.
      if (!spent) await store.release(reserved.owner, reserved.day, 1);
      await this.giveUp(workspaceId, trial, `The test run stopped: ${ERROR_INFO[appErr.code].title.toLowerCase()}.`, result);
    } finally {
      if (spent < reserved.requests) await store.release(EVERYONE, reserved.day, reserved.requests - spent);
    }
  }

  /**
   * An owner can start a stopped replay again; on the shared demo nobody can, so there the change is dropped.
   * If the change had already gone live when things went wrong, that is what gets recorded.
   */
  private async giveUp(workspaceId: string, trial: StoredTrial, reason: string, result: TrialResult | null = null): Promise<StoredTrial> {
    const live = (await this.d.store.listVersions(workspaceId, 30)).find((v) => v.trialId === trial.trialId);
    if (live) return this.settle(workspaceId, trial, { status: 'shipped', waitingFor: null, progress: null, reason: null, toVersion: live.version, ...(result ? { result } : {}) });
    if (workspaceId === DEMO_WORKSPACE_ID)
      return this.settle(workspaceId, trial, { status: 'rejected', waitingFor: null, progress: null, reason: `${reason} The change was not used.` });
    return this.wait(workspaceId, trial, 'error', reason);
  }

  /** Replays run in memory, so none can still be going when the server starts. */
  async recover(): Promise<number> {
    const demo = (await this.d.store.listTrials(DEMO_WORKSPACE_ID, 20))
      .filter((t) => t.status === 'waiting')
      .map(({ trialId }) => ({ workspaceId: DEMO_WORKSPACE_ID as string, trialId }));
    const cut = [...(await this.d.store.runningTrials()), ...demo];
    for (const { workspaceId, trialId } of cut) {
      const trial = await this.d.store.getTrial(workspaceId, trialId);
      if (trial) await this.giveUp(workspaceId, trial, INTERRUPTED);
    }
    return cut.length;
  }

  /** Resolves when every replay started so far is done. */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  async trialOfCall(workspaceId: string, callId: string): Promise<TrialDto | null> {
    const trial = (await this.d.store.listTrials(workspaceId, 200)).find((t) => t.callId === callId);
    return trial ? { ...toTrialDto(trial), live: trial.status === 'shipped' && isLive(trial.change, (await this.d.learning.current(workspaceId)).guidelines) } : null;
  }

  async gapsOfCall(workspaceId: string, callId: string): Promise<string[]> {
    return (await this.d.store.listGaps(workspaceId)).filter((g) => g.callIds.includes(callId)).map((g) => g.question);
  }
}

/** Whether a change that went live still is: it may have been undone, rolled back or replaced since. */
const isLive = ({ added, removed }: GuidelineChange, now: Guideline[]) => (added ? now.some((g) => g.id === added.id) : !now.some((g) => g.id === removed?.id));

/** Requests kept back for retries, which a progress bar shouldn't count on. */
const SPARE_SHOWN = 6;

/** One visitor can own several workspaces, so the allowance follows the visitor. */
const ownerKey = (ws: StoredWorkspace) => `${EVERYONE} ${ws.ipHash}`;
const limitReached = () => new AppError('TEST_LIMIT', undefined, 429, Math.ceil((midnight().getTime() - Date.now()) / 1000));

export function learningOf(t: StoredTrial): LearningOutcome {
  if (t.status === 'running') return { kind: 'testing', change: t.change };
  if (t.status === 'waiting') return { kind: 'waiting', change: t.change, reason: t.reason ?? '' };
  if (t.status === 'rejected') return { kind: 'rejected', change: t.change, reason: t.reason ?? '' };
  return { kind: 'applied', fromVersion: t.toVersion! - 1, toVersion: t.toVersion!, change: t.change };
}

const toGapDto = (g: StoredGap): GapDto => ({ gapId: g.gapId, question: g.question, times: g.times, lastAskedAt: g.lastAskedAt.toISOString(), answer: g.answer });
const toTestDto = (t: StoredTest): TestDto => ({
  testId: t.testId,
  kind: t.kind,
  question: t.question,
  expected: t.expected,
  quote: t.quote,
  source: t.source,
  approved: t.approved,
});
/** For the demo's public history: whose call it was, and what was said on it, is nobody else's business. */
export const withoutCaller = (t: TrialDto): TrialDto => {
  const quiet = (s: TestSide): TestSide => ({ reply: '', pass: s.pass, why: '' });
  const { result } = t;
  return { ...t, callId: null, result: result && { ...result, problem: { ...result.problem, before: quiet(result.problem.before), after: quiet(result.problem.after) } } };
};
export const toTrialDto = (t: StoredTrial): TrialDto => ({
  trialId: t.trialId,
  source: t.source,
  callId: t.callId,
  createdAt: t.createdAt.toISOString(),
  status: t.status,
  waitingFor: t.waitingFor,
  change: t.change,
  reason: t.reason,
  progress: t.progress,
  result: t.result,
  toVersion: t.toVersion,
});
