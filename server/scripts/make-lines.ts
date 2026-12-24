/**
 * Synthesizes the test caller's lines (no real person) as 16 kHz mono WAV files for call-bot.ts.
 * Needs DEEPGRAM_API_KEY in the environment.
 *
 * Usage: tsx scripts/make-lines.ts <outDir> name="Text to say" [name2="…"]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const VOICE = 'aura-2-apollo-en'; // different from the agent's voice

async function main() {
  const [outDir, ...lines] = process.argv.slice(2);
  if (!outDir || !lines.length) throw new Error('usage: make-lines.ts <outDir> name="Text" …');
  mkdirSync(outDir, { recursive: true });

  for (const entry of lines) {
    const eq = entry.indexOf('=');
    const name = entry.slice(0, eq);
    const res = await fetch(`https://api.deepgram.com/v1/speak?model=${VOICE}&encoding=linear16&sample_rate=16000&container=wav`, {
      method: 'POST',
      headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: entry.slice(eq + 1) }),
    });
    if (!res.ok) throw new Error(`Deepgram answered ${res.status} for "${name}"`);
    const wav = Buffer.from(await res.arrayBuffer());
    // Streamed WAVs carry a placeholder length; write the real one so any reader works.
    const data = wav.indexOf('data', 12, 'ascii');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(wav.length - data - 8, data + 4);
    writeFileSync(join(outDir, `${name}.wav`), wav);
    console.log(name, `${((wav.length - data - 8) / 32000).toFixed(1)}s`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
