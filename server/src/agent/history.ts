/** What the model is sent for one reply. Shared by live calls and text replays, so a replay tests the real thing. */
import type { TranscriptTurn } from '@debrief/shared';
import type { ChatMessage } from '../providers/gemini';
import { renderPassages } from './grounding';
import type { Lookup } from './knowledge';

/**
 * The conversation so far. `tags` holds the source tag of earlier replies by turn index, so the model sees the
 * format it must keep using; null for agents without documents. `pending` is a caller turn not yet in `turns`.
 */
export function chatHistory(turns: TranscriptTurn[], tags: Map<number, string> | null, pending: string | null): ChatMessage[] {
  const msgs: ChatMessage[] = [{ role: 'user', text: '(The call connects.)' }];
  for (const t of turns) {
    const agent = t.speaker === 'agent';
    const tag = agent && tags ? `${tags.get(t.index) ?? '[chat]'} ` : '';
    msgs.push({ role: agent ? 'model' : 'user', text: `${tag}${t.text}${t.interrupted ? ' [cut off by the customer]' : ''}` });
  }
  if (pending) msgs.push({ role: 'user', text: pending });
  return msgs;
}

/** Puts the passages into the history. A small set stays at the front, where the provider can reuse it between turns; search results go with the question. */
export function addPassages(history: ChatMessage[], lookup: Lookup): void {
  const whole = lookup.via === 'whole';
  const block = `<passages>\n${renderPassages(lookup.passages) || '(nothing relevant was found)'}\n</passages>`;
  const at = history[whole ? 0 : history.length - 1];
  at.text = `${block}\n\n${whole ? at.text : `The caller said: ${at.text}`}`;
}
