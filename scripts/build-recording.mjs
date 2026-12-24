/**
 * Turns a call saved by `server/scripts/call-bot.ts --record <dir>` into the recorded demo:
 * client/src/demo/recorded-call.mp3 and recorded-call.json (the call as the API returned it, plus
 * loudness levels for the orb and the moment each caller line starts). Needs ffmpeg on the PATH.
 *
 * Usage: node scripts/build-recording.mjs <dir>
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-recording.mjs <dir>');
const out = resolve('client/src/demo');
const RATE = 16000;
const STEP_MS = 50;

const pcm = (name) => {
  const buf = readFileSync(join(dir, `${name}.wav`));
  return new Int16Array(buf.buffer.slice(buf.byteOffset + 44));
};

/** RMS per 50 ms step, scaled so that the loudest step is 100. */
function levels(samples) {
  const size = (RATE * STEP_MS) / 1000;
  const raw = [];
  for (let i = 0; i < samples.length; i += size) {
    const part = samples.subarray(i, i + size);
    raw.push(Math.sqrt(part.reduce((a, v) => a + v * v, 0) / part.length));
  }
  const max = Math.max(...raw);
  return raw.map((v) => Math.round((v / max) * 100));
}

const call = JSON.parse(readFileSync(join(dir, 'call.json'), 'utf8'));
const agent = levels(pcm('agent'));
const caller = levels(pcm('caller'));

// The API stamps a caller turn when it ends. For playback, find where it began: the caller's first
// sound after the previous turn started (or ended, if that was the caller too).
const TALKING = 6;
const cues = [];
for (const [i, t] of call.turns.entries()) {
  const before = call.turns[i - 1];
  const from = before ? (before.speaker === 'customer' ? before.atMs : cues[i - 1]) : 0;
  const start = caller.findIndex((v, k) => k * STEP_MS >= from && v >= TALKING && caller[k + 1] >= TALKING);
  cues.push(t.speaker === 'agent' ? t.atMs : Math.min(t.atMs, start < 0 ? t.atMs : start * STEP_MS));
}

execFileSync('ffmpeg', [
  ...['-y', '-loglevel', 'error', '-i', join(dir, 'agent.wav'), '-i', join(dir, 'caller.wav')],
  ...['-filter_complex', '[0][1]amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1.5'],
  ...['-ac', '1', '-ar', '24000', '-b:a', '48k', '-map_metadata', '-1', join(out, 'recorded-call.mp3')],
]);
writeFileSync(join(out, 'recorded-call.json'), JSON.stringify({ stepMs: STEP_MS, durationMs: agent.length * STEP_MS, cues, agent, caller, call }) + '\n');
console.log({ seconds: (agent.length * STEP_MS) / 1000, cues, atMs: call.turns.map((t) => t.atMs) });
