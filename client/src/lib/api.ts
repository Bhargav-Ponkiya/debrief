import {
  SESSION_HEADER,
  isErrorCode,
  type ApiErrorBody,
  type CallDetailDto,
  type CallSummaryDto,
  type ErrorCode,
  type HealthResponse,
  type PromptVersionDto,
  type StartCallResponse,
  type StatusResponse,
} from '@debrief/shared';
import { getSessionId } from './session';

/** Backend origin. Empty in development, where Vite proxies /api and /socket.io. */
export const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    readonly detail?: string,
    readonly retryAfterSec?: number,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = 15_000, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...rest,
      headers: { [SESSION_HEADER]: getSessionId(), ...(rest.body ? { 'Content-Type': 'application/json' } : {}), ...rest.headers },
      signal: rest.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ApiError('SERVER_UNREACHABLE', 0);
  }
  if (res.ok) return (await res.json()) as T;
  let body: Partial<ApiErrorBody> = {};
  try {
    body = await res.json();
  } catch {
    /* non-JSON error page (e.g. the host's own 502) */
  }
  const code: ErrorCode = isErrorCode(body.code) ? body.code : res.status >= 500 ? 'SERVER_ERROR' : 'INVALID_REQUEST';
  throw new ApiError(code, res.status, body.detail, body.retryAfterSec);
}

export const api = {
  health: (signal?: AbortSignal) => request<HealthResponse>('/api/health', { signal, timeoutMs: 8000 }),
  status: () => request<StatusResponse>('/api/status'),
  startCall: () => request<StartCallResponse>('/api/calls', { method: 'POST' }),
  myCalls: () => request<CallSummaryDto[]>('/api/calls'),
  call: (id: string) => request<CallDetailDto>(`/api/calls/${encodeURIComponent(id)}`),
  versions: () => request<PromptVersionDto[]>('/api/prompt/versions'),
};
