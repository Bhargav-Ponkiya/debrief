import { useEffect, useState } from 'react';
import { ArrowLeft, Download, Loader2, Phone } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import type { CallDetailDto } from '@debrief/shared';
import { ApiError, api } from '../lib/api';
import { ErrorPanel } from '../components/ErrorPanel';
import { Review } from '../results/Review';
import { formatClock } from '../lib/site';
import { useServer } from '../lib/useServer';
import { credentialFor } from '../lib/workspace';

function downloadTranscript(call: CallDetailDto) {
  const lines = [
    `Debrief call ${call.callId}`,
    `Date: ${new Date(call.createdAt).toLocaleString()}`,
    `Agent version: v${call.promptVersion}`,
    call.scorecard ? `Score: ${call.scorecard.score}/100` : 'Score: not reviewed',
    '',
    ...call.turns.map(
      (t) =>
        `[${formatClock(t.atMs / 1000)}] ${t.speaker === 'agent' ? 'Agent' : 'Customer'}: ${t.text}${t.interrupted ? ' (cut off)' : ''}${t.sources?.length ? ` [source: ${t.sources.map((s) => [s.documentName, s.label].filter(Boolean).join(', ')).join('; ')}]` : ''}`,
    ),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `debrief-call-${call.callId.slice(0, 8)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

export function ResultPage() {
  const { callId = '', workspaceId } = useParams();
  const { region } = useServer();
  const [credential] = useState(() => (workspaceId ? credentialFor(workspaceId) : null));
  const base = workspaceId ? `/w/${workspaceId}` : '';
  const navigate = useNavigate();
  const [call, setCall] = useState<CallDetailDto | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    document.title = 'Call review · Debrief';
    let stop = false;
    let testing = false;
    const startedAt = Date.now();
    const poll = async () => {
      while (!stop) {
        try {
          const c = workspaceId && !credential ? await Promise.reject(new ApiError('WORKSPACE_NOT_FOUND', 404)) : await api.call(callId, credential);
          if (stop) return;
          setCall(c);
          // The score is saved a moment before the decision about learning from the call.
          if (c.status === 'failed' || (c.status === 'complete' && c.learning && c.learning.kind !== 'testing')) return;
          testing = c.learning?.kind === 'testing';
        } catch (err) {
          if (!stop) setError(err instanceof ApiError ? err : new ApiError('INTERNAL', 0));
          return;
        }
        if (Date.now() - startedAt > 20_000) setSlow(true);
        // A test run takes about a minute, and longer when others are ahead of it.
        if (Date.now() - startedAt > (testing ? 600_000 : 90_000)) return;
        await new Promise((r) => setTimeout(r, testing ? 3000 : 1500));
      }
    };
    void poll();
    return () => {
      stop = true;
    };
  }, [callId, workspaceId, credential]);

  if (error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <ErrorPanel code={error.code} detail={error.detail} />
        <Link to={base || '/'} className="mt-4 inline-block text-sm font-medium underline underline-offset-4">
          {base ? 'Back to the workspace' : 'Back to home'}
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
          {base ? (
            <Link to={base} className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-2 hover:text-ink">
              <ArrowLeft size={15} aria-hidden="true" /> Workspace
            </Link>
          ) : (
            <p className="eyebrow">Call review</p>
          )}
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
          {region?.live !== false && (
            <button type="button" className="btn btn-primary" onClick={() => navigate(`${base}/call`)}>
              <Phone size={16} aria-hidden="true" /> Call again
            </button>
          )}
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
        call && <Review call={call} credential={credential} workspaceId={workspaceId} />
      )}
    </div>
  );
}
