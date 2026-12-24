import { useEffect, useState } from 'react';
import { ArrowRight, FileText, FileUp, Phone, Play } from 'lucide-react';
import { Link } from 'react-router';
import { LEARNING_THRESHOLD, SCENARIOS, type PromptVersionDto } from '@debrief/shared';
import { StartButton } from '../components/StartButton';
import { api } from '../lib/api';
import { useServer } from '../lib/useServer';
import { timeAgo } from '../lib/site';

const STEPS = [
  { title: 'It reads', body: 'Drop in a PDF, a text file or a web page. The agent is ready within seconds.' },
  { title: 'It answers', body: 'Call it from the browser and interrupt whenever you like. The passage behind each answer shows up as it speaks.' },
  { title: 'It admits gaps', body: 'If the documents don’t say, it tells the caller so and takes a message for your team.' },
  {
    title: 'It gets reviewed',
    body: `A second model scores every call. Below ${LEARNING_THRESHOLD} points it can propose one new guideline, which has to pass fixed checks.`,
  },
];

/** A question, the spoken answer and the passage behind it, from the sample handbook. */
function Example() {
  return (
    <figure className="example" aria-labelledby="example-caption">
      <p className="example-step ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-sm bg-ink px-4 py-2.5 text-bg" style={{ '--i': 1 } as React.CSSProperties}>
        How much is a full service?
      </p>
      <div className="example-step mt-4 flex items-end gap-2.5" style={{ '--i': 3 } as React.CSSProperties}>
        <span className="mini-orb" aria-hidden="true" />
        <p className="min-w-0 rounded-2xl rounded-bl-sm bg-surface-2 px-4 py-2.5">
          A full service is $120. It includes everything in the basic service, plus wheel truing, new cables and a deep clean.
        </p>
      </div>
      <div className="example-step mt-3 rounded-xl border border-line bg-bg p-3.5" style={{ '--i': 5 } as React.CSSProperties}>
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <FileText size={15} aria-hidden="true" /> larkspur-cycles-handbook.md
        </p>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
          A basic service costs $45 and includes a brake and gear adjustment, a chain clean and a safety check.{' '}
          <mark className="mark example-mark">A full service costs $120 and adds wheel truing, new cables and a deep clean.</mark>
        </p>
      </div>
      <figcaption id="example-caption" className="mt-4 text-xs text-ink-3">
        An example with the sample handbook of a made-up bike shop.
      </figcaption>
    </figure>
  );
}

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
      <section className="grid gap-10 py-10 sm:py-16 lg:grid-cols-[1.25fr_1fr] lg:items-center lg:gap-14 lg:py-20">
        <div className="fade-in">
          <h1 className="text-4xl font-semibold leading-[1.05] tracking-tight text-balance sm:text-5xl lg:text-6xl">Your documents, answering the phone</h1>
          <p className="mt-5 max-w-xl text-lg text-ink-2 text-pretty">
            Give Debrief your company’s documents. It answers your customers by voice, shows where each answer comes from, and says so when it doesn’t know.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            {recordedOnly ? (
              <Link to="/recorded-call" className="btn btn-primary">
                <Play size={16} aria-hidden="true" /> Play a recorded call
              </Link>
            ) : (
              <>
                <Link to="/setup" className="btn btn-primary">
                  <FileUp size={16} aria-hidden="true" /> Use your documents
                </Link>
                <a href="#novatel" className="btn btn-ghost">
                  <Phone size={16} aria-hidden="true" /> Call the demo company
                </a>
              </>
            )}
          </div>
          <p className="mt-4 text-sm text-ink-3">
            {recordedOnly ? (
              '1 minute 14 seconds, with sound. It’s the NovaTel demo, an agent with built-in answers instead of documents.'
            ) : (
              <>
                Free, no account. You call from this browser, not from a phone number, for up to 3 minutes.{' '}
                <Link to="/recorded-call" className="font-medium text-ink-2 underline underline-offset-4 hover:text-ink">
                  Hear a recorded one
                </Link>
              </>
            )}
          </p>
        </div>
        <Example />
      </section>

      <section aria-labelledby="steps" className="border-t border-line py-12">
        <h2 id="steps" className="text-2xl font-semibold tracking-tight">
          What happens
        </h2>
        <ol className="mt-6 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(({ title, body }) => (
            <li key={title} className="border-l-2 border-accent pl-4">
              <h3 className="font-semibold">{title}</h3>
              <p className="mt-1 text-sm text-ink-2">{body}</p>
            </li>
          ))}
        </ol>
        <Link to="/how-it-works" className="mt-7 inline-flex items-center gap-1 text-sm font-medium underline decoration-line-strong underline-offset-4 hover:decoration-ink">
          How it works in detail <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </section>

      <section id="novatel" aria-labelledby="novatel-title" className="scroll-mt-14 border-t border-line py-12">
        <div className="grid gap-8 lg:grid-cols-[1.25fr_1fr] lg:items-center">
          <div>
            <h2 id="novatel-title" className="text-2xl font-semibold tracking-tight">
              {recordedOnly ? 'The recorded call: NovaTel' : 'No documents? Call NovaTel'}
            </h2>
            <p className="mt-2 max-w-xl text-ink-2">
              Sarah handles support for NovaTel, a made-up phone company. She is one shared agent, so what she learns from your call changes the next caller’s.
            </p>
            <div className="mt-5">
              <StartButton />
            </div>
          </div>
          <AgentCard />
        </div>
        {!recordedOnly && (
          <>
            <h3 className="mt-10 font-semibold">Not sure what to say? Pick a situation</h3>
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              {SCENARIOS.map((s) => (
                <article key={s.id} className="card flex flex-col p-5">
                  <h4 className="font-semibold">{s.title}</h4>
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
          </>
        )}
      </section>
    </div>
  );
}
