import { Loader2, Phone } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useServer } from '../lib/useServer';

/** Enabled only when the backend is awake and the demo is on. */
export function StartButton({ scenario, label = 'Start a call', variant = 'primary' }: { scenario?: string; label?: string; variant?: 'primary' | 'ghost' }) {
  const { phase } = useServer();
  const navigate = useNavigate();
  const ready = phase === 'ready';
  const text = phase === 'waking' || phase === 'checking' ? 'Waking server…' : phase === 'paused' ? 'Demo paused' : phase === 'down' ? 'Server unavailable' : label;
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
