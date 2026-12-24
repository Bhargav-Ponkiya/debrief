/**
 * Headless caller for end-to-end tests and latency measurement.
 *
 * Joins a real call as the customer over LiveKit, plays 16 kHz mono WAV lines in real time
 * (with continuous silence between them, like a real microphone), and measures
 *   perceived latency = last voiced audio frame sent → first agent audio frame received,
 * which includes WebRTC transit both ways but not a browser's playout buffer.
 *
 * Usage: tsx scripts/call-bot.ts --api http://localhost:3001 --wav dir --lines a,b,c [--barge 2] [--out results.json]
 *        --document file.md [--company "Name"]  calls a new workspace that holds this document, and deletes it afterwards
 *        --origin https://site  the deployed site that --api belongs to
 *        --record dir  also saves caller.wav, agent.wav (same length, starting when the line opened) and call.json
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room, RoomEvent, TrackKind, TrackPublishOptions, TrackSource, type RemoteTrack } from '@livekit/rtc-node';
import { io } from 'socket.io-client';
import { DEV_REGION_KEYS } from '@debrief/shared/region-keys';
import { attestRegion } from '../../client/api/region';
import {
  FILENAME_HEADER,
  REGION_HEADER,
  SESSION_HEADER,
  WORKSPACE_HEADER,
  type CallDetailDto,
  type CreateWorkspaceResponse,
  type StartCallResponse,
  type WorkspaceDto,
} from '@debrief/shared';

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const API = arg('api', 'http://localhost:3001')!;
const WAV_DIR = arg('wav')!;
const LINES = (arg('lines') ?? '').split(',').filter(Boolean);
const BARGE_TURN = Number(arg('barge', '0'));
const MHM_TURN = Number(arg('mhm', '0'));
const OUT = arg('out');
const RECORD = arg('record');
const DOCUMENT = arg('document');
const COMPANY = arg('company', 'Larkspur Cycles')!;
const ORIGIN = arg('origin', 'http://localhost:5173')!;

const RATE = 16000;
const FRAME = RATE / 100; // 10 ms
const log = (...a: unknown[]) => console.log(`[${(performance.now() / 1000).toFixed(2)}]`, ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readWav(file: string): Int16Array {
  const buf = readFileSync(file);
  let off = 12;
  while (off < buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') return new Int16Array(buf.buffer.slice(buf.byteOffset + off + 8, buf.byteOffset + off + 8 + size));
    off += 8 + size;
  }
  throw new Error(`no data chunk in ${file}`);
}

/** One side of a recorded call: frames are appended back to back, re-anchored to the clock if they drift. */
class Recorder {
  private frames: Array<{ at: number; data: Int16Array }> = [];
  private nextAt = 0;

  push(now: number, data: Int16Array) {
    const at = this.frames.length && Math.abs(now - this.nextAt) < 250 ? this.nextAt : now;
    this.frames.push({ at, data: data.slice() });
    this.nextAt = at + (data.length / RATE) * 1000;
  }

  render(from: number, to: number): Int16Array {
    const out = new Int16Array(Math.ceil(((to - from) / 1000) * RATE));
    for (const f of this.frames) {
      const start = Math.round(((f.at - from) / 1000) * RATE);
      for (let i = Math.max(0, -start); i < f.data.length && start + i < out.length; i++) out[start + i] = f.data[i];
    }
    return out;
  }
}

function writeWav(file: string, pcm: Int16Array) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.byteLength, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.byteLength, 40);
  writeFileSync(file, Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]));
}

const rms = (s: Int16Array) => Math.sqrt(s.reduce((a, v) => a + v * v, 0) / Math.max(1, s.length));

/** Creates a workspace with one document, waits until it is ready, and returns its credential. */
async function openWorkspace(headers: Record<string, string>, file: string): Promise<string> {
  const created = await fetch(`${API}/api/workspaces`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: COMPANY }) });
  if (!created.ok) throw new Error(`create workspace failed: ${created.status} ${await created.text()}`);
  const { ownerKey, workspace } = (await created.json()) as CreateWorkspaceResponse;
  const own = { ...headers, [WORKSPACE_HEADER]: `${workspace.workspaceId}.${ownerKey}` };
  const sent = await fetch(`${API}/api/workspace/documents`, {
    method: 'POST',
    headers: { ...own, 'Content-Type': 'application/octet-stream', [FILENAME_HEADER]: encodeURIComponent(basename(file)) },
    body: readFileSync(file),
  });
  if (!sent.ok) throw new Error(`upload failed: ${sent.status} ${await sent.text()}`);
  for (;;) {
    await sleep(500);
    const ws = (await (await fetch(`${API}/api/workspace`, { headers: own })).json()) as WorkspaceDto;
    const status = ws.documents[0]?.status;
    if (status === 'failed') throw new Error(`document failed: ${JSON.stringify(ws.documents[0].error)}`);
    if (status === 'ready') {
      log('workspace ready', ws.reading, `${ws.textChars} characters`);
      return own[WORKSPACE_HEADER];
    }
  }
}

