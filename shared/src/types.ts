import type { CriterionId } from './rubric';
import type { ApiErrorBody } from './errors';
import type { RegionVerdict } from './region';
import type { Grounding, SourceRef } from './workspace';
import type { FailureCause, TrialDto } from './improve';

export type Speaker = 'agent' | 'customer';

export interface TranscriptTurn {
  index: number;
  speaker: Speaker;
  text: string;
  /** Milliseconds since the line opened. */
  atMs: number;
  /** The agent was cut off by the customer; `text` holds what was actually heard. */
  interrupted?: boolean;
  /** Set on agent turns of workspaces that answer from documents. */
  grounding?: Grounding;
  sources?: SourceRef[];
}

/**
 * Per-turn latency, measured on the server.
 * `totalMs` = end of the customer's last word (from STT word timestamps, mapped to the
 * moment that audio reached the server) → first agent audio frame handed to WebRTC.
 * It excludes the network legs to and from the browser.
 */
export interface TurnMetrics {
  turnIndex: number;
  /** End of speech → turn detector decided the customer finished. */
  endOfTurnMs: number;
  /** Turn decided → first LLM token (0 when a speculative reply was already streaming). */
  llmMs: number;
  /** First text sent to TTS → first audio frame. */
  ttsMs: number;
  totalMs: number;
  speculative: boolean;
  /** Time the reply waited for passages to be looked up. Absent when there was nothing to look up. */
  retrievalMs?: number;
}

export type CallStatus = 'created' | 'live' | 'analyzing' | 'complete' | 'failed';

export type EndReason = 'customer_hangup' | 'time_limit' | 'idle' | 'disconnect' | 'provider_error' | 'server_shutdown';

export interface CriterionResult {
  id: CriterionId;
  pass: boolean;
  /** False when the call never gave the agent a chance to meet it (e.g. hung up early). */
  applicable?: boolean;
  /** Quote or measurement backing the verdict. */
  evidence: string;
  /** Set on failures in workspaces: how the agent behaved, or a fact its documents don't hold. */
  cause?: FailureCause;
}

export interface Scorecard {
  score: number;
  criteria: CriterionResult[];
  summary: string;
  /** Moments the reviewer flagged, each tied to a quote. */
  moments: Array<{ atMs: number; severity: 'low' | 'medium' | 'high'; note: string; quote: string }>;
  medianLatencyMs: number | null;
  reviewerModel: string;
}

export type LearningOutcome =
  | { kind: 'applied'; fromVersion: number; toVersion: number; change: GuidelineChange }
  /** The change is being replayed against the test questions. */
  | { kind: 'testing'; change: GuidelineChange }
  /** It can't be replayed yet, so it isn't live. */
  | { kind: 'waiting'; change: GuidelineChange; reason: string }
  | { kind: 'rejected'; change: GuidelineChange; reason: string }
  | { kind: 'skipped'; reason: string }
  | { kind: 'rolled_back'; fromVersion: number; toVersion: number; reason: string };

export interface Guideline {
  id: string;
  text: string;
  addedInVersion: number;
  rationale: string;
}

export interface GuidelineChange {
  action: 'add' | 'replace' | 'remove';
  added?: Guideline;
  removed?: Guideline;
  summary: string;
}

export interface PromptVersionDto {
  version: number;
  parentVersion: number | null;
  createdAt: string;
  kind: 'seed' | 'learned' | 'rollback';
  summary: string;
  guidelines: Guideline[];
  change?: GuidelineChange;
  triggeredByCallId?: string;
  scoreBefore?: number;
  /** The replay that let this version go live. */
  trial?: TrialDto;
  /** Mean score of calls answered with this version, once at least one exists. */
  meanScore: number | null;
  callCount: number;
  active: boolean;
}

export interface CallSummaryDto {
  callId: string;
  createdAt: string;
  durationSec: number | null;
  status: CallStatus;
  promptVersion: number;
  score: number | null;
}

export interface CallDetailDto extends CallSummaryDto {
  endReason: EndReason | null;
  turns: TranscriptTurn[];
  metrics: TurnMetrics[];
  scorecard: Scorecard | null;
  learning: LearningOutcome | null;
  /** The replay of the change this call led to. */
  trial: TrialDto | null;
  /** Questions from this call that went on the owner's list. */
  gaps: string[];
  error: ApiErrorBody | null;
}

export interface StartCallResponse {
  callId: string;
  livekitUrl: string;
  token: string;
  promptVersion: number;
  maxCallSeconds: number;
}

export interface HealthResponse {
  ok: boolean;
  /** Database connected and the server can take calls. */
  ready: boolean;
  demoEnabled: boolean;
  version: string;
  uptimeSec: number;
}

export interface StatusResponse {
  demoEnabled: boolean;
  pausedReason: string | null;
  maxCallSeconds: number;
  activeCalls: number;
  maxConcurrentCalls: number;
  promptVersion: number;
  /** Whether this visitor may make a live call. */
  region: RegionVerdict;
  models: { stt: string; llm: string; tts: string; reviewer: string };
}
