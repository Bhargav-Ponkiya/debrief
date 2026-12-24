import { useEffect, useState } from 'react';
import { Gauge, Loader2, Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { SCENARIOS, median, type WorkspaceDto } from '@debrief/shared';
import { useCall } from '../call/useCall';
import { Orb } from '../call/Orb';
import { Sources } from '../call/Sources';
import { Transcript } from '../call/Transcript';
import { ErrorPanel } from '../components/ErrorPanel';
import { api } from '../lib/api';
import { SAMPLE, SAMPLE_QUESTIONS } from '../lib/documents';
import { formatClock, formatMs } from '../lib/site';
import { useServer } from '../lib/useServer';
import { credentialFor, savedWorkspaces } from '../lib/workspace';

function Primer({ onStart, disabled, company }: { onStart: () => void; disabled: boolean; company: string | null }) {
  return (
    <div className="mx-auto max-w-lg fade-in">
      <div className="card p-6 sm:p-8">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-accent text-accent-ink">
          <Mic size={22} aria-hidden="true" />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Your browser will ask for the microphone</h1>
        <p className="mt-3 text-ink-2">
          {company ? `The agent for ${company}` : 'Sarah'} needs to hear you. Audio is never stored. The transcript and its review are kept for{' '}
          {company ? 'up to 30 days, or until you delete the workspace' : '30 days'}.
        </p>
        <ul className="mt-4 list-disc space-y-1.5 pl-5 text-sm text-ink-2 marker:text-ink-3">
          <li>Headphones work best; speakers are fine too.</li>
          <li>Interrupt any time. The agent stops and listens.</li>
          <li>Deepgram and Google Gemini process your speech, so please don’t share real personal details.</li>
          <li>For visitors aged 18 and over, as Google’s terms require.</li>
        </ul>
        <button type="button" className="btn btn-primary mt-6 w-full sm:w-auto" onClick={onStart} disabled={disabled} autoFocus>
          <Mic size={16} aria-hidden="true" /> Allow microphone and call
        </button>
      </div>
    </div>
  );
}

function CueCard({ initial }: { initial: string | null }) {
  const [active, setActive] = useState(initial && SCENARIOS.some((s) => s.id === initial) ? initial : SCENARIOS[0].id);
  const scenario = SCENARIOS.find((s) => s.id === active)!;
  return (
    <section aria-label="Suggested lines" className="card p-4">
      <div role="tablist" aria-label="Scenario" className="flex flex-wrap gap-1">
        {SCENARIOS.map((s) => (
          <button
            key={s.id}
            role="tab"
            type="button"
            aria-selected={s.id === active}
            onClick={() => setActive(s.id)}
            className={`min-h-11 rounded-full px-3 text-xs font-medium transition-colors sm:min-h-8 ${s.id === active ? 'bg-ink text-bg' : 'text-ink-2 hover:bg-surface-2'}`}
          >
            {s.title}
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-3">{scenario.summary} Try saying:</p>
      <ol className="mt-2 space-y-1.5 text-sm">
        {scenario.lines.map((l, i) => (
          <li key={l} className="flex gap-2">
            <span className="tabular text-xs leading-5 text-ink-3">{i + 1}</span>“{l}”
          </li>
        ))}
      </ol>
    </section>
  );
}

function Countdown({ since, max }: { since: number | null; max: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = since ? max - (now - since) / 1000 : max;
  return (
    <span className={`chip tabular ${left < 20 ? 'border-fail/40 text-fail' : ''}`} aria-label={`${Math.round(left)} seconds left`}>
      {formatClock(left)} left
    </span>
  );
}

/** A call to the NovaTel demo, or, under /w/:workspaceId, to an agent that answers from that workspace's documents. */
export function CallPage() {
  const [params] = useSearchParams();
  const { workspaceId } = useParams();
  const [credential] = useState(() => (workspaceId ? credentialFor(workspaceId) : null));
  const [savedName] = useState(() => (workspaceId ? (savedWorkspaces().find((w) => w.id === workspaceId)?.name ?? 'your company') : null));
  const base = workspaceId ? `/w/${workspaceId}` : '';
  const navigate = useNavigate();
  const { phase, region } = useServer();
  const { state, start, hangup, toggleMute, unlockAudio, reset, levels } = useCall(credential);
  const { stage, error, metrics } = state;
  const [workspace, setWorkspace] = useState<WorkspaceDto | null>(null);

  // Once the call is over, the results page takes it from here.
  useEffect(() => {
    if (stage === 'ended' && state.callId) navigate(`${base}/calls/${state.callId}`, { replace: true });
  }, [stage, state.callId, navigate, base]);

  useEffect(() => {
    document.title = stage === 'live' ? '● On a call · Debrief' : 'Call · Debrief';
  }, [stage]);

  useEffect(() => {
    if (credential && phase === 'ready') api.workspace(credential).then(setWorkspace, () => undefined);
  }, [credential, phase]);

  if (workspaceId && !credential) return <Navigate to={base} replace />;
  if (region && !region.live && (stage === 'idle' || error?.code === 'REGION_RESTRICTED')) return <Navigate to="/recorded-call" replace />;

  if (stage === 'idle') {
    return (
      <div className="px-4 py-12 sm:py-20">
        <Primer company={workspace?.name ?? savedName} onStart={() => void start()} disabled={phase !== 'ready' || !region} />
        {phase !== 'ready' && <p className="mt-4 text-center text-sm text-ink-3">The button unlocks once the server is awake.</p>}
      </div>
    );
  }

  if (stage === 'error' && error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-12 sm:py-20">
        <ErrorPanel
          code={error.code}
          detail={error.detail}
          onRetry={() => {
            reset();
            void start();
          }}
        />
        <div className="mt-4 text-center">
          {error.code === 'REGION_RESTRICTED' && (
            <Link to="/recorded-call" className="btn btn-primary mb-4">
              Play a recorded call
            </Link>
          )}
          <Link to={base || '/'} className="text-sm font-medium text-ink-2 underline underline-offset-4">
            {base ? 'Back to the workspace' : 'Back to home'}
          </Link>
        </div>
      </div>
    );
  }

  const latest = metrics[metrics.length - 1];
  const med = median(metrics.map((m) => m.totalMs));
  const connecting = stage === 'mic' || stage === 'connecting';
  const about = state.about?.replyId === state.streamingId ? state.about : null;
  const isSample = workspace?.documents.some((d) => d.name === SAMPLE.file) ?? false;
  const empty = state.turns.length === 0 && !state.partial && !state.streaming;

  const transcript = (
    <section
      aria-label="Live transcript"
      className={`card flex flex-col p-4 ${base ? 'min-h-[320px] sm:p-6 lg:h-[calc(100dvh-9rem)] lg:min-h-[480px]' : 'max-h-[60vh] min-h-[220px] lg:max-h-none lg:flex-1'}`}
    >
      <h2 className="eyebrow mb-3">{base ? 'Answers and their sources' : 'Transcript'}</h2>
      {/* On phones a workspace call scrolls with the page, so a source or a form is never squeezed into a small box. */}
      <div className={`min-h-0 flex-1 pr-1 ${base ? 'lg:overflow-y-auto' : 'overflow-y-auto'}`} data-scroll>
        {empty ? (
          <p className="text-sm text-ink-3">{connecting ? 'Connecting the call…' : 'The agent will greet you in a moment.'}</p>
        ) : (
          <Transcript
            turns={state.turns}
            partial={state.partial}
            streaming={state.streaming ? { text: state.streaming, grounding: about?.grounding, sources: about?.sources } : null}
            live
            aside={
              base
                ? (row, question) =>
                    row.grounding && row.grounding !== 'chat' ? (
                      <Sources
                        index={row.index}
                        grounding={row.grounding}
                        sources={row.sources}
                        reply={row.text}
                        question={question}
                        callId={state.callId}
                        credential={credential}
                        live
                      />
                    ) : null
                : undefined
            }
          />
        )}
      </div>
    </section>
  );

  return (
    <div
      className={`mx-auto grid max-w-6xl gap-4 [&>*]:min-w-0 px-4 py-4 sm:gap-6 sm:px-6 sm:py-6 lg:py-8 ${base ? 'lg:grid-cols-[340px_1fr] lg:items-start' : 'lg:grid-cols-[1fr_380px]'}`}
    >
      <section
        aria-label="Call"
        className={`card p-4 sm:p-6 ${base ? 'call-bar sticky top-16 z-20 lg:top-20 lg:flex lg:min-h-[480px] lg:flex-col' : 'flex min-h-[420px] flex-col'}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {stage === 'live' ? (
            <span className="chip text-ink">
              <span className="live-dot" aria-hidden="true" /> Live
            </span>
          ) : (
            <span className="chip">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {stage === 'mic' ? 'Waiting for microphone' : stage === 'ending' ? 'Ending call' : 'Connecting'}
            </span>
          )}
          {!base && state.promptVersion !== null && <span className="chip">Agent v{state.promptVersion}</span>}
          <span className="chip tabular" title="Measured on the server, from the end of your speech to the first sound of the reply">
            <Gauge size={12} aria-hidden="true" />
            {latest ? `last reply ${formatMs(latest.totalMs)}` : 'no replies yet'}
            {!base && med !== null && metrics.length > 1 ? ` · median ${formatMs(med)}` : ''}
          </span>
          <span className="ml-auto">{stage === 'live' && <Countdown since={state.liveSince} max={state.maxCallSeconds} />}</span>
        </div>

        <div className={`flex flex-1 items-center ${base ? 'mt-3 lg:mt-0 lg:justify-center lg:py-8' : 'justify-center py-8'}`}>
          <Orb state={connecting ? 'connecting' : state.agentState} levels={levels} muted={state.muted} interrupted={state.cutIn} size={base ? 'bar' : 'full'} />
        </div>

        {state.needsAudioUnlock && (
          <button type="button" className="btn btn-accent mx-auto mb-4" onClick={() => void unlockAudio()}>
            <Volume2 size={16} aria-hidden="true" /> Tap to hear the agent
          </button>
        )}
        {state.warning && stage === 'live' && (
          <p role="status" className="mx-auto mb-4 rounded-full bg-warn-bg px-3 py-1 text-sm text-ink">
            {state.warning}
          </p>
        )}
        {error && (
          <div className="mb-4">
            <ErrorPanel code={error.code} detail={error.detail} compact />
          </div>
        )}

        <div className={`flex items-center justify-center gap-3 ${base ? 'call-controls' : ''}`}>
          <button
            type="button"
            className="btn btn-ghost h-12 w-12 rounded-full p-0"
            onClick={() => void toggleMute()}
            disabled={stage !== 'live'}
            aria-pressed={state.muted}
            aria-label={state.muted ? 'Unmute microphone' : 'Mute microphone'}
          >
            {state.muted ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={`btn btn-danger h-12 ${base ? 'px-4 lg:px-6' : 'px-6'}`}
            aria-label={stage === 'ending' ? undefined : 'End call'}
            onClick={hangup}
            disabled={stage === 'ending'}
          >
            <PhoneOff size={18} aria-hidden="true" />{' '}
            {stage === 'ending' ? (
              'Ending…'
            ) : base ? (
              <span>
                End<span className="hidden lg:inline"> call</span>
              </span>
            ) : (
              'End call'
            )}
          </button>
        </div>

        {isSample && (
          <div className="mt-6 hidden border-t border-line pt-4 text-sm lg:block">
            <p className="text-ink-3">Try asking:</p>
            <ul className="mt-1.5 space-y-1.5">
              {SAMPLE_QUESTIONS.map((q) => (
                <li key={q.ask}>“{q.ask}”</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {base ? (
        transcript
      ) : (
        <div className="flex min-h-0 flex-col gap-4">
          <CueCard initial={params.get('s')} />
          {transcript}
        </div>
      )}
    </div>
  );
}