/** A deployed site vouches for the caller's country, as for any visitor. Locally the bot signs its own with the development key. */
async function regionToken(sessionId: string): Promise<string> {
  if (new URL(ORIGIN).hostname === 'localhost') return attestRegion(new Headers({ 'x-vercel-ip-country': 'US', [SESSION_HEADER]: sessionId }), DEV_REGION_KEYS.private).token!;
  const { token } = (await (await fetch(`${ORIGIN}/api/region`, { headers: { [SESSION_HEADER]: sessionId } })).json()) as { token: string | null };
  if (!token) throw new Error('the site did not vouch for a country');
  return token;
}

async function main() {
  const sessionId = randomUUID();
  const token = await regionToken(sessionId);
  const headers: Record<string, string> = { [SESSION_HEADER]: sessionId, [REGION_HEADER]: token, Origin: ORIGIN };
  if (DOCUMENT) headers[WORKSPACE_HEADER] = await openWorkspace(headers, DOCUMENT);
  const res = await fetch(`${API}/api/calls`, { method: 'POST', headers });
  if (!res.ok) throw new Error(`create call failed: ${res.status} ${await res.text()}`);
  const call = (await res.json()) as StartCallResponse;
  log('call created', call.callId, 'prompt v' + call.promptVersion);

  const events: Array<{ t: number; e: string; p?: unknown }> = [];
  const serverMetrics: unknown[] = [];
  let reviewDone: ((v: unknown) => void) | null = null;
  const review = new Promise((r) => (reviewDone = r));

  const socket = io(API, { auth: { sessionId }, transports: ['websocket'], extraHeaders: { Origin: ORIGIN } });
  socket.onAny((e: string, p: unknown) => {
    events.push({ t: performance.now(), e, p });
    if (e === 'transcript:turn') log('TURN', JSON.stringify(p));
    if (e === 'turn:metrics') serverMetrics.push(p);
    if (e === 'call:error' || e === 'call:ended' || e === 'review:started') log(e, JSON.stringify(p));
    if (e === 'review:done') reviewDone?.(p);
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('connect_error', reject);
  });
  const ack = await socket.emitWithAck('call:join', { callId: call.callId });
  if (!ack.ok) throw new Error(`join failed: ${JSON.stringify(ack)}`);

  // ── LiveKit as the customer ──
  const room = new Room();
  const source = new AudioSource(RATE, 1, 200);
  let agentOn = false;
  let agentOnsetAt = 0;
  let lastLoudAt = 0;
  const onsets: number[] = [];
  const agentRec = new Recorder();
  const callerRec = new Recorder();
  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    socket.emit('call:media-ready');
    const reader = new AudioStream(track, { sampleRate: RATE, numChannels: 1 }).getReader();
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const now = performance.now();
        if (RECORD) agentRec.push(now, value.data);
        const loud = rms(value.data) > 300;
        if (loud) {
          lastLoudAt = now;
          if (!agentOn) {
            agentOn = true;
            agentOnsetAt = now;
            onsets.push(now);
          }
        } else if (agentOn && now - lastLoudAt > 700) agentOn = false;
      }
    })();
  });
  await room.connect(call.livekitUrl, call.token, { autoSubscribe: true, dynacast: false });
  const track = LocalAudioTrack.createAudioTrack('mic', source);
  const opts = new TrackPublishOptions();
  opts.source = TrackSource.SOURCE_MICROPHONE;
  await room.localParticipant!.publishTrack(track, opts);

  // ── Real-time microphone pump: queued speech, otherwise silence ──
  let queue: Int16Array = new Int16Array(0);
  let lastVoicedSentAt = 0;
  let pumping = true;
  const pump = (async () => {
    const t0 = performance.now();
    let n = 0;
    while (pumping) {
      let frame: Int16Array;
      if (queue.length) {
        frame = new Int16Array(FRAME);
        frame.set(queue.subarray(0, FRAME));
        queue = queue.subarray(FRAME);
        if (rms(frame) > 200) lastVoicedSentAt = performance.now();
      } else frame = new Int16Array(FRAME);
      if (RECORD) callerRec.push(performance.now(), frame);
      await source.captureFrame(new AudioFrame(frame, RATE, 1, FRAME));
      n++;
      const wait = t0 + n * 10 - performance.now();
      if (wait > 0) await sleep(wait);
    }
  })();

  const waitAgentDone = async (timeoutMs = 20000) => {
    const start = performance.now();
    while (performance.now() - start < timeoutMs) {
      if (!agentOn && lastLoudAt > 0 && performance.now() - lastLoudAt > 900) return;
      await sleep(50);
    }
  };
  const waitOnsetAfter = async (t: number, timeoutMs = 10000) => {
    const start = performance.now();
    while (performance.now() - start < timeoutMs) {
      if (agentOnsetAt > t) return agentOnsetAt;
      await sleep(10);
    }
    return null;
  };
  const say = async (name: string) => {
    const pcm = readWav(join(WAV_DIR, `${name}.wav`));
    queue = pcm;
    log('SAY', name, `${(pcm.length / RATE).toFixed(1)}s`);
    while (queue.length) await sleep(10);
    return lastVoicedSentAt;
  };

  const bargeStops: Array<number | null> = [];
  const backchannels: boolean[] = [];
  const turns: Array<{ line: string; perceivedMs: number | null; bargeIn?: boolean }> = [];
  await waitOnsetAfter(0, 15000);
  log('greeting heard');
  await waitAgentDone();

  for (let i = 0; i < LINES.length; i++) {
    const spokeEnd = await say(LINES[i]);
    const onset = await waitOnsetAfter(spokeEnd);
    const perceivedMs = onset ? Math.round(onset - spokeEnd) : null;
    turns.push({ line: LINES[i], perceivedMs });
    log('PERCEIVED', LINES[i], perceivedMs, 'ms');
    if (MHM_TURN === i + 1 && onset) {
      await sleep(1500);
      const t = performance.now();
      log('BACKCHANNEL "mm-hmm" while agent speaking');
      await say('mhm');
      // The agent should keep (or resume) talking rather than treat it as a new turn.
      await sleep(2500);
      const resumed = lastLoudAt > t + 800;
      backchannels.push(resumed);
      log('agent kept talking after mm-hmm:', resumed);
    }
    if (BARGE_TURN === i + 1 && onset) {
      await sleep(1200);
      // Measure from the first voiced sample of the clip, not from its leading silence.
      const clip = readWav(join(WAV_DIR, 'bargein.wav'));
      let lead = 0;
      while (lead + FRAME <= clip.length && rms(clip.subarray(lead, lead + FRAME)) <= 200) lead += FRAME;
      const bargeStart = performance.now() + (lead / RATE) * 1000;
      log('BARGE-IN while agent speaking');
      const bargeEnd = say('bargein');
      // The agent has stopped once no loud frame arrives for 400 ms; report when its last loud frame came.
      while (performance.now() - bargeStart < 5000 && performance.now() - lastLoudAt < 400) await sleep(10);
      const stoppedAt = performance.now() - lastLoudAt >= 400 ? lastLoudAt : null;
      const stopMs = stoppedAt === null ? null : Math.max(0, Math.round(stoppedAt - bargeStart));
      bargeStops.push(stopMs);
      log('agent audio stopped', stopMs, 'ms after barge-in speech started');
      const end = await bargeEnd;
      const onset2 = await waitOnsetAfter(end);
      turns.push({ line: 'bargein', perceivedMs: onset2 ? Math.round(onset2 - end) : null, bargeIn: true });
      log('PERCEIVED bargein', onset2 ? Math.round(onset2 - end) : null, 'ms');
    }
    await waitAgentDone();
    await sleep(400);
  }

  const hungUpAt = performance.now();
  socket.emit('call:hangup');
  log('hung up, waiting for review…');
  const result = await Promise.race([review, sleep(90_000).then(() => null)]);
  pumping = false;
  await pump;
  await room.disconnect();
  socket.close();

  if (RECORD) {
    const res = await fetch(`${API}/api/calls/${call.callId}`, { headers });
    const detail = (await res.json()) as CallDetailDto;
    // The greeting's transcript time is when its first audio left the server; use it to find when the line opened.
    const lineOpenAt = onsets[0] - (detail.turns[0]?.atMs ?? 0);
    mkdirSync(RECORD, { recursive: true });
    writeWav(join(RECORD, 'caller.wav'), callerRec.render(lineOpenAt, hungUpAt));
    writeWav(join(RECORD, 'agent.wav'), agentRec.render(lineOpenAt, hungUpAt));
    writeFileSync(join(RECORD, 'call.json'), JSON.stringify(detail, null, 2));
    log('recorded to', RECORD);
  }

  const summary = { bargeStops, backchannels, callId: call.callId, promptVersion: call.promptVersion, turns, serverMetrics, review: result, onsets: onsets.length };
  console.log(JSON.stringify(summary, null, 2));
  if (DOCUMENT) await fetch(`${API}/api/workspace`, { method: 'DELETE', headers });
  if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
