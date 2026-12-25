import {
  FILENAME_HEADER,
  REGION_HEADER,
  SESSION_HEADER,
  WORKSPACE_HEADER,
  isErrorCode,
  type ApiErrorBody,
  type CallDetailDto,
  type CallSummaryDto,
  type CreateWorkspaceResponse,
  type DocumentDto,
  type ErrorCode,
  type GapDto,
  type HealthResponse,
  type ImproveDto,
  type MessageDto,
  type PromptVersionDto,
  type StartCallResponse,
  type StatusResponse,
  type TestDto,
  type TrialDto,
  type WorkspaceDto,
} from '@debrief/shared';
import { getRegion } from './region';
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
      headers: { [SESSION_HEADER]: getSessionId(), ...(typeof rest.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...rest.headers },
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

/** Headers that let the API check the visitor's country (see lib/region.ts). */
async function regionHeaders(): Promise<Record<string, string>> {
  const { token } = await getRegion();
  return token ? { [REGION_HEADER]: token } : {};
}

/** Names the workspace a request is about. Without it, the request is about the NovaTel demo. */
const inWorkspace = (credential?: string | null): Record<string, string> => (credential ? { [WORKSPACE_HEADER]: credential } : {});

export const api = {
  health: (signal?: AbortSignal) => request<HealthResponse>('/api/health', { signal, timeoutMs: 8000 }),
  status: async () => request<StatusResponse>('/api/status', { headers: await regionHeaders() }),
  startCall: async (credential?: string | null) =>
    request<StartCallResponse>('/api/calls', { method: 'POST', headers: { ...(await regionHeaders()), ...inWorkspace(credential) } }),
  myCalls: (credential?: string | null) => request<CallSummaryDto[]>('/api/calls', { headers: inWorkspace(credential) }),
  call: (id: string, credential?: string | null) => request<CallDetailDto>(`/api/calls/${encodeURIComponent(id)}`, { headers: inWorkspace(credential) }),
  versions: () => request<PromptVersionDto[]>('/api/prompt/versions'),

  createWorkspace: async (name: string) => request<CreateWorkspaceResponse>('/api/workspaces', { method: 'POST', body: JSON.stringify({ name }), headers: await regionHeaders() }),
  workspace: (credential: string) => request<WorkspaceDto>('/api/workspace', { headers: inWorkspace(credential) }),
  deleteWorkspace: (credential: string) => request<{ ok: true }>('/api/workspace', { method: 'DELETE', headers: inWorkspace(credential) }),
  addFile: async (credential: string, file: File) =>
    request<DocumentDto>('/api/workspace/documents', {
      method: 'POST',
      body: file,
      timeoutMs: 60_000,
      headers: {
        ...(await regionHeaders()),
        ...inWorkspace(credential),
        'Content-Type': 'application/octet-stream',
        [FILENAME_HEADER]: encodeURIComponent(file.name),
      },
    }),
  addLink: async (credential: string, url: string) =>
    request<DocumentDto>('/api/workspace/links', { method: 'POST', body: JSON.stringify({ url }), headers: { ...(await regionHeaders()), ...inWorkspace(credential) } }),
  deleteDocument: (credential: string, id: string) =>
    request<{ ok: true }>(`/api/workspace/documents/${encodeURIComponent(id)}`, { method: 'DELETE', headers: inWorkspace(credential) }),
  sendMessage: (credential: string, message: { question: string; contact?: string; callId?: string | null }) =>
    request<MessageDto>('/api/workspace/messages', { method: 'POST', body: JSON.stringify(message), headers: inWorkspace(credential) }),
  improve: (credential: string) => request<ImproveDto>('/api/workspace/improve', { headers: inWorkspace(credential) }),
  answerGap: async (credential: string, gapId: string, answer: string) =>
    request<GapDto>(`/api/workspace/gaps/${encodeURIComponent(gapId)}/answer`, {
      method: 'POST',
      body: JSON.stringify({ answer }),
      headers: { ...(await regionHeaders()), ...inWorkspace(credential) },
    }),
  deleteGap: (credential: string, gapId: string) =>
    request<{ ok: true }>(`/api/workspace/gaps/${encodeURIComponent(gapId)}`, { method: 'DELETE', headers: inWorkspace(credential) }),
  draftTests: async (credential: string) =>
    request<TestDto[]>('/api/workspace/tests/draft', { method: 'POST', timeoutMs: 60_000, headers: { ...(await regionHeaders()), ...inWorkspace(credential) } }),
  approveTests: (credential: string, testIds: string[]) =>
    request<{ approved: number }>('/api/workspace/tests/approve', { method: 'POST', body: JSON.stringify({ testIds }), headers: inWorkspace(credential) }),
  deleteTest: (credential: string, testId: string) =>
    request<{ ok: true }>(`/api/workspace/tests/${encodeURIComponent(testId)}`, { method: 'DELETE', headers: inWorkspace(credential) }),
  tryChange: async (credential: string, text: string) =>
    request<TrialDto>('/api/workspace/trials', { method: 'POST', body: JSON.stringify({ text }), headers: { ...(await regionHeaders()), ...inWorkspace(credential) } }),
  runTrial: async (credential: string, trialId: string) =>
    request<TrialDto>(`/api/workspace/trials/${encodeURIComponent(trialId)}/run`, { method: 'POST', headers: { ...(await regionHeaders()), ...inWorkspace(credential) } }),
  discardTrial: (credential: string, trialId: string) =>
    request<{ ok: true }>(`/api/workspace/trials/${encodeURIComponent(trialId)}`, { method: 'DELETE', headers: inWorkspace(credential) }),
  undoChange: (credential: string) => request<{ ok: true }>('/api/workspace/undo', { method: 'POST', headers: inWorkspace(credential) }),
  deleteMessage: (credential: string, id: string) =>
    request<{ ok: true }>(`/api/workspace/messages/${encodeURIComponent(id)}`, { method: 'DELETE', headers: inWorkspace(credential) }),
};
