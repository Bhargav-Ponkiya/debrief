import { useEffect, useRef } from 'react';
import type { AgentState } from '@debrief/shared';
import { createOrb, type OrbLook } from './orbShader';

const LABEL: Record<AgentState, string> = {
  connecting: 'Connecting…',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking',
};

interface Props {
  state: AgentState;
  /** Loudness of both sides right now, 0 to 1. Read on every frame. */
  levels: () => { mic: number; agent: number };
  muted: boolean;
  /** The caller has just cut in. */
  interrupted?: boolean;
  label?: string;
  /** `compact` is smaller on phones, where the words need the room; `bar` is a small one beside its label there. */
  size?: 'full' | 'compact' | 'bar';
  /** No announcements, for playback where they would talk over the audio. */
  quiet?: boolean;
}

/** The call, as one shape: it moves with the measured loudness of whoever is talking, and changes with what the agent is doing. */
export function Orb({ state, levels, muted, interrupted = false, label, size = 'full', quiet = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ state, muted, interrupted, levels });
  useEffect(() => {
    now.current = { state, muted, interrupted, levels };
  });

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    // Without WebGL, CSS shows a plain sphere instead.
    const toPlain = () => box.current?.setAttribute('data-plain', '');
    const orb = createOrb(el);
    if (!orb) return toPlain();
    const lost = (e: Event) => {
      e.preventDefault();
      toPlain();
    };
    el.addEventListener('webglcontextlost', lost);
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    const look: OrbLook = { level: 0, speak: 0, think: 0, cut: 0 };
    let scale = Math.min(2, window.devicePixelRatio || 1);
    let raf = 0;
    let last = performance.now();
    let phase = 2;
    let slow = 0;
    let drawn = '';

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      const { state: s, muted: m, interrupted: cut, levels: read } = now.current;
      const dark = document.documentElement.dataset.theme === 'dark';
      const target = { speak: s === 'speaking' && !cut ? 1 : 0, think: s === 'thinking' || s === 'connecting' ? 1 : 0, cut: cut ? 1 : 0 };

      // Reduced motion: one still picture per state, no pulsing.
      if (still.matches) {
        const key = `${s}${cut}${dark}${el.clientWidth}`;
        if (key === drawn) return;
        drawn = key;
        orb.resize(scale);
        orb.draw({ level: 0, ...target }, 2, dark);
        return;
      }

      const { mic, agent } = read();
      const loud = Math.min(1, s === 'speaking' ? agent : s === 'listening' && !m ? mic : 0);
      look.level += (loud - look.level) * (1 - Math.exp(-dt * (loud > look.level ? 28 : 9)));
      const ease = 1 - Math.exp(-dt * 7);
      look.speak += (target.speak - look.speak) * ease;
      look.think += (target.think - look.think) * ease;
      look.cut += (target.cut - look.cut) * (1 - Math.exp(-dt * (target.cut ? 24 : 5)));
      phase += dt * (0.5 + look.think * 1.1 + look.speak * 0.6 + look.level * 1.6);
      box.current?.style.setProperty('--level', look.level.toFixed(3));

      // A device that can't keep up gets a coarser picture, so the audio never has to compete with it.
      slow = dt > 0.028 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 30 && scale > 0.5) {
        scale = Math.max(0.5, scale * 0.6);
        slow = 0;
      }
      orb.resize(scale);
      orb.draw(look, phase, dark);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('webglcontextlost', lost);
      orb.dispose();
    };
  }, []);

  const text = label ?? (interrupted ? 'You cut in' : muted && state === 'listening' ? 'You’re muted' : LABEL[state]);
  return (
    <div className={`flex items-center ${size === 'bar' ? 'gap-3.5 lg:flex-col lg:gap-4' : 'flex-col gap-4'}`}>
      <div
        ref={box}
        className={`orb shrink-0 ${size === 'bar' ? 'h-14 w-14 lg:h-52 lg:w-52' : size === 'compact' ? 'h-24 w-24 sm:h-52 sm:w-52' : 'h-40 w-40 sm:h-52 sm:w-52'}`}
        data-state={interrupted ? 'interrupted' : state}
        data-testid="orb"
        aria-hidden="true"
      >
        <div className="orb-plain" />
        <canvas ref={canvas} className="orb-canvas" />
      </div>
      <p className="text-sm font-medium text-ink-2" aria-live={quiet ? 'off' : 'polite'}>
        {text}
      </p>
    </div>
  );
}
