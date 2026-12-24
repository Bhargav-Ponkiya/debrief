import { useEffect, useRef } from 'react';
import type { AgentState } from '@debrief/shared';

const LABEL: Record<AgentState, string> = {
  connecting: 'Connecting…',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking',
};

/** Visual state of the call. Scales with the live audio level of whoever is talking. `compact` is for playback: smaller on phones, not announced over the audio. */
export function Orb({
  state,
  levels,
  muted,
  label,
  compact = false,
}: {
  state: AgentState;
  label?: string;
  compact?: boolean;
  levels: () => { mic: number; agent: number };
  muted: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let smooth = 0;
    const loop = () => {
      const { mic, agent } = levels();
      const target = state === 'speaking' ? agent : state === 'listening' && !muted ? mic : 0;
      smooth += (Math.min(1, target * 2.2) - smooth) * 0.35;
      ref.current?.style.setProperty('--level', smooth.toFixed(3));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [levels, state, muted]);

  const speaking = state === 'speaking';
  return (
    <div className="flex flex-col items-center gap-5">
      <div ref={ref} className={`orb sm:h-52 sm:w-52 ${compact ? 'h-24 w-24' : 'h-40 w-40'}`} data-state={state}>
        <div className="orb-ring" aria-hidden="true" />
        <div
          className="orb-core h-full w-full rounded-full transition-colors duration-300"
          style={{
            background: speaking
              ? 'radial-gradient(circle at 35% 30%, color-mix(in oklab, var(--accent) 70%, white), var(--accent) 55%, color-mix(in oklab, var(--accent) 60%, var(--ink)))'
              : state === 'listening'
                ? 'radial-gradient(circle at 35% 30%, var(--surface), var(--surface-2) 60%, var(--line-strong))'
                : 'radial-gradient(circle at 35% 30%, var(--surface-2), var(--line) 60%, var(--line-strong))',
            boxShadow: speaking ? '0 0 80px -10px var(--accent)' : 'inset 0 0 0 1px var(--line)',
          }}
          aria-hidden="true"
        />
      </div>
      <p className="text-sm font-medium text-ink-2" aria-live={compact ? 'off' : 'polite'}>
        {label ? label : muted && state === 'listening' ? 'You’re muted' : LABEL[state]}
      </p>
    </div>
  );
}
