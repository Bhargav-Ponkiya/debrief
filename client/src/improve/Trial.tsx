import { Check, Loader2, Minus, Plus, X } from 'lucide-react';
import { tally, type GuidelineChange, type TestResult, type TestSide, type TrialDto, type TrialResult } from '@debrief/shared';

const STATUS = {
  shipped: { label: 'Live', cls: 'bg-pass-bg text-pass' },
  rejected: { label: 'Blocked', cls: 'bg-fail-bg text-fail' },
  waiting: { label: 'Waiting', cls: 'bg-warn-bg text-warn' },
  running: { label: 'Testing', cls: 'bg-surface-2 text-ink-2' },
} as const;

export function TrialStatus({ trial: { status, live } }: { trial: TrialDto }) {
  const { label, cls } = status === 'shipped' && live === false ? { label: 'No longer used', cls: 'bg-surface-2 text-ink-2' } : STATUS[status];
  return (
    <span className={`chip shrink-0 border-transparent ${cls}`}>
      {status === 'running' && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
      {label}
    </span>
  );
}

export function ChangeDiff({ change }: { change: GuidelineChange }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line text-sm leading-relaxed" role="group" aria-label="Guideline change">
      {change.removed && (
        <p className="flex gap-2 bg-fail-bg px-3 py-2 text-ink">
          <Minus size={14} className="mt-1 shrink-0 text-fail" aria-label="Removed" />
          <span className="min-w-0 break-words">{change.removed.text}</span>
        </p>
      )}
      {change.added && (
        <p className="flex gap-2 bg-pass-bg px-3 py-2 text-ink">
          <Plus size={14} className="mt-1 shrink-0 text-pass" aria-label="Added" />
          <span className="min-w-0 break-words">{change.added.text}</span>
        </p>
      )}
    </div>
  );
}

/** One mark per test question, so the two rows can be compared at a glance. */
function Row({ label, tests, side }: { label: string; tests: TestResult[]; side: 'before' | 'after' }) {
  const passed = tests.filter((t) => t[side].pass).length;
  return (
    <div className="flex items-center gap-3">
      <dt className="w-14 shrink-0 text-sm text-ink-3">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex min-w-0 flex-1 gap-1" aria-hidden="true">
          {tests.map((t, i) => (
            <span key={i} className="pip" data-pass={t[side].pass} />
          ))}
        </span>
        <span className="w-16 shrink-0 text-right text-sm font-semibold tabular">
          {passed} of {tests.length}
        </span>
      </dd>
    </div>
  );
}

function Reply({ label, side }: { label: string; side: TestSide }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2 p-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {side.pass ? <Check size={13} className="text-pass" aria-label="Right" /> : <X size={13} className="text-fail" aria-label="Wrong" />}
        {label}
      </p>
      {/* The public demo history leaves out what was said on a caller's call. */}
      <p className="mt-1 text-sm break-words whitespace-pre-line">{side.reply || (side.pass ? 'Got it right.' : 'Got it wrong.')}</p>
      {side.why && <p className="mt-1.5 text-xs text-ink-3">{side.why}</p>}
    </div>
  );
}

function Compared({ title, before, after, note }: { title: string; before: TestSide; after: TestSide; note?: string }) {
  return (
    <li className="py-3.5 first:pt-0 last:pb-0">
      <p className="text-sm font-medium">{title}</p>
      {note && <p className="mt-0.5 text-xs text-ink-3">{note}</p>}
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Reply label="Before" side={before} />
        <Reply label="With the change" side={after} />
      </div>
    </li>
  );
}

/** What the replay found: every test question answered by the agent as it was, and with the change. */
export function Comparison({ result }: { result: TrialResult }) {
  const { worse } = tally(result.tests);
  const rest = result.tests.filter((t) => !worse.includes(t));
  const { problem } = result;
  return (
    <div className="space-y-3.5">
      {result.tests.length > 0 && (
        <div>
          <p className="text-sm font-medium">Test questions answered well</p>
          <dl className="mt-2 space-y-1.5">
            <Row label="Before" tests={result.tests} side="before" />
            <Row label="After" tests={result.tests} side="after" />
          </dl>
        </div>
      )}
      {problem.kind === 'follow' ? (
        <p className="text-sm text-ink-2">
          <span className="font-medium text-ink">Kept to the guideline:</span> before, {problem.before.why.replace(/ replies kept to it\.$/, '')}. With it,{' '}
          {problem.after.why.replace(/ replies kept to it\.$/, '')}.
        </p>
      ) : (
        <ul>
          <Compared title={`The problem on this call: ${problem.label}`} note="The caller’s words, played again to both versions." before={problem.before} after={problem.after} />
        </ul>
      )}
      {worse.length > 0 && (
        <div>
          <p className="text-sm font-medium text-fail">Got worse</p>
          <ul className="mt-2 divide-y divide-line">
            {worse.slice(0, 2).map((t) => (
              <Compared key={t.question} title={t.question} before={t.before} after={t.after} />
            ))}
          </ul>
        </div>
      )}
      {result.tests.length > 0 && (
        <details>
          <summary className="min-h-6 cursor-pointer text-sm font-medium">See {worse.length ? 'the other' : 'all'} answers</summary>
          <ul className="mt-3 divide-y divide-line">
            {[...worse.slice(2), ...rest].map((t) => (
              <Compared
                key={t.question}
                title={t.question}
                before={t.before}
                after={t.after}
                note={t.retried ? 'Failed once with the change and passed when asked again.' : undefined}
              />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function Progress({ trial }: { trial: TrialDto }) {
  const p = trial.progress ?? { done: 0, total: 1 };
  const share = Math.min(1, p.done / p.total);
  return (
    <div>
      <p className="text-sm text-ink-2" role="status">
        {p.done === 0 ? 'Waiting for its turn. Tests run one at a time.' : 'Asking the test questions with and without the change. This takes about a minute.'}
      </p>
      <div className="progress mt-3" role="progressbar" aria-label="Test run" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
        <span style={{ width: `${Math.max(4, share * 100)}%` }} />
      </div>
    </div>
  );
}
