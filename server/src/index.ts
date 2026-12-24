/**
 * Debrief server entry. Order matters for free-tier hosting: validate config, start listening
 * immediately (so the platform's health check and the UI's wake-up poll get an answer), then
 * connect to MongoDB in the background and report `ready` once it is up.
 */
import { createServer } from 'node:http';
import { ConfigError, loadConfig, type Config } from './config/env';
import { configureLogger, logger } from './lib/logger';
import { MongoStore } from './db/mongoStore';
import { LearningService } from './learning/service';
import { CallManager, type ProviderFactory } from './calls/manager';
import { createApp } from './http/app';
import { attachSockets } from './http/socket';
import { GeminiClient } from './providers/gemini';
import { DeepgramFlux } from './providers/deepgramStt';
import { DeepgramTts, TTS_SAMPLE_RATE } from './providers/deepgramTts';
import { LiveKitMedia, LiveKitTokens } from './providers/livekit';
import { ProviderError } from './lib/errors';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}
configureLogger({ level: config.logLevel, pretty: config.nodeEnv !== 'production' });
const log = logger.child({ svc: 'debrief' });

const store = new MongoStore(log);
const learning = new LearningService(store, config.learning, log.child({ mod: 'learning' }));
const tokens = new LiveKitTokens(config.livekit);
const llm = new GeminiClient(config.gemini.apiKey, config.gemini.model, config.gemini.reviewerModel);

const providers: ProviderFactory = {
  llm,
  tokens,
  ttsSampleRate: TTS_SAMPLE_RATE,
  stt: (l) =>
    new DeepgramFlux(
      {
        apiKey: config.deepgram.apiKey,
        model: config.deepgram.sttModel,
        eotThreshold: config.deepgram.eotThreshold,
        eagerEotThreshold: config.deepgram.eagerEotThreshold,
        eotTimeoutMs: config.deepgram.eotTimeoutMs,
        keyterms: ['NovaTel', 'late fee', 'refund', 'duplicate charge', 'Unlimited Plus', 'Basic Talk', 'Essentials', 'Family Share'],
      },
      l,
    ),
  tts: (l) => new DeepgramTts(config.deepgram.apiKey, config.deepgram.ttsVoice, l),
  media: (room, l) => new LiveKitMedia(config.livekit.url, room, tokens, TTS_SAMPLE_RATE, l),
};

const calls = new CallManager(config, store, learning, providers, log.child({ mod: 'calls' }));
let ready = false;

async function deepgramPing(): Promise<void> {
  const res = await fetch('https://api.deepgram.com/v1/projects', {
    headers: { Authorization: `Token ${config.deepgram.apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new ProviderError('deepgram-stt', res.status, 'projects check failed');
}

const app = createApp({
  config,
  store,
  learning,
  calls,
  providers,
  log: log.child({ mod: 'http' }),
  isReady: () => ready && store.ready,
  startedAt: Date.now(),
  deepChecks: { mongo: () => store.ping(), livekit: () => tokens.ping(), deepgram: deepgramPing, gemini: () => llm.ping() },
});

const http = createServer(app);
attachSockets(http, config, calls, log.child({ mod: 'socket' }));

http.listen(config.port, () => {
  log.info('listening', { port: config.port, env: config.nodeEnv, version: config.appVersion, demoEnabled: config.demo.enabled });
});

void (async () => {
  await store.connect(config.mongo.uri, config.mongo.dbName);
  await learning.seedIfEmpty();
  const stale = await store.failStaleCalls(new Date(Date.now() - 5 * 60_000));
  if (stale) log.warn('marked stale calls as failed', { count: stale });
  ready = true;
  log.info('ready');
})().catch((err: unknown) => {
  log.error('startup failed', { err });
  process.exit(1);
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info('shutting down', { signal });
  const force = setTimeout(() => process.exit(0), 10_000);
  force.unref();
  await calls.shutdown();
  http.close();
  await store.disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error('unhandled rejection', { err }));
