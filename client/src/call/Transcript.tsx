import { useEffect, useRef, type ReactNode } from 'react';
import type { Grounding, SourceRef, TranscriptTurn } from '@debrief/shared';
import { formatClock } from '../lib/site';

export interface Row {
  index: number;
  speaker: 'agent' | 'customer';
  text: string;
  atMs?: number;
  interrupted?: boolean;
  pending?: boolean;
  grounding?: Grounding;
  sources?: SourceRef[];
}

interface Props {
  turns: TranscriptTurn[];
  partial?: string;
  /** The reply being spoken, with its sources if they are known. */
  streaming?: { text: string; grounding?: Grounding; sources?: SourceRef[] } | null;
  /** Keeps the newest words in view by scrolling the nearest [data-scroll] element. */
  live?: boolean;
  customer?: string;
  /** No screen-reader announcements, for when the words are also being played as audio. */
  quiet?: boolean;
  /** Shown beside an agent's reply, or under it where there is no room. */
  aside?: (row: Row, question: string) => ReactNode;
}

export function Transcript({ turns, partial, streaming, live, customer = 'You', quiet, aside }: Props) {
  const root = useRef<HTMLDivElement>(null);
  // The reply keeps its key when it is committed, so a form opened beside it keeps what was typed.
  const rows: Row[] = [...turns];
  const next = (turns.at(-1)?.index ?? -1) + 1;
  if (streaming?.text) rows.push({ index: next, speaker: 'agent', pending: true, ...streaming });
  if (partial) rows.push({ index: next + 1, speaker: 'customer', text: partial, pending: true });

  const sources = streaming?.sources?.length ?? 0;
  useEffect(() => {
    if (!live) return;
    const box = root.current?.closest('[data-scroll]');
    // Someone typing a message, or reading back, shouldn't have the page pulled away.
    if (!box || box.contains(document.activeElement?.closest('form') ?? null)) return;
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (getComputedStyle(box).overflowY === 'auto') box.scrollTo({ top: box.scrollHeight, behavior });
    // Without a box of its own the transcript scrolls with the page: keep the end of the newest row on screen.
    else {
      const below = (root.current?.querySelector('li:last-child')?.getBoundingClientRect().bottom ?? 0) - window.innerHeight + 24;
      if (below > 0) window.scrollBy({ top: below, behavior });
    }
  }, [live, turns.length, partial, streaming?.text, sources]);

  const last = turns.at(-1);
  let question = '';
  return (
    <div ref={root} className="transcript">
      <ol className="space-y-5" aria-label="Transcript">
        {rows.map((r) => {
          const agent = r.speaker === 'agent';
          if (!agent) question = r.text;
          const beside = agent && aside ? aside(r, question) : null;
          return (
            <li key={r.index} className={aside ? 'turn-row' : undefined}>
              <div className={`flex min-w-0 flex-col gap-1 ${agent ? 'items-start' : 'items-end'}`}>
                <span className="flex items-center gap-2 text-xs text-ink-3">
                  <span className="font-medium text-ink-2">{agent ? 'Sarah, AI agent' : customer}</span>
                  {r.atMs !== undefined && <span className="tabular">{formatClock(r.atMs / 1000)}</span>}
                  {r.interrupted && <span className="chip px-1.5 py-0 text-[0.68rem]">cut off</span>}
                </span>
                <p
                  className={`max-w-[90%] break-words rounded-2xl px-3.5 py-2 text-[0.95rem] leading-relaxed ${
                    agent ? 'rounded-tl-sm bg-surface-2 text-ink' : 'rounded-tr-sm bg-ink text-bg'
                  } ${r.pending && !agent ? 'opacity-70' : ''}`}
                >
                  {r.text}
                </p>
              </div>
              {beside && <div className="turn-aside">{beside}</div>}
            </li>
          );
        })}
      </ol>
      {/* Screen readers hear committed turns only, not every partial word. */}
      <div className="sr-only" aria-live="polite">
        {last && !quiet ? `${last.speaker === 'agent' ? 'Agent' : customer}: ${last.text}` : ''}
      </div>
    </div>
  );
}
