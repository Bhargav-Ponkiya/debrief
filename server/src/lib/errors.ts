import type { ApiErrorBody, ErrorCode } from '@debrief/shared';
import { redact } from './logger';

export type Provider = 'gemini' | 'deepgram-stt' | 'deepgram-tts' | 'livekit' | 'mongo';

/** An error with a visitor-facing code. `detail` is safe to show in "technical details". */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    readonly httpStatus = 500,
    readonly retryAfterSec?: number,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'AppError';
  }

  toBody(): ApiErrorBody {
    return { code: this.code, ...(this.detail ? { detail: this.detail } : {}), ...(this.retryAfterSec ? { retryAfterSec: this.retryAfterSec } : {}) };
  }
}

/** Failure reported by an upstream provider, with enough data to classify it. */
export class ProviderError extends Error {
  constructor(
    readonly provider: Provider,
    readonly status: number | null,
    message: string,
    /** Provider-specific code such as `quota_exceeded` or `API_KEY_INVALID`. */
    readonly providerCode?: string,
  ) {
    super(redact(message).slice(0, 300));
    this.name = 'ProviderError';
  }

  /** Worth retrying once (transient overload, rate limit, network). */
  get transient(): boolean {
    if (this.status === null) return true;
    if (this.status === 429 && this.providerCode !== 'quota_exceeded') return true;
    return this.status >= 500;
  }
}

const isVoice = (p: Provider) => p === 'deepgram-stt' || p === 'deepgram-tts';

/** Maps any thrown value to the code a visitor should see. */
export function classifyError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ProviderError) {
    const { provider, status, providerCode } = err;
    const detail = `${provider}${status ? ` HTTP ${status}` : ''}${providerCode ? ` ${providerCode}` : ''}`;
    if (provider === 'gemini') {
      if (status === 404 || providerCode === 'not_found' || providerCode === 'model_not_found') return new AppError('LLM_MODEL_RETIRED', detail, 503);
      if (status === 401 || status === 403 || providerCode === 'API_KEY_INVALID' || providerCode === 'authentication') return new AppError('LLM_AUTH', detail, 503);
      if (status === 402 || status === 429 || providerCode === 'quota_exceeded') return new AppError('LLM_QUOTA', detail, 503, 60);
      return new AppError('LLM_UNAVAILABLE', detail, 503, 30);
    }
    if (isVoice(provider)) {
      if (status === 401 || status === 403) return new AppError('VOICE_AUTH', detail, 503);
      if (status === 402 || status === 429) return new AppError('VOICE_QUOTA', detail, 503);
      return new AppError('VOICE_UNAVAILABLE', detail, 503, 30);
    }
    if (provider === 'livekit') {
      if (status === 401 || status === 403 || status === 429) return new AppError('RTC_FAILED', detail, 503);
      return new AppError('RTC_FAILED', detail, 503, 30);
    }
    return new AppError('SERVER_ERROR', detail, 503, 30);
  }
  return new AppError('INTERNAL', undefined, 500);
}
