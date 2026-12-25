import { useEffect, useState } from 'react';
import { ChevronRight, RotateCcw, Sprout, TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import type { CallSummaryDto, PromptVersionDto } from '@debrief/shared';
import { ApiError, api } from '../lib/api';
import { Comparison } from '../improve/Trial';
import { ErrorPanel } from '../components/ErrorPanel';
import { StartButton } from '../components/StartButton';
import { formatClock, timeAgo } from '../lib/site';
import { useServer } from '../lib/useServer';

const KIND = {
  seed: { label: 'Initial', Icon: Sprout },
  learned: { label: 'Learned', Icon: TrendingUp },
  rollback: { label: 'Rollback', Icon: RotateCcw },
} as const;

function Versions({ versions }: { versions: PromptVersionDto[] }) {
  return (
    <ol className="relative space-y-4 border-l border-line pl-6">
      {versions.map((v) => {
        const { label, Icon } = KIND[v.kind];
        return (
          <li key={v.version} className="relative">
            <span
              className={`absolute -left-[37px] grid h-6 w-6 place-items-center rounded-full border ${v.active ? 'border-ink bg-accent text-accent-ink' : 'border-line bg-surface text-ink-3'}`}
              aria-hidden="true"
            >
              <Icon size={12} />
            </span>
            <details className="card group p-4" open={v.active}>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold">v{v.version}</span>
                <span className="chip px-2 py-0 text-[0.7rem]">{label}</span>
                {v.active && <span className="chip border-ink px-2 py-0 text-[0.7rem] text-ink">Active</span>}
                <span className="text-xs text-ink-3">{timeAgo(v.createdAt)}</span>
                <span className="ml-auto tabular font-mono text-xs text-ink-3">
                  {v.callCount ? `${v.callCount} call${v.callCount === 1 ? '' : 's'} · avg ${v.meanScore}` : 'no scored calls yet'}
                </span>
                <span className="basis-full text-sm text-ink-2">{v.summary}</span>
              </summary>
              <div className="mt-3 border-t border-line pt-3">
                {v.guidelines.length ? (
                  <ul className="space-y-1.5 text-sm">
                    {v.guidelines.map((g) => (
                      <li key={g.id} className="flex gap-2">
                        <span className="text-ink-3">–</span>
                        <span>
                          {g.text} <span className="font-mono text-xs text-ink-3">since v{g.addedInVersion}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-3">Core instructions only; no learned guidelines.</p>
                )}
                {v.trial?.result && (
                  <div className="mt-4 border-t border-line pt-4">
                    <Comparison result={v.trial.result} />
                  </div>
                )}
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

export function HistoryPage() {
  const { phase, region } = useServer();
  const [calls, setCalls] = useState<CallSummaryDto[] | null>(null);
  const [versions, setVersions] = useState<PromptVersionDto[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    document.title = 'History · Debrief';
    if (phase !== 'ready' && phase !== 'paused') return;
    Promise.all([api.myCalls(), api.versions()]).then(
      ([c, v]) => {
        setCalls(c);
        setVersions(v);
      },
      (err: unknown) => setError(err instanceof ApiError ? err : new ApiError('INTERNAL', 0)),
    );
  }, [phase]);

  return (
    <div className="mx-auto grid max-w-6xl gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[1fr_1.2fr] lg:py-14">
      <section aria-labelledby="mine">
        <h1 id="mine" className="text-2xl font-semibold tracking-tight">
          Your calls
        </h1>
        <p className="mt-1 text-sm text-ink-2">Calls made from this browser in the last 30 days. No account needed.</p>
        <div className="mt-5">
          {error ? (
            <ErrorPanel code={error.code} detail={error.detail} />
          ) : !calls ? (
            <div className="space-y-2" aria-hidden="true">
              <div className="skeleton h-16" />
              <div className="skeleton h-16" />
            </div>
          ) : calls.length === 0 ? (
            <div className="card p-6">
              <p className="font-medium">No calls yet</p>
              <p className="mt-1 text-sm text-ink-2">
                {region && !region.live ? 'Live calls are off in your region, but you can hear a recorded one and read its review.' : 'Make one and its review will show up here.'}
              </p>
              <div className="mt-4">
                <StartButton />
              </div>
            </div>
          ) : (
            <ul className="space-y-2">
              {calls.map((c) => (
                <li key={c.callId}>
                  <Link to={`/calls/${c.callId}`} className="card flex items-center gap-4 p-4 transition-colors hover:bg-surface-2">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface-2 tabular font-mono text-sm font-semibold">{c.score ?? '—'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{new Date(c.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                      <span className="block text-sm text-ink-3">
                        {c.durationSec !== null ? formatClock(c.durationSec) : '—'} · agent v{c.promptVersion} · {c.status === 'complete' ? 'reviewed' : c.status}
                      </span>
                    </span>
                    <ChevronRight size={18} className="text-ink-3" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section aria-labelledby="evolution-title" id="evolution" className="scroll-mt-20">
        <h2 id="evolution-title" className="text-2xl font-semibold tracking-tight">
          How the agent has evolved
        </h2>
        <p className="mt-1 text-sm text-ink-2">
          One shared agent for everyone. Each version is a small, validated change to its learned guidelines. History is never rewritten: a rollback is a new version.
        </p>
        <div className="mt-6">{versions ? <Versions versions={versions} /> : !error && <div className="skeleton h-40" aria-hidden="true" />}</div>
      </section>
    </div>
  );
}
