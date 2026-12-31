import { Link } from 'react-router';
import type { CallDetailDto } from '@debrief/shared';
import { ErrorPanel } from '../components/ErrorPanel';
import { Criteria, Latency, Learning, ScoreRing } from './parts';
import { Timeline } from './Timeline';

/** The finished review of one call: score, what the agent learned, response times and transcript. */
export function Review({ call, recorded = false, credential = null, workspaceId }: { call: CallDetailDto; recorded?: boolean; credential?: string | null; workspaceId?: string }) {
  const card = call.scorecard;
  const cut = card?.criteria.some((c) => c.id === 'clear_resolution' && c.applicable === false);
  // The page's heading already shows the first sentence of a live call's summary.
  const summary = card && (recorded ? card.summary : card.summary.split('. ').slice(1).join('. '));
  return (
    <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.15fr] lg:items-start [&>*]:min-w-0">
      <div className="contents lg:block lg:space-y-6">
        {card ? (
          <section aria-labelledby="score" className="card p-5 sm:p-6">
            <h2 id="score" className="sr-only">
              Score
            </h2>
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <ScoreRing card={card} />
              <p className="text-ink-2">
                {cut ? 'The call ended too early for a full score. ' : ''}
                {summary}
              </p>
            </div>
            <div className="mt-4">
              <Criteria card={card} />
            </div>
            <details className="mt-2 text-xs text-ink-3">
              <summary className="min-h-6 cursor-pointer font-medium">How this is scored</summary>
              <p className="mt-1">
                Reviewed by {card.reviewerModel}. Weights are fixed in code and the score is computed, not generated. Criteria marked n/a didn’t come up and are left out.
              </p>
            </details>
          </section>
        ) : call.error?.code === 'ANALYSIS_FAILED' ? (
          <ErrorPanel code="ANALYSIS_FAILED" detail={call.error.detail} />
        ) : (
          <section className="card p-6">
            <h2 className="font-semibold">Nothing to score</h2>
            <p className="mt-1 text-sm text-ink-2">{call.learning?.kind === 'skipped' ? call.learning.reason : 'The call ended before any conversation happened.'}</p>
          </section>
        )}
        {call.error && call.error.code !== 'ANALYSIS_FAILED' && <ErrorPanel code={call.error.code} detail={call.error.detail} compact />}
        <section aria-labelledby="learning" className="card order-3 p-5 sm:p-6">
          <h2 id="learning" className="eyebrow mb-3">
            What the agent learned
          </h2>
          <Learning call={call} recorded={recorded} workspaceId={workspaceId} />
        </section>
        {(workspaceId || recorded) && call.gaps?.length > 0 && (
          <section aria-labelledby="call-gaps" className="card order-3 p-5 sm:p-6">
            <h2 id="call-gaps" className="eyebrow mb-3">
              {recorded ? 'Missing from the document' : 'Missing from your documents'}
            </h2>
            <ul className="list-disc space-y-1 pl-5 marker:text-ink-3">
              {call.gaps.map((q) => (
                <li key={q} className="break-words">
                  {q}
                </li>
              ))}
            </ul>
            {workspaceId ? (
              <Link to={`/w/${workspaceId}/improve`} className="mt-3 inline-block text-sm font-medium underline underline-offset-4">
                Answer {call.gaps.length === 1 ? 'it' : 'them'}
              </Link>
            ) : (
              <p className="mt-3 text-sm text-ink-2">The owner can answer it, and the next caller gets that answer.</p>
            )}
          </section>
        )}
        <section aria-labelledby="latency" className="card order-3 p-5 sm:p-6">
          <h2 id="latency" className="eyebrow mb-3">
            Response time
          </h2>
          <Latency metrics={call.metrics} recorded={recorded} />
        </section>
      </div>
      <section aria-labelledby="transcript" className="order-2 lg:order-none">
        <h2 id="transcript" className="text-xl font-semibold tracking-tight">
          The call, reply by reply
        </h2>
        <p className="mb-5 mt-1 text-sm text-ink-3">Open a reply for its review, source and timing.</p>
        {call.turns.length ? <Timeline call={call} recorded={recorded} credential={credential} /> : <p className="text-sm text-ink-3">No conversation was captured.</p>}
      </section>
    </div>
  );
}
