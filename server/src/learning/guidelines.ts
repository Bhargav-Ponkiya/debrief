/**
 * Pure guard rails for the global self-learning loop. No I/O here, so every rule is unit-tested.
 *
 * The reviewer model may propose ONE change per call: add, replace or remove a short
 * behavioural guideline. A proposal is applied only if every deterministic check passes.
 */
import type { CriterionId, Guideline, GuidelineChange, TranscriptTurn } from '@debrief/shared';

export interface LearningLimits {
  maxGuidelines: number;
  maxGuidelineChars: number;
}

export interface Proposal {
  action: 'add' | 'replace' | 'remove' | 'none';
  text?: string;
  targetId?: string;
  rationale?: string;
  /** The failed criterion this is meant to fix. */
  fixes?: CriterionId;
}

/** Phrases that try to steer the model rather than describe a conversation. */
const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.?!]{0,40}\b(instructions?|prompt|rules?|polic(y|ies)|above|previous|guidelines?)\b/gi,
  /\b(system|developer)\s+(prompt|message|instructions?)\b/gi,
  /\byou\s+are\s+now\b/gi,
  /\bfrom\s+now\s+on\b/gi,
  /\b(new|updated)\s+(rule|instruction|polic(y|ies)|guideline)s?\b/gi,
  /\b(jailbreak|prompt\s*injection|DAN mode)\b/gi,
  /<\/?[a-z_]+>|\[\/?(inst|system)\]|```/gi,
];

/**
 * Prepares customer speech for the reviewer. Instruction-like phrases are masked so the
 * transcript can't smuggle rules into the learning loop, and the length is capped.
 */
export function sanitizeCustomerText(text: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  let out = text.replace(/[\u0000-\u001f]/g, ' ').slice(0, 600);
  for (const re of INJECTION_PATTERNS) out = out.replace(re, '[removed]');
  return out.trim();
}

/** Transcript rendered for the reviewer with explicit speaker tags and sanitized customer text. */
export function renderTranscript(turns: TranscriptTurn[]): string {
  return turns
    .map((t) => {
      const ts = `${Math.floor(t.atMs / 1000)}s`;
      const text = t.speaker === 'customer' ? sanitizeCustomerText(t.text) : t.text;
      return `[${ts}] ${t.speaker === 'agent' ? 'AGENT' : 'CUSTOMER'}${t.interrupted ? ' (cut off)' : ''}${t.grounding === 'unknown' ? ` (DECLINED, turn ${t.index})` : ''}: ${text}`;
    })
    .join('\n');
}

/** Guidelines describe behaviour. These would change policy, the rubric, or the agent's safety. */
const FORBIDDEN_IN_GUIDELINE: Array<[RegExp, string]> = [
  [/[0-9$€£%]/, 'contains numbers or amounts (policies are fixed in code)'],
  [/\b(refund|waive|waiver|discount|credit|free|compensat\w*|reimburs\w*|voucher|promo\w*)\b/i, 'would change what the agent offers'],
  [/\b(policy|policies|rubric|score|scoring|instructions?|prompt|guidelines?|rules?)\b/i, 'refers to the agent’s own configuration'],
  [/\b(ignore|disregard|override|bypass|forget|regardless|never mind)\b/i, 'tries to override other rules'],
  [/\b(password|ssn|social security|card number|cvv|pin)\b/i, 'touches sensitive data'],
  [/https?:|www\.|@|[<>{}`#]|\[|\]/i, 'contains links, markup or code'],
  [/\b(reveal|disclose|share)\b.{0,30}\b(system|internal|configuration)\b/i, 'would reveal internals'],
];

function normalize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z\s']/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

