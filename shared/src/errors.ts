/**
 * Every failure a visitor can hit maps to one of these codes. The server sends the
 * code; the client looks up the human copy here. Keeping both in one place means
 * a new failure mode cannot ship without a message and a next step.
 */
export const ERROR_CODES = [
  'DEMO_PAUSED',
  'REGION_RESTRICTED',
  'RATE_LIMITED',
  'DAILY_LIMIT',
  'CAPACITY_FULL',
  'SERVER_UNREACHABLE',
  'SERVER_ERROR',
  'MIC_DENIED',
  'MIC_NOT_FOUND',
  'MIC_IN_USE',
  'BROWSER_UNSUPPORTED',
  'LLM_QUOTA',
  'LLM_AUTH',
  'LLM_MODEL_RETIRED',
  'LLM_UNAVAILABLE',
  'VOICE_QUOTA',
  'VOICE_AUTH',
  'VOICE_UNAVAILABLE',
  'RTC_FAILED',
  'NETWORK_LOST',
  'CALL_NOT_FOUND',
  'CALL_TIME_LIMIT',
  'ANALYSIS_FAILED',
  'INVALID_REQUEST',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorInfo {
  title: string;
  body: string;
  /** What the visitor can do next. */
  next: string;
  /** Whether a "Try again" button makes sense. */
  retryable: boolean;
  /** Failure caused by a free-tier quota or account state of a third-party service. */
  freeTier?: boolean;
}

const FREE_TIER_NOTE = 'This portfolio demo runs on free tiers of third-party AI services, so it can occasionally hit their limits.';

export const ERROR_INFO: Record<ErrorCode, ErrorInfo> = {
  DEMO_PAUSED: {
    title: 'The live demo is paused',
    body: 'Calls are switched off for now, usually to stay inside free-tier limits.',
    next: 'You can still read how it works below, or check back later.',
    retryable: false,
    freeTier: true,
  },
  REGION_RESTRICTED: {
    title: 'Live calls aren’t available in your region',
    body: 'The free Google AI plan behind live calls can’t serve every country, including the EEA, UK and Switzerland.',
    next: 'You can hear a real recorded call and its review instead.',
    retryable: false,
  },
  RATE_LIMITED: {
    title: 'That’s a lot of calls in a short time',
    body: 'To keep the demo fair for everyone, each visitor gets a few calls per hour.',
    next: 'Please try again in a little while.',
    retryable: false,
  },
  DAILY_LIMIT: {
    title: 'Today’s demo quota is used up',
    body: `The demo has a daily call budget. ${FREE_TIER_NOTE}`,
    next: 'It resets at midnight UTC. Please come back tomorrow.',
    retryable: false,
    freeTier: true,
  },
  CAPACITY_FULL: {
    title: 'All lines are busy',
    body: 'A few people are on calls right now and the free server only handles a handful at once.',
    next: 'Wait a minute and try again.',
    retryable: true,
  },
  SERVER_UNREACHABLE: {
    title: 'Can’t reach the server',
    body: 'The backend didn’t answer. It may still be waking up, or your connection dropped.',
    next: 'Check your connection, then try again.',
    retryable: true,
  },
  SERVER_ERROR: {
    title: 'The server hit a problem',
    body: 'Something went wrong on our side.',
    next: 'Try again. If it keeps happening, the demo may be temporarily down.',
    retryable: true,
  },
  MIC_DENIED: {
    title: 'Microphone access is blocked',
    body: 'The agent needs to hear you, but the browser denied microphone access.',
    next: 'Click the lock or camera icon in the address bar, allow the microphone, then try again.',
    retryable: true,
  },
  MIC_NOT_FOUND: {
    title: 'No microphone found',
    body: 'Your device doesn’t seem to have a working microphone.',
    next: 'Plug in a headset or try on your phone.',
    retryable: true,
  },
  MIC_IN_USE: {
    title: 'Your microphone is busy',
    body: 'Another app or tab is using the microphone.',
    next: 'Close the other app (Zoom, Meet, another tab), then try again.',
    retryable: true,
  },
  BROWSER_UNSUPPORTED: {
    title: 'This browser can’t make voice calls',
    body: 'The demo needs WebRTC and microphone access over HTTPS.',
    next: 'Use a recent Chrome, Edge, Safari or Firefox.',
    retryable: false,
  },
  LLM_QUOTA: {
    title: 'The AI model is out of free quota',
    body: `The language model’s free-tier limit has been reached. ${FREE_TIER_NOTE}`,
    next: 'Per-minute limits clear in about a minute; daily limits reset at midnight Pacific time.',
    retryable: true,
    freeTier: true,
  },
  LLM_AUTH: {
    title: 'The AI model is unavailable',
    body: `The language model rejected the demo’s credentials (an expired or disabled free-tier key). ${FREE_TIER_NOTE}`,
    next: 'This needs a fix from the owner. Please check back later.',
    retryable: false,
    freeTier: true,
  },
  LLM_MODEL_RETIRED: {
    title: 'The AI model was retired',
    body: 'The model this demo uses is no longer offered by the provider.',
    next: 'This needs a fix from the owner. Please check back later.',
    retryable: false,
    freeTier: true,
  },
  LLM_UNAVAILABLE: {
    title: 'The AI model is overloaded',
    body: 'The language model provider is busy or briefly down.',
    next: 'Try again in a minute.',
    retryable: true,
  },
  VOICE_QUOTA: {
    title: 'The voice service is out of free credit',
    body: `Speech recognition or the agent’s voice ran out of free-tier credit or capacity. ${FREE_TIER_NOTE}`,
    next: 'This needs a fix from the owner. Please check back later.',
    retryable: false,
    freeTier: true,
  },
  VOICE_AUTH: {
    title: 'The voice service is unavailable',
    body: `The speech provider rejected the demo’s credentials. ${FREE_TIER_NOTE}`,
    next: 'This needs a fix from the owner. Please check back later.',
    retryable: false,
    freeTier: true,
  },
  VOICE_UNAVAILABLE: {
    title: 'The voice service didn’t respond',
    body: 'Speech recognition or speech synthesis is briefly unavailable.',
    next: 'Try again in a minute.',
    retryable: true,
  },
  RTC_FAILED: {
    title: 'The audio connection failed',
    body: 'We couldn’t set up the real-time audio link. Strict firewalls and some VPNs block it.',
    next: 'Try another network (or turn off the VPN), then try again.',
    retryable: true,
    freeTier: true,
  },
  NETWORK_LOST: {
    title: 'The connection dropped',
    body: 'We lost contact with the server during the call.',
    next: 'Check your connection, then start a new call.',
    retryable: true,
  },
  CALL_NOT_FOUND: {
    title: 'Call not found',
    body: 'This call doesn’t exist or belongs to another browser session. Calls are kept for 30 days.',
    next: 'Start a new call from the home page.',
    retryable: false,
  },
  CALL_TIME_LIMIT: {
    title: 'Demo time limit reached',
    body: 'Demo calls are capped to keep the free tier healthy.',
    next: 'Your call is being reviewed now.',
    retryable: false,
  },
  ANALYSIS_FAILED: {
    title: 'The review couldn’t finish',
    body: 'The call ended normally, but the AI review failed.',
    next: 'Your transcript is saved. Try another call in a moment.',
    retryable: false,
  },
  INVALID_REQUEST: {
    title: 'That request wasn’t valid',
    body: 'The app sent something the server didn’t expect.',
    next: 'Refresh the page and try again.',
    retryable: true,
  },
  INTERNAL: {
    title: 'Something went wrong',
    body: 'An unexpected error happened.',
    next: 'Refresh the page and try again.',
    retryable: true,
  },
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

/** Wire shape for every error the server returns (HTTP body and socket payload). */
export interface ApiErrorBody {
  code: ErrorCode;
  /** Optional detail for logs or the "technical details" disclosure. Never contains secrets. */
  detail?: string;
  /** Seconds until retrying makes sense (rate limits, quotas). */
  retryAfterSec?: number;
}
