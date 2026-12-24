import { useEffect, useState } from 'react';
import { Gauge, Loader2, Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { SCENARIOS, median } from '@debrief/shared';
import { useCall } from '../call/useCall';
import { Orb } from '../call/Orb';
import { Transcript } from '../call/Transcript';
import { ErrorPanel } from '../components/ErrorPanel';
import { formatClock, formatMs } from '../lib/site';
import { useServer } from '../lib/useServer';

function Primer({ onStart, disabled }: { onStart: () => void; disabled: boolean }) {
  return (
    <div className="mx-auto max-w-lg fade-in">
      <div className="card p-6 sm:p-8">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-accent text-accent-ink">
          <Mic size={22} aria-hidden="true" />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Your browser will ask for the microphone</h1>
        <p className="mt-3 text-ink-2">
          Sarah needs to hear you. Your voice streams to the agent in real time. Audio is never stored; the transcript and its review are kept for 30 days.
        </p>
        <ul className="mt-4 space-y-1.5 text-sm text-ink-2">
          <li>• Headphones give the best experience; speakers work too.</li>
          <li>• Interrupt any time. She’ll stop and listen.</li>
          <li>• Speech is processed by Deepgram and Google Gemini, so please don’t share real personal details.</li>
          <li>• For visitors aged 18 and over, as Google’s terms require.</li>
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
            className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${s.id === active ? 'bg-ink text-bg' : 'text-ink-2 hover:bg-surface-2'}`}
          >
            {s.title}
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-3">{scenario.summary} Try saying:</p>
      <ol className="mt-2 space-y-1.5 text-sm">
        {scenario.lines.map((l, i) => (
          <li key={l} className="flex gap-2">
            <span className="font-mono text-xs leading-5 text-ink-3">{i + 1}</span>“{l}”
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
    <span className={`chip tabular font-mono ${left < 20 ? 'border-fail/40 text-fail' : ''}`} aria-label={`${Math.round(left)} seconds left`}>
      {formatClock(left)} left
    </span>
  );
}

export function CallPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { phase, region } = useServer();
  const { state, start, hangup, toggleMute, unlockAudio, reset, levels } = useCall();
  const { stage, error, metrics } = state;

  // Once the call is over, the results page takes it from here.
  useEffect(() => {
    if (stage === 'ended' && state.callId) navigate(`/calls/${state.callId}`, { replace: true });
  }, [stage, state.callId, navigate]);

  useEffect(() => {
    document.title = stage === 'live' ? '● On a call · Debrief' : 'Call · Debrief';
  }, [stage]);

  if (region && !region.live && (stage === 'idle' || error?.code === 'REGION_RESTRICTED')) return <Navigate to="/recorded-call" replace />;

  if (stage === 'idle') {
    return (
      <div className="px-4 py-12 sm:py-20">
        <Primer onStart={() => void start()} disabled={phase !== 'ready' || !region} />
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
          <Link to="/" className="text-sm font-medium text-ink-2 underline underline-offset-4">
            Back to home
          </Link>
        </div>
      </div>
    );
  }

  const latest = metrics[metrics.length - 1];
  const med = median(metrics.map((m) => m.totalMs));
  const connecting = stage === 'mic' || stage === 'connecting';

  return (
    <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[1fr_380px] lg:py-10">
      <section aria-label="Call" className="card flex min-h-[420px] flex-col p-4 sm:p-6">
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
          {state.promptVersion !== null && <span className="chip">Agent v{state.promptVersion}</span>}
          <span className="chip tabular font-mono" title="Server-measured: end of your speech → first audio of the reply">
            <Gauge size={12} aria-hidden="true" />
            {latest ? `last reply ${formatMs(latest.totalMs)}` : 'reply latency —'}
            {med !== null && metrics.length > 1 ? ` · median ${formatMs(med)}` : ''}
          </span>
          <span className="ml-auto">{stage === 'live' && <Countdown since={state.liveSince} max={state.maxCallSeconds} />}</span>
        </div>

        <div className="flex flex-1 items-center justify-center py-8">
          <Orb state={connecting ? 'connecting' : state.agentState} levels={levels} muted={state.muted} />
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
        {error && !error.fatal && (
          <div className="mb-4">
            <ErrorPanel code={error.code} detail={error.detail} compact />
          </div>
        )}
        {error?.fatal && stage !== 'error' && (
          <div className="mb-4">
            <ErrorPanel code={error.code} detail={error.detail} compact />
          </div>
        )}

        <div className="flex items-center justify-center gap-3">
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
          <button type="button" className="btn btn-danger h-12 px-6" onClick={hangup} disabled={stage === 'ending'}>
            <PhoneOff size={18} aria-hidden="true" /> {stage === 'ending' ? 'Ending…' : 'End call'}
          </button>
        </div>
      </section>

      <div className="flex min-h-0 flex-col gap-4">
        <CueCard initial={params.get('s')} />
        <section aria-label="Live transcript" className="card flex max-h-[60vh] min-h-[220px] flex-col p-4 lg:max-h-none lg:flex-1">
          <h2 className="eyebrow mb-3">Transcript</h2>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {state.turns.length === 0 && !state.partial && !state.streaming ? (
              <p className="text-sm text-ink-3">{connecting ? 'Connecting the call…' : 'Sarah will greet you in a moment.'}</p>
            ) : (
              <Transcript turns={state.turns} partial={state.partial} streaming={state.streaming} live />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
