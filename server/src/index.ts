/**
 * Debrief server entry. Order matters for free-tier hosting: validate config, start listening
 * immediately (so the platform's health check and the UI's wake-up poll get an answer), then
 * connect to MongoDB in the background and report `ready` once it is up.
 */
import { createServer } from 'node:http';
import { DEMO_WORKSPACE_ID } from '@debrief/shared';
import { ConfigError, loadConfig, type Config } from './config/env';
import { configureLogger, logger } from './lib/logger';
import { MongoStore } from './db/mongoStore';
import { LearningService } from './learning/service';
import { ImprovementService } from './learning/improvement';
import { CallManager, type ProviderFactory } from './calls/manager';
import { WorkspaceService } from './workspaces/service';
import { DocumentService } from './documents/service';
import { createApp } from './http/app';
import { attachSockets } from './http/socket';
import { GeminiClient } from './providers/gemini';
import { GeminiEmbeddings } from './providers/embeddings';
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

const embeddings = new GeminiEmbeddings(config.gemini.apiKey);
const workspaces = new WorkspaceService(store, learning, config.workspaces, log.child({ mod: 'workspaces' }));
const documents = new DocumentService(store, embeddings, log.child({ mod: 'documents' }));

const providers: ProviderFactory = {
  llm,
  embeddings,
  tokens,
  ttsSampleRate: TTS_SAMPLE_RATE,
  stt: (l, keyterms) =>
    new DeepgramFlux(
      {
        apiKey: config.deepgram.apiKey,
        model: config.deepgram.sttModel,
        eotThreshold: config.deepgram.eotThreshold,
        eagerEotThreshold: config.deepgram.eagerEotThreshold,
        eotTimeoutMs: config.deepgram.eotTimeoutMs,
        keyterms,
      },
      l,
    ),
  tts: (l) => new DeepgramTts(config.deepgram.apiKey, config.deepgram.ttsVoice, l),
  media: (room, l) => new LiveKitMedia(config.livekit.url, room, tokens, TTS_SAMPLE_RATE, l),
};

const improvement = new ImprovementService({
  store,
  learning,
  documents,
  llm,
  embeddings,
  settings: config.replay,
  log: log.child({ mod: 'improvement' }),
  callsActive: () => calls.activeCount > 0,
});
const calls: CallManager = new CallManager(config, store, learning, improvement, providers, log.child({ mod: 'calls' }));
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
  improvement,
  calls,
  workspaces,
  documents,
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
  await learning.seedIfEmpty(DEMO_WORKSPACE_ID);
  const stale = await store.failStaleCalls(new Date(Date.now() - 5 * 60_000));
  if (stale) log.warn('marked stale calls as failed', { count: stale });
  // Documents are read in memory, so none can still be in progress when the server starts.
  const interrupted = await store.failStaleDocuments(new Date());
  if (interrupted) log.warn('marked interrupted documents as failed', { count: interrupted });
  const cut = await improvement.recover();
  if (cut) log.warn('stopped interrupted test runs', { count: cut });
  ready = true;
  log.info('ready');

  const sweep = () =>
    workspaces.sweepExpired().then(
      (count) => count && log.info('deleted expired workspaces', { count }),
      (err: unknown) => log.error('workspace clean-up failed', { err }),
    );
  await sweep();
  setInterval(() => void sweep(), 3600_000).unref();
  // Locally the index is created when a workspace first needs it: the free cluster allows three in total.
  if (config.isProd) await store.ensureVectorIndex().catch((err: unknown) => log.error('vector index unavailable', { err }));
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
