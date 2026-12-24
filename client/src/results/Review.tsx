import type { CallDetailDto } from '@debrief/shared';
import { Transcript } from '../call/Transcript';
import { ErrorPanel } from '../components/ErrorPanel';
import { Criteria, Latency, Learning, ScoreRing } from './parts';

/** The finished review of one call: score, what the agent learned, response times and transcript. */
export function Review({ call, recorded = false }: { call: CallDetailDto; recorded?: boolean }) {
  const card = call.scorecard;
  return (
    <div className="mt-8 grid gap-6 lg:grid-cols-[1.1fr_1fr]">
      <div className="space-y-6">
        {card ? (
          <section aria-labelledby="score" className="card p-5 sm:p-6">
            <h2 id="score" className="sr-only">
              Score
            </h2>
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <ScoreRing score={card.score} />
              <p className="text-ink-2">{card.summary}</p>
            </div>
            <div className="mt-4">
              <Criteria card={card} />
            </div>
            <p className="mt-2 text-xs text-ink-3">
              Reviewed by {card.reviewerModel}. Weights are fixed in code and the score is computed, not generated. Criteria marked n/a didn’t come up and are left out.
            </p>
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
        <section aria-labelledby="learning" className="card p-5 sm:p-6">
          <h2 id="learning" className="eyebrow mb-3">
            What the agent learned
          </h2>
          <Learning outcome={call.learning} recorded={recorded} />
        </section>
        <section aria-labelledby="latency" className="card p-5 sm:p-6">
          <h2 id="latency" className="eyebrow mb-3">
            Response time
          </h2>
          <Latency metrics={call.metrics} recorded={recorded} />
        </section>
      </div>
      <section aria-labelledby="transcript" className="card p-5 sm:p-6">
        <h2 id="transcript" className="eyebrow mb-4">
          Transcript
        </h2>
        {call.turns.length ? <Transcript turns={call.turns} customer={recorded ? 'Caller' : 'You'} /> : <p className="text-sm text-ink-3">No conversation was captured.</p>}
      </section>
    </div>
  );
}
