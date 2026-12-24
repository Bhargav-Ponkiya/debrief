import { useEffect, useState } from 'react';
import { ArrowRight, Mic, ShieldCheck, TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import { LEARNING_THRESHOLD, SCENARIOS, type PromptVersionDto } from '@debrief/shared';
import { StartButton } from '../components/StartButton';
import { api } from '../lib/api';
import { useServer } from '../lib/useServer';
import { timeAgo } from '../lib/site';

const STEPS = [
  {
    Icon: Mic,
    title: 'Call',
    body: 'Talk to Sarah, the support agent for NovaTel, a fictional phone carrier. Speak naturally and interrupt her whenever you like.',
  },
  {
    Icon: ShieldCheck,
    title: 'Review',
    body: 'When you hang up, a second model scores the call on five criteria and quotes the evidence. Speed and dead air are measured, not guessed.',
  },
  {
    Icon: TrendingUp,
    title: 'Improve',
    body: `Below ${LEARNING_THRESHOLD} points, the reviewer can propose one new guideline. Guard rails check it before the next caller hears the change.`,
  },
];

function AgentCard() {
  const { phase } = useServer();
  const [versions, setVersions] = useState<PromptVersionDto[] | null>(null);
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'paused') return;
    api.versions().then(setVersions, () => setVersions([]));
  }, [phase]);
  const active = versions?.find((v) => v.active);
  const lastChange = versions?.find((v) => v.kind !== 'seed');

  return (
    <aside aria-label="Current agent" className="card relative overflow-hidden p-5 sm:p-6">
      <div className="flex items-center justify-between">
        <span className="eyebrow">Agent right now</span>
        <span className="chip">
          <span className="h-1.5 w-1.5 rounded-full bg-pass" aria-hidden="true" /> Shared by every caller
        </span>
      </div>
      {!versions ? (
        <div className="mt-5 space-y-3" aria-hidden="true">
          <div className="skeleton h-10 w-32" />
          <div className="skeleton h-4 w-full" />
          <div className="skeleton h-4 w-2/3" />
        </div>
      ) : (
        <>
          <p className="mt-4 flex items-baseline gap-2">
            <span className="text-5xl font-semibold tracking-tight">v{active?.version ?? 1}</span>
            <span className="text-ink-2">
              {active?.guidelines.length ?? 0} learned guideline{active?.guidelines.length === 1 ? '' : 's'}
            </span>
          </p>
          <p className="mt-3 text-sm text-ink-2">
            {lastChange ? (
              <>
                Last change {timeAgo(lastChange.createdAt)}: <span className="text-ink">{lastChange.summary}</span>
              </>
            ) : (
              'No calls have changed it yet. Yours could be the first.'
            )}
          </p>
          <Link
            to="/history#evolution"
            className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
          >
            See how it has evolved <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </>
      )}
    </aside>
  );
}

export function Home() {
  const { region } = useServer();
  const recordedOnly = region !== null && !region.live;
  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <section className="grid gap-10 py-12 sm:py-16 lg:grid-cols-[1.35fr_1fr] lg:items-center lg:py-20">
        <div className="fade-in">
          <p className="eyebrow">Live voice AI demo</p>
          <h1 className="mt-3 text-4xl font-semibold leading-[1.05] tracking-tight text-balance sm:text-5xl lg:text-6xl">
            {recordedOnly ? 'Hear an AI support agent take a call. Then see it graded.' : 'Call an AI support agent. Then watch it grade itself.'}
          </h1>
          <p className="mt-5 max-w-xl text-lg text-ink-2 text-pretty">
            Debrief is a real-time voice agent that reviews every call it takes and, when it falls short, teaches itself one guideline for the next caller.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <StartButton />
            <Link to="/how-it-works" className="btn btn-ghost">
              How it works
            </Link>
          </div>
          {recordedOnly ? (
            <p className="mt-4 text-sm text-ink-3">1 minute 14 seconds, with sound · no microphone needed</p>
          ) : (
            <p className="mt-4 text-sm text-ink-3">
              Needs a microphone · calls last up to 3 minutes · your audio is never recorded ·{' '}
              <Link to="/recorded-call" className="font-medium text-ink-2 underline underline-offset-4 hover:text-ink">
                or hear a sample call
              </Link>
            </p>
          )}
        </div>
        <AgentCard />
      </section>

      <section aria-labelledby="steps" className="border-t border-line py-12">
        <h2 id="steps" className="eyebrow">
          How a call works
        </h2>
        <ol className="mt-6 grid gap-4 sm:grid-cols-3">
          {STEPS.map(({ Icon, title, body }, i) => (
            <li key={title} className="card p-5">
              <div className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-accent text-accent-ink">
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className="font-mono text-xs text-ink-3">0{i + 1}</span>
              </div>
              <h3 className="mt-4 text-lg font-semibold">{title}</h3>
              <p className="mt-1.5 text-sm text-ink-2">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      {!recordedOnly && (
        <section aria-labelledby="scenarios" className="border-t border-line py-12">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="scenarios" className="text-2xl font-semibold tracking-tight">
                Not sure what to say?
              </h2>
              <p className="mt-1 text-ink-2">Pick a situation. The lines stay on screen during the call.</p>
            </div>
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {SCENARIOS.map((s) => (
              <article key={s.id} className="card flex flex-col p-5">
                <h3 className="font-semibold">{s.title}</h3>
                <p className="mt-1 text-sm text-ink-2">{s.summary}</p>
                <ul className="mt-4 flex-1 space-y-2 border-l-2 border-accent pl-3 text-sm text-ink">
                  {s.lines.map((l) => (
                    <li key={l}>“{l}”</li>
                  ))}
                </ul>
                <div className="mt-5">
                  <StartButton scenario={s.id} label="Call about this" variant="ghost" />
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
