/** Answers one caller line in text, with the same prompt, lookup and checks as a live call, but no audio. */
import type { Grounding, SourceRef, TranscriptTurn } from '@debrief/shared';
import type { LlmPort } from '../providers/gemini';
import { TextChunker } from './chunker';
import { ReplyGate, UNKNOWN_LINES, UNSURE_LINE } from './grounding';
import { addPassages, chatHistory } from './history';
import type { Lookup } from './knowledge';

export interface TextReply {
  text: string;
  /** Null for agents without documents. */
  grounding: Grounding | null;
  sources: SourceRef[];
  tag: string;
}

export async function replyInText(opts: {
  llm: LlmPort;
  system: string;
  /** The conversation before `said`. */
  turns: TranscriptTurn[];
  tags: Map<number, string>;
  said: string;
  lookup: Lookup | null;
  timeoutMs?: number;
}): Promise<TextReply> {
  const { lookup, turns, said } = opts;
  const history = chatHistory(turns, lookup ? opts.tags : null, said);
  if (lookup) addPassages(history, lookup);
  const stream = opts.llm.streamReply({ system: opts.system, history, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });

  if (!lookup) {
    let text = '';
    for await (const delta of stream) text += delta;
    return { text: text.trim(), grounding: null, sources: [], tag: '' };
  }

  const gate = new ReplyGate(lookup.passages, [...turns.map((t) => t.text), said].join('\n'));
  const chunker = new TextChunker();
  const spoken: string[] = [];
  let refused = false;
  const say = (chunk: string) => {
    if (gate.supports(chunk)) spoken.push(chunk);
    else refused = true;
  };
  for await (const delta of stream) {
    const text = gate.push(delta);
    if (gate.grounding === 'unknown') refused = true;
    for (const chunk of refused ? [] : chunker.push(text)) if (!refused) say(chunk);
    if (refused) break;
  }
  const rest = refused ? null : chunker.end();
  if (rest) say(rest);
  if (!spoken.length) return { text: UNKNOWN_LINES[0], grounding: 'unknown', sources: [], tag: '[none]' };
  if (refused) spoken.push(UNSURE_LINE);
  return { text: spoken.join(' '), grounding: gate.grounding ?? 'unknown', sources: gate.sources, tag: gate.tag };
}
