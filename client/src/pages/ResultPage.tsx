import { useEffect, useState } from 'react';
import { Download, Loader2, Phone } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import type { CallDetailDto } from '@debrief/shared';
import { ApiError, api } from '../lib/api';
import { ErrorPanel } from '../components/ErrorPanel';
import { Transcript } from '../call/Transcript';
import { Criteria, Latency, Learning, ScoreRing } from '../results/parts';
import { formatClock } from '../lib/site';

function downloadTranscript(call: CallDetailDto) {
  const lines = [
    `Debrief call ${call.callId}`,
    `Date: ${new Date(call.createdAt).toLocaleString()}`,
    `Agent version: v${call.promptVersion}`,
    call.scorecard ? `Score: ${call.scorecard.score}/100` : 'Score: not reviewed',
    '',
    ...call.turns.map((t) => `[${formatClock(t.atMs / 1000)}] ${t.speaker === 'agent' ? 'Agent' : 'Customer'}: ${t.text}${t.interrupted ? ' (cut off)' : ''}`),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `debrief-call-${call.callId.slice(0, 8)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

export function ResultPage() {
  const { callId = '' } = useParams();
  const navigate = useNavigate();
  const [call, setCall] = useState<CallDetailDto | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    document.title = 'Call review · Debrief';
    let stop = false;
    const startedAt = Date.now();
    const poll = async () => {
      while (!stop) {
        try {
          const c = await api.call(callId);
          if (stop) return;
          setCall(c);
          if (c.status === 'complete' || c.status === 'failed') return;
        } catch (err) {
          if (!stop) setError(err instanceof ApiError ? err : new ApiError('INTERNAL', 0));
          return;
        }
        if (Date.now() - startedAt > 20_000) setSlow(true);
        if (Date.now() - startedAt > 90_000) return;
        await new Promise((r) => setTimeout(r, 1500));
      }
    };
    void poll();
    return () => {
      stop = true;
    };
  }, [callId]);

  if (error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <ErrorPanel code={error.code} detail={error.detail} />
        <Link to="/" className="mt-4 inline-block text-sm font-medium underline underline-offset-4">
          Back to home
        </Link>
      </div>
    );
  }

  const reviewing = !call || call.status === 'analyzing' || call.status === 'live' || call.status === 'created';
  const card = call?.scorecard ?? null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Call review</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            {reviewing ? 'Reviewing your call…' : card ? card.summary.split('. ')[0].replace(/\.$/, '') + '.' : 'Call finished'}
          </h1>
          {call && (
            <p className="mt-2 text-sm text-ink-3">
              {new Date(call.createdAt).toLocaleString()} · {call.durationSec !== null ? formatClock(call.durationSec) : '—'} · agent v{call.promptVersion}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {call && call.turns.length > 0 && (
            <button type="button" className="btn btn-ghost" onClick={() => downloadTranscript(call)}>
              <Download size={16} aria-hidden="true" /> Transcript
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => navigate('/call')}>
            <Phone size={16} aria-hidden="true" /> Call again
          </button>
        </div>
      </div>

      {reviewing ? (
        <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1fr]" aria-busy="true">
          <div className="card flex items-center gap-4 p-6">
            <Loader2 className="animate-spin text-ink-3" aria-hidden="true" />
            <p className="text-ink-2" role="status">
              A reviewer model is scoring the call against the rubric{slow ? ', which is taking longer than usual' : ''}. This usually takes 5–15 seconds.
            </p>
          </div>
          <div className="card space-y-3 p-6" aria-hidden="true">
            <div className="skeleton h-5 w-1/2" />
            <div className="skeleton h-4 w-full" />
            <div className="skeleton h-4 w-5/6" />
          </div>
        </div>
      ) : (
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
            ) : call?.error?.code === 'ANALYSIS_FAILED' ? (
              <ErrorPanel code="ANALYSIS_FAILED" detail={call.error.detail} />
            ) : (
              <section className="card p-6">
                <h2 className="font-semibold">Nothing to score</h2>
                <p className="mt-1 text-sm text-ink-2">{call?.learning?.kind === 'skipped' ? call.learning.reason : 'The call ended before any conversation happened.'}</p>
              </section>
            )}
            {call?.error && call.error.code !== 'ANALYSIS_FAILED' && <ErrorPanel code={call.error.code} detail={call.error.detail} compact />}
            <section aria-labelledby="learning" className="card p-5 sm:p-6">
              <h2 id="learning" className="eyebrow mb-3">
                What the agent learned
              </h2>
              <Learning outcome={call?.learning ?? null} />
            </section>
            <section aria-labelledby="latency" className="card p-5 sm:p-6">
              <h2 id="latency" className="eyebrow mb-3">
                Response time
              </h2>
              <Latency metrics={call?.metrics ?? []} />
            </section>
          </div>
          <section aria-labelledby="transcript" className="card p-5 sm:p-6">
            <h2 id="transcript" className="eyebrow mb-4">
              Transcript
            </h2>
            {call && call.turns.length ? <Transcript turns={call.turns} /> : <p className="text-sm text-ink-3">No conversation was captured.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
