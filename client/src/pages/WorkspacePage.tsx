import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight, Copy, FileText, Globe, Loader2, Phone } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ERROR_INFO, WORKSPACE_LIMITS, type CallSummaryDto, type DocumentDto, type MessageDto, type WorkspaceDto } from '@debrief/shared';
import { ErrorPanel } from '../components/ErrorPanel';
import { ApiError, api } from '../lib/api';
import { KIND_LABEL, SAMPLE, SAMPLE_QUESTIONS, fileProblem, formatLength } from '../lib/documents';
import { formatClock, timeAgo } from '../lib/site';
import { useServer } from '../lib/useServer';
import { forgetWorkspace, privateLink, useWorkspace } from '../lib/workspace';
import { DeleteButton } from '../workspace/DeleteButton';
import { DropZone } from '../workspace/DropZone';
import { useLinkField } from '../workspace/useLinkField';
import { PrivacyNote } from '../workspace/PrivacyNote';
import { RegionStop } from '../workspace/RegionStop';
import type { SetupProblem } from './SetupPage';

const READING: Record<WorkspaceDto['reading'], string> = {
  empty: '',
  whole: 'The agent keeps all of it in mind during a call.',
  search: 'For each question, the agent looks up the passages that fit.',
  keyword: 'For each question, the agent looks up passages by keyword. Search by meaning is out of free quota for now.',
};

