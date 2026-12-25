/**
 * Environment loading and validation. Fails fast at startup with one readable message
 * listing every missing or malformed variable. Values are never logged.
 */

import { createHmac } from 'node:crypto';
import { DEV_REGION_KEYS, REGION_PUBLIC_KEY } from '@debrief/shared/region-keys';

export interface Config {
  nodeEnv: 'development' | 'production' | 'test';
  /** Production settings apply: NODE_ENV says so, or the host is Render. */
  isProd: boolean;
  port: number;
  clientOrigins: string[];
  mongo: { uri: string; dbName: string | undefined };
  livekit: { url: string; apiKey: string; apiSecret: string };
  deepgram: {
    apiKey: string;
    sttModel: string;
    ttsVoice: string;
    eotThreshold: number;
    eagerEotThreshold: number;
    eotTimeoutMs: number;
  };
  gemini: { apiKey: string; model: string; reviewerModel: string };
  demo: {
    enabled: boolean;
    pausedReason: string | null;
    maxCallSeconds: number;
    maxConcurrentCalls: number;
    callsPerIpHour: number;
    callsPerIpDay: number;
    callsPerDay: number;
    idleSeconds: number;
  };
  workspaces: { perIpDay: number; max: number };
  learning: {
    enabled: boolean;
    maxGuidelines: number;
    maxGuidelineChars: number;
    cooldownMinutes: number;
  };
  /** Replays that prove a guideline before it goes live. */
  replay: { requestsPerDay: number; runsPerOwnerDay: number; runsPerDemoDay: number; gapMs: number };
  /** Live calls only where the free AI plan may be used (shared/src/region.ts). Turn off only with a paid Gemini plan. */
  region: { gate: boolean; publicKey: string };
  secrets: { healthToken: string | null; adminToken: string | null; ipHashSalt: string };
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  appVersion: string;
}

type Env = Record<string, string | undefined>;

class EnvReader {
  readonly problems: string[] = [];
  constructor(private readonly env: Env) {}

  required(name: string, hint: string): string {
    const v = this.env[name]?.trim();
    if (!v) {
      this.problems.push(`${name} is missing — ${hint}`);
      return '';
    }
    return v;
  }

  optional(name: string, fallback: string): string {
    const v = this.env[name]?.trim();
    return v ? v : fallback;
  }

