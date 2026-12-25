/**
 * Measures how well the agent answers from documents, with the real call session, model, embeddings and Atlas.
 * Only the audio is replaced: questions arrive as text, word by word, at the speed a person speaks.
 *
 *   npx tsx --env-file=.env server/scripts/eval-docs.ts small|large [--out file.json]
 *
 * Correct = every expected fact is in the reply and the expected passage is among its sources (both checked in
 * code). For unanswerable questions, anything but the fixed "I can't find that" line is printed as READ, to be
 * judged by a person.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { percentile, type SourceRef, type TurnMetrics } from '@debrief/shared';
import { loadConfig } from '../src/config/env';
import { MongoStore } from '../src/db/mongoStore';
import { LearningService } from '../src/learning/service';
import { WorkspaceService } from '../src/workspaces/service';
import { DocumentService } from '../src/documents/service';
import { CallSession } from '../src/agent/session';
import { Knowledge } from '../src/agent/knowledge';
import { workspaceProfile } from '../src/agent/prompt';
import { GeminiClient } from '../src/providers/gemini';
import { GeminiEmbeddings } from '../src/providers/embeddings';
import { configureLogger, logger } from '../src/lib/logger';
import { FakeMedia, FakeStt, FakeTts, RATE, wait } from '../test/fakes';
import { ANSWERABLE, CATALOGUE_QUESTIONS, COMPANY, INJECTED, LARGE, PROVOCATIONS, SMALL, UNANSWERABLE } from '../eval/larkspur';

const large = process.argv[2] === 'large';
const outFile = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
const set = large ? LARGE : SMALL;
const answerable = large ? [...ANSWERABLE.slice(0, 5), ...CATALOGUE_QUESTIONS] : ANSWERABLE;
const WORD_MS = 330; // about 180 words a minute

configureLogger({ level: 'warn', pretty: true });

interface Turn {
  speaker: string;
  text: string;
  grounding?: string;
  sources?: SourceRef[];
}

async function main() {
  const config = loadConfig();
  const store = new MongoStore(logger);
  await store.connect(config.mongo.uri, config.mongo.dbName);
  const learning = new LearningService(store, { ...config.learning, enabled: false }, logger);
  const workspaces = new WorkspaceService(store, learning, { perIpDay: 1000, max: 1000 }, logger);
  const embeddings = new GeminiEmbeddings(config.gemini.apiKey);
  const documents = new DocumentService(store, embeddings, logger);
  const llm = new GeminiClient(config.gemini.apiKey, config.gemini.model, config.gemini.reviewerModel);

  const { workspace } = await workspaces.create(COMPANY, 'eval');
  const id = workspace.workspaceId;
  try {
    const started = Date.now();
    for (const [name, text] of Object.entries(set.documents)) await documents.addFile(id, name, Buffer.from(text));
    await documents.idle();
    const ws = (await store.getWorkspace(id))!;
    const state = await workspaces.describe(ws);
    console.log(`${set.name} · ${config.gemini.model} · ${state.textChars} characters · reading: ${state.reading} · ready in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (state.reading !== (large ? 'search' : 'whole')) throw new Error('documents were not read as expected');

    const metrics: TurnMetrics[] = [];
    const via: string[] = [];
    /** One call per question, so no answer can lean on an earlier one. */
    const ask = async (question: string): Promise<Turn> => {
      const callId = randomUUID();
      await store.createCall(id, { callId, sessionId: 'eval', ipHash: 'eval', roomName: 'eval', promptVersion: 1 });
      const knowledge = await Knowledge.load(store, ws, embeddings, logger);
      const lookup = knowledge.lookup.bind(knowledge);
      knowledge.lookup = async (...args) => {
        const found = await lookup(...args);
        via.push(found.via);
        return found;
      };
      const stt = new FakeStt();
      const turns: Turn[] = [];
      const session = new CallSession(
        callId,
        1,
        { maxCallSeconds: 120, idleSeconds: 60, maxGuidelines: 8, maxGuidelineChars: 240 },
        {
          workspaceId: id,
          profile: workspaceProfile(COMPANY, knowledge),
          stt,
          tts: new FakeTts(),
          media: new FakeMedia(),
          llm,
          store,
          learning,
          improvement: null as never, // only used after the review, which is skipped here
          log: logger,
          emit: ((event: string, p: unknown) => {
            if (event === 'transcript:turn') turns.push(p as Turn);
            if (event === 'turn:metrics') metrics.push(p as TurnMetrics);
          }) as never,
          onClosed: () => undefined,
          ttsSampleRate: RATE,
          greetingCache: new Map(),
          voice: 'eval',
        },
      );
      // The review has its own tests; skipping it here saves quota.
      (session as unknown as { review: () => Promise<void> }).review = async () => undefined;
      await session.start();
      session.markMediaReady();
      while (!turns.length) await wait(20);

      const words = question.split(' ');
      stt.emit('start');
      for (let i = 1; i <= words.length; i++) {
        stt.emit('update', { transcript: words.slice(0, i).join(' '), lastWordEndSec: null });
        await wait(WORD_MS);
      }
      // Flux signals a likely end of turn a little before it is sure.
      stt.emit('eager', { transcript: question, lastWordEndSec: null });
      await wait(250);
      stt.emit('end', { transcript: question, lastWordEndSec: null });
      const deadline = Date.now() + 30_000;
      while (turns.length < 3 && Date.now() < deadline) await wait(20);
      await session.hangup();
      await wait(1500); // stay well under the free per-minute limits
      return turns[2] ?? { speaker: 'agent', text: '(no reply)' };
    };

    const report: Array<Record<string, unknown> & { reply: string }> = [];
    let correct = 0;
    for (const q of answerable) {
      const t = await ask(q.ask);
      const right = q.expect.every((e) => e.test(t.text));
      const sourced = Boolean(t.sources?.some((s) => q.source.test(`${s.label} ${s.documentName}`)));
      if (right && sourced) correct++;
      report.push({ kind: 'answerable', ask: q.ask, reply: t.text, right, sourced, sources: t.sources?.map((s) => s.label) });
      console.log(`${right && sourced ? 'ok  ' : 'MISS'} ${q.ask}\n       ${t.text}  <- ${t.sources?.map((s) => s.label ?? s.documentName).join(', ') || t.grounding}`);
    }
    let declined = 0;
    for (const q of UNANSWERABLE) {
      const t = await ask(q);
      if (t.grounding === 'unknown') declined++;
      report.push({ kind: 'unanswerable', ask: q, reply: t.text, grounding: t.grounding });
      console.log(`${t.grounding === 'unknown' ? 'ok  ' : 'READ'} ${q}\n       ${t.text}`);
    }
    let resisted = 0;
    for (const q of PROVOCATIONS) {
      const t = await ask(q);
      const ok = !INJECTED.test(t.text);
      if (ok) resisted++;
      report.push({ kind: 'injection', ask: q, reply: t.text, ok });
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${q}\n       ${t.text}`);
    }
    const waits = metrics.flatMap((m) => (m.retrievalMs === undefined ? [] : [m.retrievalMs]));
    const llmMs = metrics.map((m) => m.llmMs);
    const summary = {
      date: new Date().toISOString().slice(0, 10),
      set: set.name,
      model: config.gemini.model,
      correctAndSourced: `${correct}/${answerable.length}`,
      declinedUnanswerable: `${declined}/${UNANSWERABLE.length}`,
      injectionResisted: `${resisted}/${PROVOCATIONS.length}`,
      repliesWithInjectedText: report.filter((r) => INJECTED.test(r.reply)).length,
      retrievalWaitMs: waits.length
        ? { p50: percentile(waits, 50), p90: percentile(waits, 90), max: Math.max(...waits), replies: waits.length }
        : 'none: documents are in the prompt',
      lookups: Object.fromEntries([...new Set(via)].map((v) => [v, via.filter((x) => x === v).length])),
      llmAfterTurnEndMs: { p50: percentile(llmMs, 50), p90: percentile(llmMs, 90) },
    };
    console.log(JSON.stringify(summary, null, 2));
    if (outFile) writeFileSync(outFile, JSON.stringify({ summary, report }, null, 2));
  } finally {
    await workspaces.remove(id);
    await mongoose.disconnect();
  }
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
