import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link, useParams } from 'react-router';
import type { ImproveDto } from '@debrief/shared';
import { ErrorPanel } from '../components/ErrorPanel';
import { Changes } from '../improve/Changes';
import { Gaps } from '../improve/Gaps';
import { Tests } from '../improve/Tests';
import { ApiError, api } from '../lib/api';
import { useServer } from '../lib/useServer';
import { useWorkspace } from '../lib/workspace';
import { RegionStop } from '../workspace/RegionStop';

const POLL_MS = 1500;
const asApiError = (err: unknown) => (err instanceof ApiError ? err : new ApiError('INTERNAL', 0));

type Part = 'gaps' | 'tests' | 'changes';

function Improve({ id }: { id: string }) {
  const { phase, region } = useServer();
  const online = phase === 'ready' || phase === 'paused';
  const { workspace: ws, error, credential, refresh } = useWorkspace(id, online);
  const [data, setData] = useState<ImproveDto | null>(null);
  const [failure, setFailure] = useState<{ part: Part | null; error: ApiError } | null>(null);

  useEffect(() => {
    document.title = `Improve ${ws?.name ?? 'your agent'} · Debrief`;
  }, [ws?.name]);

  const load = useCallback(async () => {
    if (!credential) return;
    try {
      setData(await api.improve(credential));
      setFailure((f) => (f?.part === null ? null : f));
    } catch (err) {
      setFailure({ part: null, error: asApiError(err) });
    }
  }, [credential]);

  useEffect(() => {
    if (!online) return;
    const t = setTimeout(() => void load());
    return () => clearTimeout(t);
  }, [online, load]);

  const running = data?.trials.some((t) => t.status === 'running') ?? false;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  /** Does one thing, shows what went wrong next to it, and reloads. Resolves to whether it worked. */
  const act = async (part: Part, work: () => Promise<unknown>): Promise<boolean> => {
    setFailure(null);
    let ok = true;
    try {
      await work();
    } catch (err) {
      ok = false;
      setFailure({ part, error: asApiError(err) });
    }
    await Promise.all([load(), refresh()]);
    return ok;
  };

  const broken = error ?? (failure?.part === null ? failure.error : null);
  if (broken && (!ws || !data)) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <ErrorPanel code={broken.code} detail={broken.detail} onRetry={() => void Promise.all([refresh(), load()])} />
      </div>
    );
  }
  if (!ws || !data || !credential) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-10 sm:px-6" aria-busy="true" aria-label="Loading">
        <div className="skeleton h-10 w-64" />
        <div className="skeleton h-40 w-full" />
        <div className="skeleton h-40 w-full" />
      </div>
    );
  }

  const live = region?.live !== false;
  const at = (part: Part) => {
    if (failure?.part !== part) return null;
    const { code, detail } = failure.error;
    return code === 'CHANGE_REFUSED' ? <ErrorPanel code={code} reason={detail} compact /> : <ErrorPanel code={code} detail={detail} compact />;
  };
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <Link to={`/w/${id}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-2 hover:text-ink">
        <ArrowLeft size={15} aria-hidden="true" /> {ws.name}
      </Link>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Improve your agent</h1>
      <p className="mt-3 text-ink-2">Missing facts come from you. Changes to how it speaks have to prove themselves before callers hear them.</p>

      <div className="mt-8 space-y-6">
        {!live && region && <RegionStop region={region} />}
        <Gaps
          gaps={data.gaps}
          canAnswer={live}
          onAnswer={(gapId, answer) => act('gaps', () => api.answerGap(credential, gapId, answer))}
          onDelete={async (gapId) => void (await act('gaps', () => api.deleteGap(credential, gapId)))}
        />
        {at('gaps')}
        <Tests
          tests={data.tests}
          hasDocuments={ws.documents.some((d) => d.status === 'ready')}
          canDraft={live}
          onDraft={() => act('tests', () => api.draftTests(credential))}
          onApprove={(ids) => act('tests', () => api.approveTests(credential, ids))}
          onDelete={async (testId) => void (await act('tests', () => api.deleteTest(credential, testId)))}
        />
        {at('tests')}
        <Changes
          data={data}
          canTest={live}
          onTry={(text) => act('changes', () => api.tryChange(credential, text))}
          onRun={(trialId) => act('changes', () => api.runTrial(credential, trialId))}
          onDiscard={(trialId) => act('changes', () => api.discardTrial(credential, trialId))}
          onUndo={() => act('changes', () => api.undoChange(credential))}
        />
        {at('changes')}
      </div>
    </div>
  );
}

export function ImprovePage() {
  const { workspaceId = '' } = useParams();
  return <Improve key={workspaceId} id={workspaceId} />;
}
