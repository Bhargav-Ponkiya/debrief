import { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';

/** Deleting can't be undone, so it takes a second press within a few seconds. */
export function DeleteButton({ what, onDelete }: { what: string; onDelete: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'sure' | 'busy'>('idle');
  useEffect(() => {
    if (state !== 'sure') return;
    const t = setTimeout(() => setState('idle'), 5000);
    return () => clearTimeout(t);
  }, [state]);
  if (state === 'sure')
    return (
      <button
        type="button"
        className="btn btn-danger fade-in min-h-10 px-3.5 text-sm"
        aria-label={`Really delete ${what}`}
        autoFocus
        onBlur={() => setState((s) => (s === 'sure' ? 'idle' : s))}
        onClick={() => {
          setState('busy');
          void onDelete().finally(() => setState('idle'));
        }}
      >
        Delete?
      </button>
    );
  return (
    <button type="button" className="icon-btn" aria-label={`Delete ${what}`} disabled={state === 'busy'} onClick={() => setState('sure')}>
      {state === 'busy' ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
    </button>
  );
}
