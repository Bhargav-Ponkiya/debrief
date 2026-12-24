import type { ApiErrorBody } from './errors';
import type { Grounding, SourceRef } from './workspace';
import type { EndReason, LearningOutcome, Scorecard, TranscriptTurn, TurnMetrics } from './types';

export type AgentState = 'connecting' | 'listening' | 'thinking' | 'speaking';

/** Server → client Socket.IO events. */
export interface ServerToClientEvents {
  'call:ready': (p: { callId: string; promptVersion: number; maxCallSeconds: number }) => void;
  'agent:state': (p: { state: AgentState }) => void;
  /** Live (not yet final) customer words. */
  'transcript:partial': (p: { text: string }) => void;
  /** Committed turn (customer turn on end-of-turn, agent turn when it finishes or is cut off). */
  'transcript:turn': (p: TranscriptTurn) => void;
  /** Agent words as they are generated, keyed by reply id. */
  'agent:delta': (p: { replyId: number; text: string }) => void;
  /** The passages behind the reply being spoken, sent before its first word. */
  'agent:sources': (p: { replyId: number; grounding: Grounding; sources: SourceRef[] }) => void;
  'turn:metrics': (p: TurnMetrics) => void;
  'call:warning': (p: { kind: 'time_limit_soon'; secondsLeft: number }) => void;
  'call:ended': (p: { reason: EndReason; durationSec: number }) => void;
  'review:started': () => void;
  'review:done': (p: { scorecard: Scorecard | null; learning: LearningOutcome }) => void;
  'call:error': (p: ApiErrorBody & { fatal: boolean }) => void;
}

/** Client → server Socket.IO events. */
export interface ClientToServerEvents {
  'call:join': (p: { callId: string }, ack: (res: { ok: true } | { ok: false; error: ApiErrorBody }) => void) => void;
  /** The browser has joined the LiveKit room and can hear the agent. */
  'call:media-ready': () => void;
  'call:hangup': () => void;
}

export interface SocketAuth {
  sessionId: string;
}
