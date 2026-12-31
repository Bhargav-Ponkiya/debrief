import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Pause, Play } from 'lucide-react';
import type { AgentState, CallDetailDto } from '@debrief/shared';
import { Orb } from '../call/Orb';
import { Transcript } from '../call/Transcript';
import recording from '../demo/recorded-call.json';
import audioUrl from '../demo/recorded-call.mp3';
import { StartButton } from '../components/StartButton';
import { formatClock } from '../lib/site';
import { useServer } from '../lib/useServer';
import { Review } from '../results/Review';

const { cues, stepMs, agent, caller } = recording;
const original = recording.call as CallDetailDto;
/** The API stamps caller turns when they end; here every turn shows the moment it starts, to match the player. */
const call: CallDetailDto = { ...original, turns: original.turns.map((t, i) => ({ ...t, atMs: cues[i] })) };
const TOTAL = recording.durationMs / 1000;
/** Loudness (0–100) above which someone is talking. */
const TALKING = 6;

/** When the speaker of each turn falls silent: their last sound before the next turn begins. */
const ends = call.turns.map((t, i) => {
  const track = t.speaker === 'agent' ? agent : caller;
  let k = Math.min(track.length, Math.floor((cues[i + 1] ?? recording.durationMs) / stepMs)) - 1;
  while (k * stepMs > cues[i] && track[k] < TALKING) k--;
  return k * stepMs;
});

/** What the agent is doing at a moment of the recording. */
function stateAt(ms: number): AgentState {
  const i = cues.filter((c) => c <= ms).length - 1;
  if (i < 0) return 'listening';
  const talking = ms <= ends[i];
  if (call.turns[i].speaker === 'agent') return talking ? 'speaking' : 'listening';
  return talking ? 'listening' : 'thinking';
}

export function RecordedCallPage() {
  const { region } = useServer();
  const audio = useRef<HTMLAudioElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    document.title = 'Recorded call · Debrief';
  }, []);

  // `timeupdate` fires only about four times a second; follow the clock more closely while playing.
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => audio.current && setTime(audio.current.currentTime), 100);
    return () => clearInterval(t);
  }, [playing]);

  const ms = time * 1000;
  const started = time > 0 || playing;
  const shown = started ? cues.filter((c) => c <= ms).length : 0;
  const turns = useMemo(() => call.turns.slice(0, shown), [shown]);

  // Scroll only the transcript box, never the page.
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [shown]);

  const levels = useCallback(() => {
    const el = audio.current;
    if (!el || el.paused) return { mic: 0, agent: 0 };
    const i = Math.floor((el.currentTime * 1000) / stepMs);
    return { mic: (caller[i] ?? 0) / 100, agent: (agent[i] ?? 0) / 100 };
  }, []);

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) return el.pause();
    setFailed(false);
    el.play().catch((err: unknown) => {
      if ((err as Error).name !== 'AbortError') setFailed(true);
    });
  };

  const seek = (to: number) => {
    if (audio.current) audio.current.currentTime = to;
    setTime(to);
  };

  const toReview = () => {
    heading.current?.focus({ preventScroll: true });
    review.current?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const date = new Date(call.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:py-12">
      <p className="eyebrow">Recorded call</p>
      <h1 className="mt-2 max-w-3xl text-2xl font-semibold tracking-tight text-balance sm:text-4xl">Hear it answer from a handbook, and admit what it doesn’t know</h1>
      <p className="mt-3 max-w-2xl text-ink-2">
        A real, uncut call to the live site from {date}. The bike shop is made up and the caller is a synthetic voice reading a script; the agent’s words and the review are exactly
        what happened.
      </p>

      <div className="mt-5 grid gap-4 sm:mt-8 sm:gap-6 lg:grid-cols-[1fr_380px]">
        <section ref={player} aria-label="Call player" className="card flex flex-col p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip text-ink">Recording</span>
            <span className="chip">Knows one document: the sample handbook</span>
          </div>
          <div className="flex flex-1 items-center justify-center py-4 sm:py-8">
            <Orb
              size="compact"
              quiet
              state={started ? stateAt(ms) : 'listening'}
              label={!started ? 'Press play, with sound on' : playing ? undefined : 'Paused'}
              levels={levels}
              muted={false}
            />
          </div>
          <audio
            ref={audio}
            src={audioUrl}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setFailed(true)}
            onEnded={() => {
              setTime(TOTAL);
              // Move on to the review, unless the visitor has already scrolled away from the player.
              const box = player.current?.getBoundingClientRect();
              if (box && box.bottom > 0 && box.top < window.innerHeight) toReview();
            }}
          />
          {failed && (
            <p role="alert" className="mb-4 rounded-xl bg-fail-bg px-3 py-2 text-sm text-ink">
              The recording couldn’t play. Check your connection and press play again. The transcript and review below still work.
            </p>
          )}
          <div className="flex items-center gap-3">
            <button type="button" className="btn btn-primary h-12 w-12 shrink-0 rounded-full p-0" onClick={toggle} aria-label={playing ? 'Pause' : 'Play the call'}>
              {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} className="translate-x-px" aria-hidden="true" />}
            </button>
            <input
              type="range"
              className="seek min-w-0 flex-1"
              min={0}
              max={TOTAL}
              step={0.1}
              value={Math.min(time, TOTAL)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Position in the call"
              aria-valuetext={`${formatClock(time)} of ${formatClock(TOTAL)}`}
              style={{ '--pos': `${(time / TOTAL) * 100}%` } as React.CSSProperties}
            />
            <span className="tabular shrink-0 font-mono text-xs text-ink-2">
              {formatClock(time)} / {formatClock(TOTAL)}
            </span>
          </div>
        </section>

        <section aria-label="Transcript so far" className="card flex h-80 flex-col p-4 lg:h-[440px]">
          <h2 className="eyebrow mb-3">Transcript</h2>
          <div ref={log} className="min-h-0 flex-1 overflow-y-auto pr-1" tabIndex={0} role="group" aria-label="Transcript, scrollable">
            {turns.length ? <Transcript turns={turns} customer="Caller" quiet /> : <p className="text-sm text-ink-3">The words appear here as they are spoken.</p>}
          </div>
        </section>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-ghost" onClick={toReview}>
          <ArrowDown size={16} aria-hidden="true" /> Go to the review
        </button>
        {region?.live && <StartButton label="Call it yourself" />}
      </div>

      <div ref={review} id="review" className="mt-12 scroll-mt-16 border-t border-line pt-10">
        <p className="eyebrow">Call review</p>
        <h2 ref={heading} tabIndex={-1} className="mt-2 max-w-3xl text-2xl font-semibold tracking-tight outline-none">
          Right after the call, a second model graded it
        </h2>
        <Review call={call} recorded />
      </div>
    </div>
  );
}
