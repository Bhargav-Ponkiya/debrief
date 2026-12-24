import { Loader2, Phone, Play } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useServer } from '../lib/useServer';

/** Enabled only when the backend is awake and the demo is on. Where live calls aren't allowed, it leads to the recorded one. */
export function StartButton({ scenario, label = 'Start a call', variant = 'primary' }: { scenario?: string; label?: string; variant?: 'primary' | 'ghost' }) {
  const { phase, region } = useServer();
  const navigate = useNavigate();
  if (region && !region.live)
    return (
      <Link to="/recorded-call" className={`btn ${variant === 'primary' ? 'btn-primary' : 'btn-ghost'}`}>
        <Play size={16} aria-hidden="true" /> Play a recorded call
      </Link>
    );
  const ready = phase === 'ready' && region !== null;
  const text =
    phase === 'waking' || phase === 'checking' || (phase === 'ready' && !region)
      ? 'Waking server…'
      : phase === 'paused'
        ? 'Demo paused'
        : phase === 'down'
          ? 'Server unavailable'
          : label;
  return (
    <button
      type="button"
      className={`btn ${variant === 'primary' ? 'btn-primary' : 'btn-ghost'}`}
      disabled={!ready}
      aria-disabled={!ready}
      onClick={() => navigate(scenario ? `/call?s=${scenario}` : '/call')}
    >
      {ready ? <Phone size={16} aria-hidden="true" /> : phase === 'waking' || phase === 'checking' ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : null}
      {text}
    </button>
  );
}
