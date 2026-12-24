import { REGION_NOTICE } from '@debrief/shared';
import { AlertTriangle, Globe, Loader2, PauseCircle } from 'lucide-react';
import { useServer } from '../lib/useServer';

/** Explains regions without live calls, cold starts and outages instead of leaving a dead button. */
export function ServerBanner() {
  const { phase, wakingFor, status, region, retry } = useServer();

  // The recorded call needs no server, so this visitor never has to wait for one.
  if (region && region.reason !== 'allowed') {
    return (
      <div role="status" className="border-b border-line bg-surface-2">
        <div className="mx-auto flex max-w-6xl items-start gap-3 px-4 py-2.5 text-sm sm:px-6">
          <Globe size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p className="flex-1">{REGION_NOTICE[region.reason]}</p>
          {region.reason === 'unknown' && (
            <button type="button" className="btn btn-ghost min-h-8 px-3 text-xs" onClick={retry}>
              Check again
            </button>
          )}
        </div>
      </div>
    );
  }
  if (phase === 'ready' || phase === 'checking') return null;

  if (phase === 'waking') {
    const pct = Math.min(95, Math.round((wakingFor / 60) * 100));
    return (
      <div role="status" className="border-b border-line bg-warn-bg text-ink">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 text-sm sm:px-6">
          <Loader2 size={16} className="shrink-0 animate-spin text-warn" aria-hidden="true" />
          <p className="flex-1">
            <strong className="font-semibold">Waking the server</strong>, which usually takes 30–60 seconds. The free host sleeps when nobody is calling.
          </p>
          <span className="tabular font-mono text-xs text-ink-2" aria-hidden="true">
            {wakingFor}s
          </span>
        </div>
        <div className="h-0.5 bg-warn/20" aria-hidden="true">
          <div className="h-full bg-warn transition-[width] duration-1000" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }

  if (phase === 'paused') {
    return (
      <div role="status" className="border-b border-line bg-surface-2">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 text-sm sm:px-6">
          <PauseCircle size={16} className="shrink-0" aria-hidden="true" />
          <p>
            <strong className="font-semibold">The live demo is paused</strong>
            {status?.pausedReason ? ` (${status.pausedReason})` : ''}. You can still explore how it works and past results.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div role="alert" className="border-b border-line bg-fail-bg">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 text-sm sm:px-6">
        <AlertTriangle size={16} className="shrink-0 text-fail" aria-hidden="true" />
        <p className="flex-1">
          <strong className="font-semibold">The server isn’t responding.</strong> The free host may be over its monthly hours or briefly down.
        </p>
        <button type="button" className="btn btn-ghost min-h-8 px-3 text-xs" onClick={retry}>
          Try again
        </button>
      </div>
    </div>
  );
}
