import { Play } from 'lucide-react';
import { Link } from 'react-router';
import { REGION_NOTICE, type RegionVerdict } from '@debrief/shared';

/** Offered instead of uploads and calls where the free AI plan isn't allowed. */
export function RegionStop({ region }: { region: RegionVerdict }) {
  return (
    <div className="card p-5 sm:p-6">
      <h2 className="font-semibold">Uploads and live calls are off in your region</h2>
      {region.reason !== 'allowed' && <p className="mt-1 text-sm text-ink-2">{REGION_NOTICE[region.reason]}</p>}
      <Link to="/recorded-call" className="btn btn-primary mt-4">
        <Play size={16} aria-hidden="true" /> Play a recorded call
      </Link>
    </div>
  );
}
