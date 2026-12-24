import { useMemo, useState } from 'react';
import { ChevronDown, CircleHelp, FileText, Flag } from 'lucide-react';
import type { CallDetailDto, TurnMetrics } from '@debrief/shared';
import { Sources } from '../call/Sources';
import { formatClock, formatMs } from '../lib/site';
import { repliesOf, type Reply } from './replies';

const PARTS = [
  { key: 'endOfTurnMs', label: 'noticing you had finished', cls: 'bg-ink-3' },
  { key: 'llmMs', label: 'writing the answer', cls: 'bg-ink' },
  { key: 'ttsMs', label: 'starting to speak', cls: 'bg-accent' },
] as const;

function Timing({ m, recorded }: { m: TurnMetrics; recorded: boolean }) {
  const sum = PARTS.reduce((n, p) => n + Math.max(0, m[p.key]), 0) || 1;
  return (
    <div>
      <p className="text-sm">
        Answered after <strong className="tabular font-semibold">{formatMs(m.totalMs)}</strong>
      </p>
      <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        {PARTS.map((p) => (
          <span key={p.key} className={p.cls} style={{ width: `${(Math.max(0, m[p.key]) / sum) * 100}%` }} />
        ))}
      </div>
      <ul className="mt-2 space-y-0.5 text-xs text-ink-3">
        {PARTS.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${p.cls}`} aria-hidden="true" />
            <span className="tabular">{formatMs(m[p.key])}</span> {recorded ? p.label.replace('you', 'the caller') : p.label}
          </li>
        ))}
        {m.retrievalMs !== undefined && m.retrievalMs > 0 && <li>Includes {formatMs(m.retrievalMs)} waiting for the document search</li>}
      </ul>
    </div>
  );
}

function Entry({
  reply,
  order,
  call,
  recorded,
  credential,
  startOpen,
}: {
  reply: Reply;
  order: number;
  call: CallDetailDto;
  recorded: boolean;
  credential: string | null;
  startOpen: boolean;
}) {
  const { turn, asked, metrics, moments } = reply;
  const [open, setOpen] = useState(startOpen);
  const id = `reply-${turn.index}`;
  const greeting = asked.length === 0;
  const tone = moments.length ? 'flag' : turn.grounding === 'unknown' ? 'unknown' : turn.grounding === 'sourced' ? 'sourced' : 'plain';
  return (
    <li className="moment" data-tone={tone} style={{ '--i': order } as React.CSSProperties}>
      <span className="moment-dot" aria-hidden="true" />
      {asked.map((t) => (
        <p key={t.index} className="mb-2 text-sm text-ink-2">
          <span className="font-medium text-ink">{recorded ? 'Caller' : 'You'}:</span> {t.text}
        </p>
      ))}
      <div className="moment-card">
        <h3>
          <button type="button" className="w-full p-3.5 text-left sm:p-4" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
            <span className="flex items-start gap-3">
              <span className="min-w-0 flex-1 break-words leading-relaxed">
                {turn.text}
                {turn.interrupted && <span className="ml-1.5 text-sm text-ink-3">(cut off)</span>}
              </span>
              <ChevronDown size={18} className={`mt-1 shrink-0 text-ink-3 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
            </span>
            <span className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-ink-3">
              <span className="tabular">{formatClock(turn.atMs / 1000)}</span>
              {metrics && <span className="tabular">{formatMs(metrics.totalMs)}</span>}
              {turn.grounding === 'sourced' && turn.sources?.[0] && (
                <span className="inline-flex min-w-0 items-center gap-1 text-ink-2">
                  <FileText size={12} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{turn.sources[0].label ?? turn.sources[0].documentName}</span>
                </span>
              )}
              {turn.grounding === 'unknown' && (
                <span className="inline-flex items-center gap-1 text-warn">
                  <CircleHelp size={12} aria-hidden="true" /> Not in the documents
                </span>
              )}
              {moments.length > 0 && (
                <span className="inline-flex items-center gap-1 text-fail">
                  <Flag size={12} aria-hidden="true" /> Flagged
                </span>
              )}
            </span>
          </button>
        </h3>
        <div id={id} className="reveal" data-open={open}>
          <div>
            <div className="space-y-4 border-t border-line p-3.5 sm:p-4">
              {moments.map((m, i) => (
                <p key={i} className="text-sm">
                  <strong className="font-semibold text-fail">Flagged by the reviewer.</strong> {m.note}
                </p>
              ))}
              {!moments.length && call.scorecard && <p className="text-sm text-ink-2">The reviewer had nothing to flag here.</p>}
              <Sources
                index={turn.index}
                grounding={turn.grounding}
                sources={turn.sources}
                reply={turn.text}
                question={asked.map((t) => t.text).join(' ')}
                callId={call.callId}
                credential={credential}
              />
              {metrics ? (
                <Timing m={metrics} recorded={recorded} />
              ) : (
                <p className="text-sm text-ink-3">{greeting ? 'The greeting has no response time.' : 'No timing was measured for this reply.'}</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

/** The call as a timeline that plays in from the top. Each reply opens into its verdict, source and timing. */
export function Timeline({ call, recorded = false, credential = null }: { call: CallDetailDto; recorded?: boolean; credential?: string | null }) {
  const replies = useMemo(() => repliesOf(call), [call]);
  // Open the most telling reply, so it is clear that the others open too.
  const first = replies.find((r) => r.moments.length) ?? replies.find((r) => r.turn.grounding === 'sourced') ?? replies.find((r) => r.metrics);
  const after = call.turns.slice((replies.at(-1)?.turn.index ?? -1) + 1);
  return (
    <ol className="timeline" aria-label="Replies">
      {replies.map((r, i) => (
        <Entry
          key={r.turn.index}
          reply={r}
          order={i}
          call={call}
          recorded={recorded}
          credential={credential}
          startOpen={r === first || (credential !== null && r.turn.grounding === 'unknown')}
        />
      ))}
      {after.length > 0 && (
        <li className="moment" style={{ '--i': replies.length } as React.CSSProperties}>
          <span className="moment-dot" aria-hidden="true" />
          {after.map((t) => (
            <p key={t.index} className="text-sm text-ink-2">
              <span className="font-medium text-ink">{recorded ? 'Caller' : 'You'}:</span> {t.text}
            </p>
          ))}
        </li>
      )}
    </ol>
  );
}
