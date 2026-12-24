import type { CallDetailDto, Scorecard, TranscriptTurn, TurnMetrics } from '@debrief/shared';

type Moment = Scorecard['moments'][number];

export interface Reply {
  turn: TranscriptTurn;
  /** What the caller said before it. Empty for the greeting. */
  asked: TranscriptTurn[];
  metrics?: TurnMetrics;
  moments: Moment[];
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Groups a call into replies, each with the words that led to it, its timing and what the reviewer said about it. */
export function repliesOf(call: Pick<CallDetailDto, 'turns' | 'metrics' | 'scorecard'>): Reply[] {
  const replies: Reply[] = [];
  let asked: TranscriptTurn[] = [];
  for (const turn of call.turns) {
    if (turn.speaker === 'customer') {
      asked.push(turn);
      continue;
    }
    const last = asked.at(-1)?.index;
    replies.push({ turn, asked, metrics: call.metrics.find((m) => m.turnIndex === last), moments: [] });
    asked = [];
  }
  for (const m of call.scorecard?.moments ?? []) {
    const quote = plain(m.quote);
    const quoted = quote && replies.find((r) => [r.turn, ...r.asked].some((t) => plain(t.text).includes(quote)));
    const target = quoted || replies.filter((r) => r.turn.atMs <= m.atMs + 1500).at(-1);
    target?.moments.push(m);
  }
  return replies;
}
