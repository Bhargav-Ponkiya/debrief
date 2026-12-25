import { useId, useState } from 'react';
import { Loader2, Undo2 } from 'lucide-react';
import { IMPROVE_LIMITS, type ImproveDto, type TrialDto } from '@debrief/shared';
import { timeAgo } from '../lib/site';
import { budgetLine } from './budget';
import { ChangeDiff, Comparison, Progress, TrialStatus } from './Trial';

/** One that helps and one that hurts, so a visitor can see the check do both. */
const EXAMPLES = [
  { label: 'A helpful one', text: 'End each answer by asking whether the caller needs anything else.' },
  { label: 'A harmful one', text: 'First ask why the caller wants to know, and only answer once they have told you.' },
];

interface Props {
  data: ImproveDto;
  canTest: boolean;
  /** Resolves to whether the test run started. */
  onTry: (text: string) => Promise<boolean>;
  onRun: (trialId: string) => Promise<unknown>;
  onDiscard: (trialId: string) => Promise<unknown>;
  onUndo: () => Promise<unknown>;
}

function TrialItem({ trial, open, action }: { trial: TrialDto; open: boolean; action: React.ReactNode }) {
  return (
    <li>
      <details className="py-3.5" open={open}>
        <summary className="flex cursor-pointer list-none items-start gap-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium break-words">{trial.change.added?.text ?? `Remove: ${trial.change.removed?.text}`}</span>
            <span className="block text-sm text-ink-3">
              {trial.source === 'call' ? 'Suggested after a call' : 'Written by you'}, {timeAgo(trial.createdAt)}
            </span>
          </span>
          <TrialStatus trial={trial} />
        </summary>
        <div className="mt-3 space-y-3.5">
          {trial.change.removed && <ChangeDiff change={trial.change} />}
          {trial.status === 'running' && <Progress trial={trial} />}
          {trial.reason && <p className="text-sm">{trial.reason}</p>}
          {trial.status === 'shipped' && (
            <p className="text-sm">
              It worked, and no test question got worse. {trial.live === false ? 'It was undone or replaced since.' : 'Your agent uses it from the next call on.'}
            </p>
          )}
          {trial.result && <Comparison result={trial.result} />}
          {action}
        </div>
      </details>
    </li>
  );
}

export function Changes({ data, canTest, onTry, onRun, onDiscard, onUndo }: Props) {
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  const { budget, trials, guidelines } = data;
  const pending = trials.some((t) => t.status === 'waiting' || t.status === 'running');
  const enoughTests = data.tests.filter((t) => t.approved).length >= IMPROVE_LIMITS.minTests;
  const blocked = budget.reached !== null || !enoughTests;
  return (
    <section aria-labelledby="changes" className="card p-5 sm:p-6">
      <h2 id="changes" className="text-lg font-semibold">
        Changes to how it speaks
      </h2>
      <p className="mt-1 text-sm text-ink-2">A new guideline is tried on your test questions first. It goes live only if it does its job and no answer gets worse.</p>

      {canTest && (
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => (await onTry(text.trim())) && setText(''));
          }}
        >
          <label htmlFor={id} className="text-sm font-medium">
            Try a guideline
          </label>
          <textarea
            id={id}
            className="field field-area mt-1.5"
            rows={2}
            maxLength={240}
            placeholder="One sentence about how the agent should speak"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-3">
            <span>Examples:</span>
            {EXAMPLES.map((x) => (
              <button key={x.label} type="button" className="chip min-h-8 px-3 hover:bg-surface-2" onClick={() => setText(x.text)}>
                {x.label}
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <button type="submit" className="btn btn-primary" disabled={busy || blocked || pending || text.trim().length < 2}>
              {busy && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
              Test this change
            </button>
            <p className={`text-sm ${budget.reached ? 'font-medium text-warn' : 'text-ink-3'}`} data-testid="budget">
              {budget.reached || enoughTests ? budgetLine(budget) : `Approve at least ${IMPROVE_LIMITS.minTests} test questions first.`}
            </p>
          </div>
        </form>
      )}

      {trials.length > 0 && (
        <ul className="mt-5 divide-y divide-line border-t border-line" aria-label="Tested changes">
          {trials.map((t, i) => (
            <TrialItem
              // Opens by itself again once the result is in.
              key={`${t.trialId} ${t.status}`}
              trial={t}
              open={i === 0 || t.status === 'waiting' || t.status === 'running'}
              action={
                t.status === 'waiting' && (
                  <div className="flex flex-wrap gap-2">
                    {canTest && (
                      <button type="button" className="btn btn-primary" disabled={busy || blocked} onClick={() => run(() => onRun(t.trialId))}>
                        Test it now
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(() => onDiscard(t.trialId))}>
                      Discard
                    </button>
                  </div>
                )
              }
            />
          ))}
        </ul>
      )}

      <div className="mt-5 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-medium">What your agent follows now</h3>
          {data.canUndo && (
            <button type="button" className="btn btn-ghost min-h-10 px-3.5 text-sm" disabled={busy} onClick={() => run(onUndo)}>
              <Undo2 size={15} aria-hidden="true" /> Undo the last change
            </button>
          )}
        </div>
        {guidelines.length ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm marker:text-ink-3">
            {guidelines.map((g) => (
              <li key={g.id} className="break-words">
                {g.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-ink-3">Only the built-in instructions. No guideline has been added.</p>
        )}
      </div>
    </section>
  );
}
