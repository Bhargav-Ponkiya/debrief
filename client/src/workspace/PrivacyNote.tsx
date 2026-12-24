import { ShieldAlert } from 'lucide-react';
import { WORKSPACE_LIMITS } from '@debrief/shared';

/** Shown wherever something can be uploaded, before it is. */
export function PrivacyNote() {
  return (
    <div className="flex gap-3 rounded-xl bg-warn-bg p-3.5 text-sm text-ink">
      <ShieldAlert size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
      <p>
        <strong className="font-semibold">Don’t upload anything confidential or personal.</strong> Your text goes to Google Gemini’s free plan. Google may use it to improve its
        products, and people may read it. The workspace is deleted after {WORKSPACE_LIMITS.expiryDays} days without use, or whenever you delete it.
      </p>
    </div>
  );
}
