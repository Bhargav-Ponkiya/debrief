import type { CriterionId } from './rubric';
import type { Guideline, GuidelineChange } from './types';

export const IMPROVE_LIMITS = {
  /** Approved and drafted test questions together. */
  maxTests: 10,
  /** Fewer approved tests than this say too little about what a change breaks. */
  minTests: 3,
  maxAnswerChars: 1500,
  /** Unanswered questions kept per workspace. */
  maxGaps: 50,
} as const;

/** A question the documents couldn't answer. Only the owner can supply the answer. */
export interface GapDto {
  gapId: string;
  question: string;
  /** How many times callers asked it. */
  times: number;
  lastAskedAt: string;
  /** Null while it waits for the owner. */
  answer: string | null;
}

/** `answer`: the documents hold the answer. `decline`: they don't, so the agent must say so. */
export type TestKind = 'answer' | 'decline';

export interface TestDto {
  testId: string;
  kind: TestKind;
  question: string;
  /** What a right answer says. Null for `decline`. */
  expected: string | null;
  /** The words in the document that the answer rests on. */
  quote: string | null;
  source: string | null;
  approved: boolean;
}

export interface TestSide {
  reply: string;
  pass: boolean;
  why: string;
}

export interface TestResult {
  question: string;
  before: TestSide;
  after: TestSide;
  /** The new version failed it once and passed it the second time, so it doesn't count as worse. */
  retried?: boolean;
}

export interface TrialResult {
  /** What the change was meant to achieve, before and after it. `follow`: a guideline the owner typed, which only has to be kept to. */
  problem: { kind: 'fix' | 'follow'; label: string; before: TestSide; after: TestSide };
  tests: TestResult[];
  /** Model requests this replay used. */
  requests: number;
}

export type TrialStatus = 'waiting' | 'running' | 'shipped' | 'rejected';
/** Why a proposed change hasn't been replayed yet. */
export type TrialWait = 'tests' | 'limit' | 'error';

export interface TrialDto {
  trialId: string;
  /** `call`: proposed by a review. `owner`: typed in by the owner. */
  source: 'call' | 'owner';
  callId: string | null;
  createdAt: string;
  status: TrialStatus;
  waitingFor: TrialWait | null;
  change: GuidelineChange;
  /** Why it was turned down, or what stopped the replay. */
  reason: string | null;
  progress: { done: number; total: number } | null;
  result: TrialResult | null;
  toVersion: number | null;
  /** Set on the owner's page: whether the change is still in use. */
  live?: boolean;
}

/** What is left of today's replays. Both limits reset at midnight UTC. */
export interface ReplayBudget {
  left: number;
  perDay: number;
  /** Which limit is used up: this owner's, or the one all visitors share. */
  reached: 'owner' | 'everyone' | null;
  resetsAt: string;
}

export interface ImproveDto {
  gaps: GapDto[];
  tests: TestDto[];
  trials: TrialDto[];
  version: number;
  guidelines: Guideline[];
  /** The version can be undone because it was learned, not restored. */
  canUndo: boolean;
  budget: ReplayBudget;
}

/** Tests of one replay, counted. */
export function tally(tests: TestResult[]): { total: number; before: number; after: number; worse: TestResult[] } {
  return {
    total: tests.length,
    before: tests.filter((t) => t.before.pass).length,
    after: tests.filter((t) => t.after.pass).length,
    worse: tests.filter((t) => t.before.pass && !t.after.pass),
  };
}

/** The rule for going live, in one place: it must fix the problem, and no test may get worse. */
export function verdict(result: TrialResult): { ship: true } | { ship: false; reason: string } {
  const { total, worse } = tally(result.tests);
  if (worse.length) {
    const named = `“${worse[0].question}”`;
    return { ship: false, reason: `${worse.length} of ${total} test questions got worse, ${worse.length > 1 ? `for example ${named}` : `namely ${named}`}.` };
  }
  const follow = result.problem.kind === 'follow';
  if (result.problem.before.pass)
    return {
      ship: false,
      reason: follow
        ? 'The agent already speaks this way, so there was nothing to change.'
        : 'The current version already gets this right when it is replayed, so there was nothing to fix.',
    };
  if (!result.problem.after.pass)
    return {
      ship: false,
      reason: follow
        ? 'The agent followed it too rarely, or hardly more often than without it, so it would only clutter the guidelines.'
        : 'It didn’t fix the problem it was meant to fix.',
    };
  return { ship: true };
}

export type FailureCause = 'behaviour' | 'missing_fact';
export type TrialGoal = { criterion: CriterionId } | null;