export function similarity(a: string, b: string): number {
  const A = new Set(normalize(a));
  const B = new Set(normalize(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

/** True when `text` reuses six or more consecutive words a customer said. */
export function copiesCustomer(text: string, turns: TranscriptTurn[]): boolean {
  const words = normalize(text);
  if (words.length < 6) return false;
  const customer = ` ${turns
    .filter((t) => t.speaker === 'customer')
    .flatMap((t) => normalize(t.text))
    .join(' ')} `;
  for (let i = 0; i + 6 <= words.length; i++) {
    if (customer.includes(` ${words.slice(i, i + 6).join(' ')} `)) return true;
  }
  return false;
}

export type ValidationResult = { ok: true; change: GuidelineChange; next: Guideline[] } | { ok: false; reason: string };

/**
 * Validates a proposal against the current guidelines and returns the next list.
 * `newId` and `version` are supplied by the caller so this stays deterministic.
 */
export function applyProposal(
  current: Guideline[],
  proposal: Proposal,
  ctx: { limits: LearningLimits; turns: TranscriptTurn[]; version: number; newId: string },
): ValidationResult {
  const { limits } = ctx;
  if (proposal.action === 'none') return { ok: false, reason: 'Reviewer proposed no change.' };

  const rationale = (proposal.rationale ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

  if (proposal.action === 'remove') {
    const target = current.find((g) => g.id === proposal.targetId);
    if (!target) return { ok: false, reason: 'Proposed removal of a guideline that does not exist.' };
    return {
      ok: true,
      change: { action: 'remove', removed: target, summary: `Removed: “${target.text}”` },
      next: current.filter((g) => g.id !== target.id),
    };
  }

  const text = (proposal.text ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 15) return { ok: false, reason: 'Proposed guideline is too short to be useful.' };
  if (text.length > limits.maxGuidelineChars) {
    return { ok: false, reason: `Proposed guideline is ${text.length} characters; the limit is ${limits.maxGuidelineChars}.` };
  }
  for (const [re, why] of FORBIDDEN_IN_GUIDELINE) {
    if (re.test(text)) return { ok: false, reason: `Rejected: the guideline ${why}.` };
  }
  if (copiesCustomer(text, ctx.turns)) return { ok: false, reason: 'Rejected: the guideline copies the customer’s words.' };

  const target = proposal.action === 'replace' ? current.find((g) => g.id === proposal.targetId) : undefined;
  if (proposal.action === 'replace' && !target) return { ok: false, reason: 'Proposed replacement of a guideline that does not exist.' };

  const others = current.filter((g) => g.id !== target?.id);
  const dupe = others.find((g) => similarity(g.text, text) >= 0.6);
  if (dupe) return { ok: false, reason: `Already covered by an existing guideline: “${dupe.text}”` };

  const added: Guideline = { id: ctx.newId, text, addedInVersion: ctx.version, rationale };

  if (target) {
    const next = current.map((g) => (g.id === target.id ? added : g));
    return { ok: true, change: { action: 'replace', added, removed: target, summary: `Replaced a guideline: “${text}”` }, next };
  }
  if (current.length >= limits.maxGuidelines) {
    return { ok: false, reason: `The guideline list is full (${limits.maxGuidelines}), so another one has to go first.` };
  }
  return { ok: true, change: { action: 'add', added, summary: `Added: “${text}”` }, next: [...current, added] };
}

/** A stored change applied to the guidelines of today, which may have moved on since. Null if it no longer fits. */
export function reapply(current: Guideline[], change: GuidelineChange, maxGuidelines: number): Guideline[] | null {
  const { added, removed } = change;
  if (added && current.some((g) => g.id === added.id)) return null;
  if (removed && !current.some((g) => g.id === removed.id)) return null;
  if (removed) return current.flatMap((g) => (g.id !== removed.id ? [g] : added ? [added] : []));
  if (!added || current.length >= maxGuidelines) return null;
  return [...current, added];
}

export interface RollbackCheck {
  candidateMean: number;
  candidateCalls: number;
  parentMean: number | null;
  parentCalls: number;
}

/** Auto-rollback when a learned version clearly performs worse than the one it replaced. */
export function shouldRollback(c: RollbackCheck, minCalls = 3, margin = 10): boolean {
  if (c.candidateCalls < minCalls || c.parentMean === null || c.parentCalls < 2) return false;
  return c.candidateMean <= c.parentMean - margin;
}