function DocumentRow({ doc, onDelete }: { doc: DocumentDto; onDelete: () => Promise<void> }) {
  const Icon = doc.kind === 'web' ? Globe : FileText;
  const failed = doc.status === 'failed';
  const info = failed ? ERROR_INFO[doc.error?.code ?? 'INTERNAL'] : null;
  return (
    <li className="fade-in py-3.5" data-status={doc.status}>
      <div className="flex items-center gap-3">
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${failed ? 'bg-fail-bg text-fail' : 'bg-surface-2 text-ink-2'}`} aria-hidden="true">
          <Icon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={doc.name}>
            {doc.name}
          </p>
          <p className="text-sm text-ink-3">
            {doc.status === 'processing' ? (
              doc.stage === 'indexing' ? (
                'Making it searchable…'
              ) : (
                'Reading…'
              )
            ) : failed ? (
              info!.title
            ) : (
              <>
                <span className="font-medium text-pass sm:hidden">Ready. </span>
                {KIND_LABEL[doc.kind]}, {formatLength(doc.chars)}
              </>
            )}
          </p>
        </div>
        {doc.status === 'processing' ? (
          <span className="chip shrink-0">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" /> Working
          </span>
        ) : doc.status === 'ready' ? (
          <span className="chip hidden shrink-0 border-transparent bg-pass-bg text-pass sm:inline-flex">
            <Check size={12} aria-hidden="true" /> Ready
          </span>
        ) : (
          <span className="chip hidden shrink-0 border-transparent bg-fail-bg text-fail sm:inline-flex">Not added</span>
        )}
        <DeleteButton what={doc.name} onDelete={onDelete} />
      </div>
      {info && (
        <p role="alert" className="mt-2 pl-[3.25rem] text-sm text-ink-2">
          {info.body} <span className="font-medium text-ink">{info.next}</span>
        </p>
      )}
      {doc.status === 'processing' && (
        <div className="progress mt-3" aria-hidden="true">
          <span data-stage={doc.stage ?? 'reading'} />
        </div>
      )}
    </li>
  );
}

function CopyLink({ id }: { id: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const link = privateLink(id);
  if (!link) return null;
  return (
    <section aria-labelledby="private-link" className="card p-5">
      <h2 id="private-link" className="font-semibold">
        Your private link
      </h2>
      <p className="mt-1 text-sm text-ink-2">It’s the only way back in from another device. Don’t send it to customers: anyone who has it can change or delete this workspace.</p>
      <button
        type="button"
        className="btn btn-ghost mt-3.5 w-full"
        onClick={() =>
          void navigator.clipboard.writeText(link).then(
            () => {
              setState('copied');
              setTimeout(() => setState('idle'), 2500);
            },
            () => setState('manual'),
          )
        }
      >
        {state === 'copied' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        <span aria-live="polite">{state === 'copied' ? 'Copied' : 'Copy private link'}</span>
      </button>
      {state === 'manual' && <input className="field mt-2 text-xs" readOnly value={link} aria-label="Private link" onFocus={(e) => e.target.select()} autoFocus />}
    </section>
  );
}

function Messages({ messages, onDelete }: { messages: MessageDto[]; onDelete: (id: string) => Promise<void> }) {
  return (
    <section aria-labelledby="messages" className="card p-5 sm:p-6">
      <h2 id="messages" className="text-lg font-semibold">
        Messages from callers
      </h2>
      {messages.length === 0 ? (
        <p className="mt-1 text-sm text-ink-2">When the documents don’t have an answer, the caller can leave a message here. Nothing yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {messages.map((m) => (
            <li key={m.messageId} className="flex items-start gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="break-words">{m.question}</p>
                <p className="mt-0.5 break-words text-sm text-ink-3">
                  {m.contact ? `${m.contact}, ` : ''}
                  {timeAgo(m.createdAt)}
                </p>
              </div>
              <DeleteButton what={`the question “${m.question}”`} onDelete={() => onDelete(m.messageId)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Workspace({ id }: { id: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { phase, region } = useServer();
  const online = phase === 'ready' || phase === 'paused';
  const { workspace: ws, error, credential, refresh } = useWorkspace(id, online);
  const [calls, setCalls] = useState<CallSummaryDto[]>([]);
  const [problems, setProblems] = useState<SetupProblem[]>(() => (location.state as { problems?: SetupProblem[] } | null)?.problems ?? []);
  const link = useLinkField();
  const [sending, setSending] = useState(0);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    document.title = `${ws?.name ?? 'Workspace'} · Debrief`;
  }, [ws?.name]);
  useEffect(() => {
    if (online && credential) api.myCalls(credential).then(setCalls, () => undefined);
  }, [online, credential]);

  const act = useCallback(
    async (work: () => Promise<unknown>) => {
      setFailure(null);
      try {
        await work();
      } catch (err) {
        setFailure(err instanceof ApiError ? err : new ApiError('INTERNAL', 0));
      }
      await refresh();
    },
    [refresh],
  );

  if (error && !ws) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <ErrorPanel code={error.code} detail={error.detail} onRetry={() => void refresh()} />
        <Link to="/setup" className="btn btn-ghost mt-4">
          Create a workspace
        </Link>
      </div>
    );
  }
  if (!ws || !credential) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-10 sm:px-6" aria-busy="true" aria-label="Loading the workspace">
        <div className="skeleton h-10 w-64" />
        <div className="skeleton h-48 w-full" />
      </div>
    );
  }

  const add = async (items: Array<{ name: string; send: () => Promise<unknown>; problem?: SetupProblem['code'] | null }>) => {
    setProblems([]);
    setSending(items.length);
    const failed: SetupProblem[] = [];
    for (const item of items) {
      try {
        if (item.problem) failed.push({ name: item.name, code: item.problem });
        else await item.send();
      } catch (err) {
        failed.push({ name: item.name, code: err instanceof ApiError ? err.code : 'INTERNAL' });
      }
      setSending((n) => n - 1);
      await refresh();
    }
    setProblems(failed);
  };

  const ready = ws.documents.filter((d) => d.status === 'ready');
  const working = ws.documents.some((d) => d.status === 'processing') || sending > 0;
  // The owner's own answers are kept as a document, but don't use up one of the ten places.
  const added = ws.documents.filter((d) => d.kind !== 'answers').length;
  const full = added >= WORKSPACE_LIMITS.maxDocuments;
  const live = region?.live !== false;
  const isSample = ready.some((d) => d.name === SAMPLE.file);
  const canCall = phase === 'ready' && ready.length > 0 && live;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl">{ws.name}</h1>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.6fr_1fr] lg:items-start [&>*]:min-w-0">
        <div className="space-y-6">
          {live ? (
            <section aria-labelledby="call" className="call-panel" data-ready={canCall}>
              <div className="min-w-0 flex-1">
                <h2 id="call" className="text-xl font-semibold tracking-tight sm:text-2xl" aria-live="polite">
                  {ready.length ? 'Your agent is ready to answer' : working ? 'Your agent is reading' : 'Add a document to begin'}
                </h2>
                <p className="mt-1.5 text-sm opacity-80">
                  {ready.length
                    ? READING[ws.reading]
                    : working
                      ? 'This usually takes a few seconds. Long documents take longer.'
                      : 'The agent only answers from what you add below.'}
                </p>
                {isSample && (
                  <div className="mt-4 text-sm">
                    <p className="opacity-80">Try asking:</p>
                    <ul className="mt-1.5 space-y-1.5">
                      {SAMPLE_QUESTIONS.map((q) => (
                        <li key={q.ask}>“{q.ask}”</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              <button type="button" className="btn btn-accent h-12 shrink-0 px-6" disabled={!canCall} onClick={() => navigate(`/w/${id}/call`)}>
                {working && !ready.length ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Phone size={18} aria-hidden="true" />}
                Call your agent
              </button>
            </section>
          ) : (
            region && <RegionStop region={region} />
          )}

          {failure && <ErrorPanel code={failure.code} detail={failure.detail} compact />}

          <section aria-labelledby="documents" className="card p-5 sm:p-6">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="documents" className="text-lg font-semibold">
                Documents
              </h2>
              <span className="text-sm text-ink-3">
                {added} of {WORKSPACE_LIMITS.maxDocuments}
              </span>
            </div>
            {ws.documents.length > 0 && (
              <ul className="mt-1 divide-y divide-line">
                {ws.documents.map((d) => (
                  <DocumentRow key={d.documentId} doc={d} onDelete={() => act(() => api.deleteDocument(credential, d.documentId))} />
                ))}
              </ul>
            )}
            {problems.map((p) => (
              <p key={p.name} role="alert" className="mt-3 rounded-xl bg-fail-bg px-3.5 py-2.5 text-sm text-ink">
                <strong className="font-semibold break-all">{p.name}</strong> wasn’t added. {ERROR_INFO[p.code].body} {ERROR_INFO[p.code].next}
              </p>
            ))}
            {live && !full && (
              <div className="mt-4 space-y-3">
                <DropZone
                  compact
                  link={link}
                  disabled={sending > 0 || phase !== 'ready'}
                  onFiles={(files) => void add(files.map((f) => ({ name: f.name, problem: fileProblem(f), send: () => api.addFile(credential, f) })))}
                  onLink={(url) => void add([{ name: url, send: () => api.addLink(credential, url) }])}
                />
                <PrivacyNote />
              </div>
            )}
          </section>

          <Messages messages={ws.messages} onDelete={(m) => act(() => api.deleteMessage(credential, m))} />
        </div>

        <div className="space-y-6">
          <section aria-labelledby="improve" className="card p-5">
            <h2 id="improve" className="font-semibold">
              Improve your agent
            </h2>
            <p className="mt-1 text-sm text-ink-2">
              {ws.openGaps > 0
                ? `Callers asked ${ws.openGaps === 1 ? 'a question' : `${ws.openGaps} questions`} your documents don’t answer. Only you can.`
                : 'Set test questions, and try changes to how it speaks before callers hear them.'}
            </p>
            <Link to={`/w/${id}/improve`} className={`btn mt-3.5 w-full ${ws.openGaps > 0 ? 'btn-primary' : 'btn-ghost'}`}>
              {ws.openGaps > 0 ? `Answer ${ws.openGaps === 1 ? 'it' : 'them'}` : 'Open'} <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </section>
          <CopyLink id={id} />
          <section aria-labelledby="calls" className="card p-5">
            <h2 id="calls" className="font-semibold">
              Calls from this browser
            </h2>
            {calls.length === 0 ? (
              <p className="mt-1 text-sm text-ink-2">Each call gets a review with the source of every answer. It will show up here.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {calls.slice(0, 8).map((c) => (
                  <li key={c.callId}>
                    <Link to={`/w/${id}/calls/${c.callId}`} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-surface-2">
                      <span className="tabular w-9 shrink-0 text-center font-semibold" aria-label={c.score === null ? 'not scored' : `score ${c.score}`}>
                        {c.score ?? '–'}
                      </span>
                      <span className="min-w-0 flex-1 text-sm">
                        {timeAgo(c.createdAt)}
                        <span className="text-ink-3">{c.durationSec !== null ? `, ${formatClock(c.durationSec)} long` : ''}</span>
                      </span>
                      <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="delete" className="px-1">
            <h2 id="delete" className="sr-only">
              Delete
            </h2>
            <p className="text-sm text-ink-3">
              Deleted automatically on {new Date(ws.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })} unless someone uses it before then.
            </p>
            <button type="button" className="mt-2 text-sm font-medium text-fail underline underline-offset-4" onClick={() => confirm.current?.showModal()}>
              Delete this workspace now
            </button>
          </section>
        </div>
      </div>

      <dialog ref={confirm} className="dialog" aria-labelledby="confirm-title">
        <h2 id="confirm-title" className="text-lg font-semibold">
          Delete {ws.name}?
        </h2>
        <p className="mt-2 text-sm text-ink-2">Its documents, questions and call reviews are removed for good. This can’t be undone.</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => confirm.current?.close()}>
            Keep it
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              confirm.current?.close();
              api.deleteWorkspace(credential).then(
                () => {
                  forgetWorkspace(id);
                  navigate('/setup', { replace: true });
                },
                (err: unknown) => setFailure(err instanceof ApiError ? err : new ApiError('INTERNAL', 0)),
              );
            }}
          >
            Delete workspace
          </button>
        </div>
      </dialog>
    </div>
  );
}

export function WorkspacePage() {
  const { workspaceId = '' } = useParams();
  return <Workspace key={workspaceId} id={workspaceId} />;
}
