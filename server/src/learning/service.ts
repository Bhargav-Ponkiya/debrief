/**
 * Self-learning, one prompt history per workspace: a reviewed call can improve that workspace's agent, with
 * guard rails — bounded guidelines, deterministic validation, a cooldown, an append-only
 * version history, manual rollback, and automatic rollback of changes that make things worse.
 */
import { randomUUID } from 'node:crypto';
import { DEMO_WORKSPACE_ID, LEARNING_THRESHOLD, RUBRIC, type Guideline, type LearningOutcome, type Scorecard, type TranscriptTurn } from '@debrief/shared';
import type { Store, StoredVersion } from '../db/store';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';
import { applyProposal, shouldRollback, type Proposal } from './guidelines';

export interface LearningSettings {
  enabled: boolean;
  maxGuidelines: number;
  maxGuidelineChars: number;
  cooldownMinutes: number;
}

export class LearningService {
  private cached = new Map<string, StoredVersion>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly settings: LearningSettings,
    private readonly log: Logger,
  ) {}

  /** Serialises version writes inside this process. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  async seedIfEmpty(workspaceId: string): Promise<void> {
    if (await this.store.latestVersion(workspaceId)) return;
    // A call can outlive its workspace. Writing a version then would leave a record nothing cleans up.
    if (workspaceId !== DEMO_WORKSPACE_ID && !(await this.store.getWorkspace(workspaceId))) throw new AppError('WORKSPACE_NOT_FOUND', undefined, 404);
    await this.store.insertVersion(workspaceId, {
      version: 1,
      parentVersion: null,
      kind: 'seed',
      summary: 'Initial version: core instructions only, no learned guidelines.',
      guidelines: [],
      change: null,
      triggeredByCallId: null,
      scoreBefore: null,
    });
    this.log.info('seeded prompt version 1', { workspaceId });
  }

  async current(workspaceId: string): Promise<StoredVersion> {
    const cached = this.cached.get(workspaceId);
    if (cached) return cached;
    const latest = await this.store.latestVersion(workspaceId);
    if (!latest) {
      await this.seedIfEmpty(workspaceId);
      return this.current(workspaceId);
    }
    this.cached.set(workspaceId, latest);
    return latest;
  }

  /** Drops what is remembered about a deleted workspace. */
  forget(workspaceId: string): void {
    this.cached.delete(workspaceId);
  }

  private async insertNext(workspaceId: string, build: (latest: StoredVersion) => Omit<StoredVersion, 'createdAt' | 'version' | 'parentVersion'>): Promise<StoredVersion> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const latest = (await this.store.latestVersion(workspaceId))!;
      const next = { ...build(latest), version: latest.version + 1, parentVersion: latest.version };
      if (await this.store.insertVersion(workspaceId, next)) {
        this.cached.delete(workspaceId);
        return { ...next, createdAt: new Date() };
      }
    }
    throw new Error('could not write a new prompt version');
  }

  /** Decides whether a reviewed call should change its workspace's prompt, and applies it if so. */
  consider(args: { workspaceId: string; callId: string; promptVersion: number; scorecard: Scorecard; proposal: Proposal; turns: TranscriptTurn[] }): Promise<LearningOutcome> {
    return this.exclusive(async () => {
      const { scorecard, proposal } = args;
      if (!this.settings.enabled) return skip('Learning is switched off for this deployment.');
      if (scorecard.score >= LEARNING_THRESHOLD)
        return skip(`The checks that applied came to ${scorecard.score} out of 100, so nothing needs changing. Changes start below ${LEARNING_THRESHOLD}.`);

      const judgedFailures = scorecard.criteria.filter((c) => !c.pass && c.applicable !== false && RUBRIC.find((r) => r.id === c.id)?.source === 'judged');
      if (!judgedFailures.length) {
        return skip('Only timing criteria failed. That is a pipeline issue, so the prompt was left alone.');
      }
      if (args.turns.filter((t) => t.speaker === 'customer').length < 2) return skip('The call was too short to learn from safely.');

      const latest = await this.current(args.workspaceId);
      if (latest.version !== args.promptVersion) {
        return skip(`The prompt already moved to version ${latest.version} during this call; this review was not applied on top of it.`);
      }
      const last = await this.store.lastChangeAt(args.workspaceId);
      const cooldownMs = this.settings.cooldownMinutes * 60_000;
      if (last && Date.now() - last.getTime() < cooldownMs) {
        const mins = Math.ceil((cooldownMs - (Date.now() - last.getTime())) / 60_000);
        return skip(`Another call changed the prompt recently. Changes are rate-limited; the next one is allowed in about ${mins} min.`);
      }

      const result = applyProposal(latest.guidelines, proposal, {
        limits: this.settings,
        turns: args.turns,
        version: latest.version + 1,
        newId: `g${randomUUID().slice(0, 6)}`,
      });
      if (!result.ok) return skip(result.reason);

      const saved = await this.insertNext(args.workspaceId, () => ({
        kind: 'learned',
        summary: result.change.summary,
        guidelines: result.next,
        change: result.change,
        triggeredByCallId: args.callId,
        scoreBefore: scorecard.score,
      }));
      this.log.info('prompt learned', { version: saved.version, action: result.change.action });
      return { kind: 'applied', fromVersion: latest.version, toVersion: saved.version, change: result.change };
    });
  }

  /**
   * After each scored call: if the newest learned version has at least three scored calls and
   * averages ten or more points below its parent, restore the parent's guidelines.
   */
  checkAutoRollback(workspaceId: string): Promise<LearningOutcome | null> {
    return this.exclusive(async () => {
      const latest = await this.current(workspaceId);
      if (latest.kind !== 'learned' || latest.parentVersion === null) return null;
      const stats = await this.store.versionStats(workspaceId, [latest.version, latest.parentVersion]);
      const cand = stats.get(latest.version)!;
      const parent = stats.get(latest.parentVersion)!;
      if (cand.meanScore === null) return null;
      const check = { candidateMean: cand.meanScore, candidateCalls: cand.callCount, parentMean: parent.meanScore, parentCalls: parent.callCount };
      if (!shouldRollback(check)) return null;
      const parentDoc = await this.store.getVersion(workspaceId, latest.parentVersion);
      if (!parentDoc) return null;
      const reason = `Version ${latest.version} averaged ${cand.meanScore} over ${cand.callCount} calls vs ${parent.meanScore} for version ${parentDoc.version}.`;
      const saved = await this.restore(workspaceId, parentDoc, `Automatic rollback. ${reason}`);
      this.log.warn('prompt auto-rolled back', { from: latest.version, to: saved.version });
      return { kind: 'rolled_back', fromVersion: latest.version, toVersion: saved.version, reason };
    });
  }

  /** Owner action: make a copy of an older version the active one. History is never rewritten. */
  manualRollback(workspaceId: string, toVersion: number): Promise<StoredVersion> {
    return this.exclusive(async () => {
      const target = await this.store.getVersion(workspaceId, toVersion);
      if (!target) throw new Error(`version ${toVersion} not found`);
      return this.restore(workspaceId, target, `Rolled back to the guidelines of version ${toVersion} by the owner.`);
    });
  }

  private restore(workspaceId: string, target: StoredVersion, summary: string): Promise<StoredVersion> {
    const guidelines: Guideline[] = target.guidelines.map((g) => ({ ...g }));
    return this.insertNext(workspaceId, () => ({ kind: 'rollback', summary, guidelines, change: null, triggeredByCallId: null, scoreBefore: null }));
  }
}

function skip(reason: string): LearningOutcome {
  return { kind: 'skipped', reason };
}
