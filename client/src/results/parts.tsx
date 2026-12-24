import { Check, Minus, Plus, RotateCcw, X } from 'lucide-react';

function Mark({ pass, na }: { pass: boolean; na: boolean }) {
  if (na)
    return (
      <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-2 font-mono text-[0.6rem] text-ink-3" aria-label="Not applicable">
        n/a
      </span>
    );
  return (
    <span
      className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full ${pass ? 'bg-pass-bg text-pass' : 'bg-fail-bg text-fail'}`}
      aria-label={pass ? 'Passed' : 'Failed'}
    >
      {pass ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
    </span>
  );
}
import { Link } from 'react-router';
import { LEARNING_THRESHOLD, RUBRIC, median, type LearningOutcome, type Scorecard, type TurnMetrics } from '@debrief/shared';
import { formatMs } from '../lib/site';

/** A call that never got to an outcome gets no verdict colour, only the points that could be checked. */
export function ScoreRing({ card }: { card: Scorecard }) {
  const cut = card.criteria.some((k) => k.id === 'clear_resolution' && k.applicable === false);
  const checked = card.criteria.filter((k) => k.applicable !== false);
  const points = (list: typeof checked) => list.reduce((n, k) => n + RUBRIC.find((r) => r.id === k.id)!.weight, 0);
  const possible = points(checked);
  const score = card.score;
  const r = 52;
  const c = 2 * Math.PI * r;
  const good = score >= LEARNING_THRESHOLD;
  return (
    <div className="relative h-36 w-36 shrink-0">
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--line)" strokeWidth="10" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke={cut ? 'var(--line-strong)' : good ? 'var(--pass)' : score >= 60 ? 'var(--warn)' : 'var(--fail)'}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${(score / 100) * c} ${c}`}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="text-4xl font-semibold tracking-tight tabular">{cut ? points(checked.filter((k) => k.pass)) : score}</div>
          <div className="text-xs text-ink-3">{cut ? `of ${possible} points checked` : 'out of 100'}</div>
        </div>
      </div>
    </div>
  );
}

export function Criteria({ card }: { card: Scorecard }) {
  return (
    <ul className="divide-y divide-line">
      {card.criteria.map((c) => {
        const def = RUBRIC.find((r) => r.id === c.id)!;
        return (
          <li key={c.id} className="flex gap-3 py-3.5">
            <Mark pass={c.pass} na={c.applicable === false} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium">{def.label}</span>
                <span className="tabular font-mono text-xs text-ink-3">{c.applicable === false ? `—/${def.weight}` : `${c.pass ? def.weight : 0}/${def.weight}`}</span>
                <span className="chip px-1.5 py-0 text-[0.68rem]" title={def.source === 'measured' ? 'Computed from timing data' : 'Judged by the reviewer model'}>
                  {def.source}
                </span>
              </div>
              <p className="mt-1 text-sm text-ink-2">{c.evidence}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function Learning({ outcome, recorded = false, own = false }: { outcome: LearningOutcome | null; recorded?: boolean; own?: boolean }) {
  if (!outcome) return <p className="text-sm text-ink-3">Checking whether this call should change the agent…</p>;
  if (outcome.kind === 'skipped') {
    return (
      <div>
        <p className="font-medium">No change to the agent</p>
        <p className="mt-1 text-sm text-ink-2">{outcome.reason}</p>
      </div>
    );
  }
  if (outcome.kind === 'rolled_back') {
    return (
      <div>
        <p className="flex items-center gap-2 font-medium">
          <RotateCcw size={16} aria-hidden="true" /> Rolled back to earlier guidelines (now v{outcome.toVersion})
        </p>
        <p className="mt-1 text-sm text-ink-2">{outcome.reason}</p>
      </div>
    );
  }
  const { change } = outcome;
  return (
    <div>
      <p className="font-medium">
        The agent learned from this call: v{outcome.fromVersion} → v{outcome.toVersion}
      </p>
      <p className="mt-1 text-sm text-ink-2">
        {recorded
          ? 'From the next call on, the agent follows this guideline.'
          : own
            ? 'Your agent follows this guideline from the next call on.'
            : 'Every caller from now on gets this guideline.'}
      </p>
      <div className="mt-3 overflow-hidden rounded-xl border border-line font-mono text-[0.82rem] leading-relaxed" aria-label="Guideline change">
        {change.removed && (
          <p className="flex gap-2 bg-fail-bg px-3 py-2 text-ink">
            <Minus size={14} className="mt-1 shrink-0 text-fail" aria-label="Removed" />
            <span>{change.removed.text}</span>
          </p>
        )}
        {change.added && (
          <p className="flex gap-2 bg-pass-bg px-3 py-2 text-ink">
            <Plus size={14} className="mt-1 shrink-0 text-pass" aria-label="Added" />
            <span>{change.added.text}</span>
          </p>
        )}
      </div>
      {change.added?.rationale && <p className="mt-2 text-sm text-ink-3">Why: {change.added.rationale}</p>}
      {!recorded && !own && (
        <Link to="/history#evolution" className="mt-3 inline-block text-sm font-medium underline underline-offset-4">
          See the full version history
        </Link>
      )}
    </div>
  );
}

export function Latency({ metrics, recorded = false }: { metrics: TurnMetrics[]; recorded?: boolean }) {
  if (!metrics.length) return <p className="text-sm text-ink-3">No replies were measured on this call.</p>;
  const totals = metrics.map((m) => m.totalMs);
  const max = Math.max(...totals, 1);
  const parts = [
    { key: 'endOfTurnMs', label: 'Noticing the end of your turn', cls: 'bg-ink-3' },
    { key: 'llmMs', label: 'Writing the answer', cls: 'bg-ink' },
    { key: 'ttsMs', label: 'Starting to speak', cls: 'bg-accent' },
  ] as const;
  return (
    <div>
      <dl className="grid grid-cols-3 gap-3">
        {[
          ['Median', median(totals)],
          ['Slowest', Math.max(...totals)],
          ['Replies', null],
        ].map(([label, v]) => (
          <div key={label as string} className="rounded-xl bg-surface-2 px-3 py-2">
            <dt className="text-xs text-ink-3">{label}</dt>
            <dd className="tabular font-mono text-lg font-medium">{label === 'Replies' ? metrics.length : formatMs(v as number | null)}</dd>
          </div>
        ))}
      </dl>
      <ul className="mt-4 space-y-2" aria-label="Per-reply latency">
        {metrics.map((m, i) => (
          <li key={i} className="flex items-center gap-3 text-xs">
            <span className="w-14 shrink-0 font-mono text-ink-3">#{i + 1}</span>
            <div className="flex h-2.5 flex-1 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${formatMs(m.totalMs)} total`}>
              {parts.map((p) => {
                const v = m[p.key];
                return <div key={p.key} className={p.cls} style={{ width: `${(Math.min(v, m.totalMs) / max) * 100}%` }} />;
              })}
            </div>
            <span className="w-14 shrink-0 text-right tabular font-mono">{formatMs(m.totalMs)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
        {parts.map((p) => (
          <span key={p.key} className="inline-flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${p.cls}`} aria-hidden="true" />
            {p.label}
          </span>
        ))}
      </p>
      <p className="mt-2 text-xs text-ink-3">
        Measured on the server, from the end of {recorded ? 'the caller’s' : 'your'} last word to the first audio of the reply. Network time to and from{' '}
        {recorded ? 'the caller' : 'your browser'} is not included.
      </p>
    </div>
  );
}
