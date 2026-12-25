import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { IMPROVE_LIMITS, type TestDto } from '@debrief/shared';
import { DeleteButton } from '../workspace/DeleteButton';

interface Props {
  tests: TestDto[];
  hasDocuments: boolean;
  canDraft: boolean;
  onDraft: () => Promise<unknown>;
  onApprove: (testIds: string[]) => Promise<unknown>;
  onDelete: (testId: string) => Promise<void>;
}

function Item({ test: t, action, onDelete }: { test: TestDto; action?: React.ReactNode; onDelete: Props['onDelete'] }) {
  return (
    <li className="py-3.5 sm:flex sm:items-start sm:gap-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{t.question}</p>
        <p className="mt-0.5 text-sm break-words text-ink-2">{t.kind === 'answer' ? t.expected : 'Your documents don’t say, so the agent should say it doesn’t know.'}</p>
        {t.source && <p className="mt-0.5 text-sm break-words text-ink-3">{t.source}</p>}
      </div>
      <div className="mt-2 flex items-center gap-2 sm:mt-0">
        {action}
        <DeleteButton what={`the test “${t.question}”`} onDelete={() => onDelete(t.testId)} />
      </div>
    </li>
  );
}

export function Tests({ tests, hasDocuments, canDraft, onDraft, onApprove, onDelete }: Props) {
  const [busy, setBusy] = useState<'draft' | 'approve' | null>(null);
  const run = (what: 'draft' | 'approve', work: () => Promise<unknown>) => {
    setBusy(what);
    void work().finally(() => setBusy(null));
  };
  const open = tests.filter((t) => !t.approved);
  const approved = tests.filter((t) => t.approved);
  return (
    <section aria-labelledby="tests" className="card p-5 sm:p-6">
      <h2 id="tests" className="text-lg font-semibold">
        Test questions
      </h2>
      <p className="mt-1 text-sm text-ink-2">
        Every change to the agent is checked against these first. They are drafted from your documents, and only count once you approve them. You need at least{' '}
        {IMPROVE_LIMITS.minTests}.
      </p>

      {open.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {open.map((t) => (
            <Item
              key={t.testId}
              test={t}
              onDelete={onDelete}
              action={
                <button
                  type="button"
                  className="btn btn-ghost min-h-10 px-3.5 text-sm"
                  aria-label={`Approve “${t.question}”`}
                  disabled={busy !== null}
                  onClick={() => run('approve', () => onApprove([t.testId]))}
                >
                  Approve
                </button>
              }
            />
          ))}
        </ul>
      )}
      {approved.length > 0 && (
        <details className="mt-3">
          <summary className="min-h-6 cursor-pointer font-medium">{approved.length} approved</summary>
          <ul className="divide-y divide-line">
            {approved.map((t) => (
              <Item key={t.testId} test={t} onDelete={onDelete} />
            ))}
          </ul>
        </details>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {open.length > 1 && (
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => run('approve', () => onApprove(open.map((t) => t.testId)))}>
            {busy === 'approve' && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            Approve all {open.length}
          </button>
        )}
        {canDraft && tests.length < IMPROVE_LIMITS.maxTests && (
          <button type="button" className={`btn ${tests.length ? 'btn-ghost' : 'btn-primary'}`} disabled={busy !== null || !hasDocuments} onClick={() => run('draft', onDraft)}>
            {busy === 'draft' && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            {busy === 'draft' ? 'Reading your documents…' : tests.length ? 'Draft more' : 'Draft test questions'}
          </button>
        )}
        {!hasDocuments && <p className="text-sm text-ink-3">Add a document first.</p>}
      </div>
    </section>
  );
}
