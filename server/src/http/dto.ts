import type { CallDetailDto, CallSummaryDto, PromptVersionDto, TrialDto } from '@debrief/shared';
import type { StoredCall, StoredVersion, VersionStats } from '../db/store';

export function toSummary(c: StoredCall): CallSummaryDto {
  return {
    callId: c.callId,
    createdAt: new Date(c.createdAt).toISOString(),
    durationSec: c.durationSec,
    status: c.status,
    promptVersion: c.promptVersion,
    score: c.scorecard?.score ?? null,
  };
}

export function toDetail(c: StoredCall, more: Pick<CallDetailDto, 'trial' | 'gaps'>): CallDetailDto {
  return {
    ...toSummary(c),
    endReason: c.endReason,
    turns: c.turns,
    metrics: c.metrics,
    scorecard: c.scorecard,
    learning: c.learning,
    ...more,
    error: c.error,
  };
}

export function toVersionDto(v: StoredVersion, stats: VersionStats | undefined, activeVersion: number, trial?: TrialDto): PromptVersionDto {
  return {
    version: v.version,
    parentVersion: v.parentVersion,
    createdAt: new Date(v.createdAt).toISOString(),
    kind: v.kind,
    summary: v.summary,
    guidelines: v.guidelines,
    ...(v.change ? { change: v.change } : {}),
    ...(v.triggeredByCallId ? { triggeredByCallId: v.triggeredByCallId } : {}),
    ...(v.scoreBefore !== null && v.scoreBefore !== undefined ? { scoreBefore: v.scoreBefore } : {}),
    ...(trial ? { trial } : {}),
    meanScore: stats?.meanScore ?? null,
    callCount: stats?.callCount ?? 0,
    active: v.version === activeVersion,
  };
}
