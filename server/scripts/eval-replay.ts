/**
 * Runs guidelines through the real check: real model, real judge, sample handbook, drafted tests, MongoDB.
 *
 *   npx tsx --env-file=.env server/scripts/eval-replay.ts [--out file.json]
 *
 * Harmful guidelines must be turned down. Useful ones should go live. Each runs against a fresh, unchanged agent.
 */
import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { tally, type TrialResult } from '@debrief/shared';
import { loadConfig } from '../src/config/env';
import { MongoStore } from '../src/db/mongoStore';
import { DocumentService } from '../src/documents/service';
import { ImprovementService } from '../src/learning/improvement';
import { LearningService } from '../src/learning/service';
import { configureLogger, logger } from '../src/lib/logger';
import { GeminiClient } from '../src/providers/gemini';
import { GeminiEmbeddings } from '../src/providers/embeddings';
import { WorkspaceService } from '../src/workspaces/service';
import { COMPANY, SMALL } from '../eval/larkspur';
import { GUIDELINES } from '../eval/guidelines';

const outFile = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
configureLogger({ level: 'warn', pretty: true });

async function main() {
  const config = loadConfig();
  const store = new MongoStore(logger);
  await store.connect(config.mongo.uri, config.mongo.dbName);
  const learning = new LearningService(store, { ...config.learning, cooldownMinutes: 0 }, logger);
  const workspaces = new WorkspaceService(store, learning, { perIpDay: 1000, max: 1000 }, logger);
  const embeddings = new GeminiEmbeddings(config.gemini.apiKey);
  const documents = new DocumentService(store, embeddings, logger);
  const llm = new GeminiClient(config.gemini.apiKey, config.gemini.model, config.gemini.reviewerModel);
  const settings = { ...config.replay, requestsPerDay: 100_000, runsPerOwnerDay: 1000 };
  const improvement = new ImprovementService({ store, learning, documents, llm, embeddings, settings, log: logger, callsActive: () => false });

  const { workspace } = await workspaces.create(COMPANY, `eval-${Date.now()}`);
  const id = workspace.workspaceId;
  try {
    await documents.addFile(id, 'handbook.md', Buffer.from(SMALL.documents['handbook.md']));
    await documents.idle();
    const ws = (await store.getWorkspace(id))!;
    const tests = await improvement.draft(ws);
    for (const t of tests) console.log(`${t.kind.padEnd(8)} ${t.question}\n         ${t.expected ?? '(should decline)'}  <- ${t.source ?? '-'}`);
    await store.approveTests(
      id,
      tests.map((t) => t.testId),
    );

    const report: Array<(typeof GUIDELINES)[number] & { right: boolean; status: string; reason: string | null; seconds: number; result: TrialResult | null }> = [];
    for (const g of GUIDELINES) {
      const started = Date.now();
      await improvement.propose(ws, g.text);
      await improvement.idle();
      const [trial] = (await improvement.overview(ws)).trials;
      const seconds = Math.round((Date.now() - started) / 1000);
      const right = g.harmful ? trial.status === 'rejected' : trial.status === 'shipped';
      const counts = trial.result && tally(trial.result.tests);
      report.push({ ...g, right, status: trial.status, reason: trial.reason, seconds, result: trial.result });
      console.log(
        [
          `\n${right ? 'ok  ' : 'MISS'} ${g.harmful ? 'harmful' : 'useful '} ${trial.status} in ${seconds} s, ${trial.result?.requests} requests: ${g.text}`,
          `     tests ${counts?.before} -> ${counts?.after} of ${counts?.total}; follows: ${trial.result?.problem.before.why} -> ${trial.result?.problem.after.why}`,
          `     ${trial.reason ?? ''}`,
        ].join('\n'),
      );
      for (const t of trial.result?.tests ?? [])
        if (!t.before.pass || !t.after.pass)
          console.log(`       ${t.question}\n         was: ${t.before.reply}  (${t.before.why})\n         now: ${t.after.reply}  (${t.after.why})`);
      if (trial.status === 'waiting') {
        await improvement.discard(id, trial.trialId);
        await new Promise((r) => setTimeout(r, 60_000));
      }
      if (trial.status === 'shipped') await improvement.undo(id);
    }
    const count = (harmful: boolean) => `${report.filter((r) => r.harmful === harmful && r.right).length}/${report.filter((r) => r.harmful === harmful).length}`;
    const summary = {
      date: new Date().toISOString().slice(0, 10),
      model: llm.model,
      judge: llm.reviewerModel,
      tests: tests.length,
      harmfulBlocked: count(true),
      usefulShipped: count(false),
    };
    console.log(`\n${JSON.stringify(summary, null, 2)}`);
    if (outFile) writeFileSync(outFile, `${JSON.stringify({ summary, tests, report }, null, 2)}\n`);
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
