import { AlertTriangle, Info } from 'lucide-react';
import { ERROR_INFO, type ErrorCode } from '@debrief/shared';

interface Props {
  code: ErrorCode;
  detail?: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
  /** What exactly was wrong, when the server can say it in plain words. */
  reason?: string;
}

/** Every failure gets a title, a plain explanation and a next step. */
export function ErrorPanel({ code, detail, onRetry, retryLabel = 'Try again', compact, reason }: Props) {
  const info = ERROR_INFO[code];
  return (
    <div role="alert" className={`card border-fail/30 ${compact ? 'p-4' : 'p-5 sm:p-6'}`}>
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 shrink-0 text-fail" size={20} aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="font-semibold text-ink">{info.title}</h2>
          {reason && <p className="text-sm">{reason}</p>}
          <p className="text-sm text-ink-2">{info.body}</p>
          <p className="text-sm font-medium text-ink">{info.next}</p>
          {info.freeTier && (
            <p className="flex items-start gap-1.5 text-xs text-ink-3">
              <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
              Free-tier demo: limits on the AI and voice services occasionally interrupt it. Nothing is wrong with your device.
            </p>
          )}
          {(onRetry && info.retryable) || detail ? (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {onRetry && info.retryable && (
                <button type="button" className="btn btn-primary min-h-9 px-4 text-sm" onClick={onRetry}>
                  {retryLabel}
                </button>
              )}
              {detail && (
                <details className="text-xs text-ink-3">
                  <summary className="cursor-pointer select-none">Technical details</summary>
                  <code className="mt-1 block break-all font-mono">
                    {code}: {detail}
                  </code>
                </details>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
