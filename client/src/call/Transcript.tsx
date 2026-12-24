import { useEffect, useRef } from 'react';
import type { TranscriptTurn } from '@debrief/shared';
import { formatClock } from '../lib/site';

interface Props {
  turns: TranscriptTurn[];
  partial?: string;
  streaming?: string;
  /** Live view auto-scrolls; the results view doesn't. */
  live?: boolean;
  /** Label for the customer's side. */
  customer?: string;
  /** No screen-reader announcements, for when the words are also being played as audio. */
  quiet?: boolean;
  className?: string;
}

function Bubble({
  speaker,
  name,
  text,
  atMs,
  interrupted,
  pending,
}: {
  speaker: 'agent' | 'customer';
  name: string;
  text: string;
  atMs?: number;
  interrupted?: boolean;
  pending?: boolean;
}) {
  const agent = speaker === 'agent';
  return (
    <li className={`flex flex-col gap-1 ${agent ? 'items-start' : 'items-end'}`}>
      <span className="flex items-center gap-2 text-xs text-ink-3">
        <span className="font-medium text-ink-2">{agent ? 'Sarah · agent' : name}</span>
        {atMs !== undefined && <span className="tabular font-mono">{formatClock(atMs / 1000)}</span>}
        {interrupted && <span className="chip px-1.5 py-0 text-[0.68rem]">cut off</span>}
      </span>
      <p
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[0.95rem] leading-relaxed ${
          agent ? 'rounded-tl-sm bg-surface-2 text-ink' : 'rounded-tr-sm bg-ink text-bg'
        } ${pending ? 'opacity-70' : ''}`}
      >
        {text}
      </p>
    </li>
  );
}

export function Transcript({ turns, partial, streaming, live, customer = 'You', quiet, className = '' }: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live) endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [live, turns.length, partial, streaming]);

  return (
    <div className={className}>
      <ol className="space-y-4" aria-label="Transcript">
        {turns.map((t) => (
          <Bubble key={t.index} speaker={t.speaker} name={customer} text={t.text} atMs={t.atMs} interrupted={t.interrupted} />
        ))}
        {streaming ? <Bubble speaker="agent" name={customer} text={streaming} pending /> : null}
        {partial ? <Bubble speaker="customer" name={customer} text={partial} pending /> : null}
      </ol>
      {/* Screen readers hear committed turns only, not every partial word. */}
      <div className="sr-only" aria-live="polite">
        {turns.length && !quiet ? `${turns[turns.length - 1].speaker === 'agent' ? 'Agent' : customer}: ${turns[turns.length - 1].text}` : ''}
      </div>
      <div ref={endRef} />
    </div>
  );
}
