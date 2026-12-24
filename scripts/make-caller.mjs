/**
 * Joins WAV lines (16 kHz mono, from server/scripts/make-lines.ts) with pauses into one fake-microphone file.
 *
 * Usage: node scripts/make-caller.mjs out.wav 9 a.wav 14 b.wav 16      (numbers are seconds of silence)
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [out, ...parts] = process.argv.slice(2);
if (!out || !parts.length) throw new Error('usage: make-caller.mjs out.wav <seconds|file.wav> …');
const pcm = Buffer.concat(
  parts.map((p) => {
    if (/^[\d.]+$/.test(p)) return Buffer.alloc(Math.round(Number(p) * 16000) * 2);
    const wav = readFileSync(p);
    return wav.subarray(wav.indexOf('data', 12, 'ascii') + 8);
  }),
);
const head = Buffer.alloc(44);
head.write('RIFF', 0);
head.writeUInt32LE(36 + pcm.length, 4);
head.write('WAVEfmt ', 8);
head.writeUInt32LE(16, 16);
head.writeUInt16LE(1, 20);
head.writeUInt16LE(1, 22);
head.writeUInt32LE(16000, 24);
head.writeUInt32LE(32000, 28);
head.writeUInt16LE(2, 32);
head.writeUInt16LE(16, 34);
head.write('data', 36);
head.writeUInt32LE(pcm.length, 40);
writeFileSync(out, Buffer.concat([head, pcm]));
console.log(out, `${(pcm.length / 32000).toFixed(1)}s`);