  int(name: string, fallback: number, min: number, max: number): number {
    const raw = this.env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      this.problems.push(`${name} must be an integer between ${min} and ${max}`);
      return fallback;
    }
    return n;
  }

  num(name: string, fallback: number, min: number, max: number): number {
    const raw = this.env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) {
      this.problems.push(`${name} must be a number between ${min} and ${max}`);
      return fallback;
    }
    return n;
  }

  bool(name: string, fallback: boolean): boolean {
    const raw = this.env[name]?.trim().toLowerCase();
    if (!raw) return fallback;
    if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
    if (['0', 'false', 'no', 'off'].includes(raw)) return false;
    this.problems.push(`${name} must be true or false`);
    return fallback;
  }
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration — fix these environment variables (see .env.example):\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: Env = process.env): Config {
  const r = new EnvReader(env);
  const nodeEnvRaw = r.optional('NODE_ENV', 'development');
  const nodeEnv = (['development', 'production', 'test'].includes(nodeEnvRaw) ? nodeEnvRaw : 'development') as Config['nodeEnv'];
  if (nodeEnv !== nodeEnvRaw) r.problems.push('NODE_ENV must be development, production or test');
  // Render sets RENDER itself, so a forgotten NODE_ENV can't bring the development defaults to a public server.
  const isProd = nodeEnv === 'production' || Boolean(env.RENDER);

  const clientOrigins = r
    .optional('CLIENT_URL', 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  for (const o of clientOrigins) {
    if (!/^https?:\/\/[^/]+$/.test(o)) r.problems.push(`CLIENT_URL entry "${o}" must be an origin like https://app.example.com`);
  }

  const mongoUri = r.required('MONGODB_URI', 'MongoDB Atlas connection string');
  if (mongoUri && !/^mongodb(\+srv)?:\/\//.test(mongoUri)) r.problems.push('MONGODB_URI must start with mongodb:// or mongodb+srv://');

  const livekitUrl = r.required('LIVEKIT_URL', 'LiveKit Cloud project URL (wss://…livekit.cloud)');
  if (livekitUrl && !/^wss?:\/\//.test(livekitUrl)) r.problems.push('LIVEKIT_URL must start with wss://');

  const logLevelRaw = r.optional('LOG_LEVEL', isProd ? 'info' : 'debug');
  const logLevel = (['debug', 'info', 'warn', 'error'].includes(logLevelRaw) ? logLevelRaw : 'info') as Config['logLevel'];

  const livekitSecret = r.required('LIVEKIT_API_SECRET', 'LiveKit API secret');
  // Any stable secret works as the salt. Deriving it means one setting fewer to manage.
  const ipHashSalt = r.optional('IP_HASH_SALT', createHmac('sha256', livekitSecret).update('debrief ip hash salt').digest('hex'));

  const regionGate = r.bool('REGION_GATE', true);

  const config: Config = {
    nodeEnv,
    isProd,
    port: r.int('PORT', 3001, 1, 65535),
    clientOrigins,
    mongo: { uri: mongoUri, dbName: env.MONGODB_DB_NAME?.trim() || (isProd ? 'debrief' : 'debrief-dev') },
    livekit: {
      url: livekitUrl,
      apiKey: r.required('LIVEKIT_API_KEY', 'LiveKit API key'),
      apiSecret: livekitSecret,
    },
    deepgram: {
      apiKey: r.required('DEEPGRAM_API_KEY', 'Deepgram API key (speech-to-text and text-to-speech)'),
      sttModel: r.optional('DEEPGRAM_STT_MODEL', 'flux-general-en'),
      ttsVoice: r.optional('DEEPGRAM_TTS_VOICE', 'aura-2-thalia-en'),
      eotThreshold: r.num('STT_EOT_THRESHOLD', 0.55, 0.5, 0.9),
      eagerEotThreshold: r.num('STT_EAGER_EOT_THRESHOLD', 0.35, 0.3, 0.9),
      eotTimeoutMs: r.int('STT_EOT_TIMEOUT_MS', 3000, 500, 10000),
    },
    gemini: {
      apiKey: r.required('GEMINI_API_KEY', 'Google AI Studio API key'),
      model: r.optional('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
      reviewerModel: r.optional('GEMINI_REVIEWER_MODEL', 'gemini-3.6-flash'),
    },
    demo: {
      enabled: r.bool('DEMO_ENABLED', true),
      pausedReason: env.DEMO_PAUSED_REASON?.trim() || null,
      maxCallSeconds: r.int('CALL_MAX_SECONDS', 180, 30, 900),
      maxConcurrentCalls: r.int('MAX_CONCURRENT_CALLS', 3, 1, 20),
      callsPerIpHour: r.int('CALLS_PER_IP_HOUR', 6, 1, 1000),
      callsPerIpDay: r.int('CALLS_PER_IP_DAY', 20, 1, 10000),
      callsPerDay: r.int('CALLS_PER_DAY', 200, 1, 100000),
      idleSeconds: r.int('IDLE_SECONDS', 40, 10, 300),
    },
    workspaces: {
      perIpDay: r.int('WORKSPACES_PER_IP_DAY', 5, 1, 1000),
      // The free database holds 512 MB; a full workspace takes about 2 MB.
      max: r.int('MAX_WORKSPACES', 150, 1, 10000),
    },
    learning: {
      enabled: r.bool('LEARNING_ENABLED', true),
      maxGuidelines: r.int('MAX_GUIDELINES', 8, 1, 30),
      maxGuidelineChars: r.int('MAX_GUIDELINE_CHARS', 240, 40, 1000),
      cooldownMinutes: r.int('LEARNING_COOLDOWN_MINUTES', 10, 0, 1440),
    },
    replay: {
      requestsPerDay: r.int('REPLAY_REQUESTS_PER_DAY', 300, 0, 100000),
      runsPerOwnerDay: r.int('REPLAYS_PER_OWNER_DAY', 4, 0, 1000),
      runsPerDemoDay: r.int('REPLAYS_PER_DEMO_DAY', 4, 0, 1000),
      gapMs: r.int('REPLAY_GAP_MS', 1500, 0, 60000),
    },
    region: { gate: regionGate, publicKey: isProd ? REGION_PUBLIC_KEY : DEV_REGION_KEYS.public },
    secrets: {
      healthToken: env.HEALTH_TOKEN?.trim() || null,
      adminToken: env.ADMIN_TOKEN?.trim() || null,
      ipHashSalt,
    },
    logLevel,
    appVersion: env.RENDER_GIT_COMMIT?.slice(0, 7) || env.APP_VERSION || 'dev',
  };

  if (config.deepgram.eagerEotThreshold > config.deepgram.eotThreshold) {
    r.problems.push('STT_EAGER_EOT_THRESHOLD must be ≤ STT_EOT_THRESHOLD');
  }
  if (r.problems.length) throw new ConfigError(r.problems);
  return config;
}
