import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, FileText, Globe, Loader2, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { ERROR_INFO, WORKSPACE_LIMITS, cleanWorkspaceName, type ErrorCode } from '@debrief/shared';
import { ErrorPanel } from '../components/ErrorPanel';
import { ApiError, api } from '../lib/api';
import { SAMPLE, SAMPLE_QUESTIONS, fileProblem, formatSize, sampleFile } from '../lib/documents';
import { useServer } from '../lib/useServer';
import { saveWorkspace, savedWorkspaces } from '../lib/workspace';
import { DropZone } from '../workspace/DropZone';
import { useLinkField } from '../workspace/useLinkField';
import { PrivacyNote } from '../workspace/PrivacyNote';
import { RegionStop } from '../workspace/RegionStop';

type Source = { id: number; file: File } | { id: number; url: string };

/** What went wrong with a document while the workspace itself was created. Shown on the workspace page. */
export interface SetupProblem {
  name: string;
  code: ErrorCode;
}

export function SetupPage() {
  const navigate = useNavigate();
  const { phase, region } = useServer();
  const [name, setName] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  const [refused, setRefused] = useState<SetupProblem[]>([]);
  const [missing, setMissing] = useState<'name' | 'sources' | null>(null);
  const [busy, setBusy] = useState<'own' | 'sample' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [mine] = useState(savedWorkspaces);
  const link = useLinkField();
  const nextId = useRef(0);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();

  useEffect(() => {
    document.title = 'Use your documents · Debrief';
  }, []);

  const add = (more: Array<{ file: File } | { url: string }>) => {
    setSources((s) => [...s, ...more.map((m) => ({ ...m, id: nextId.current++ }))].slice(0, WORKSPACE_LIMITS.maxDocuments));
    setMissing((m) => (m === 'sources' ? null : m));
    if (!name.trim()) nameRef.current?.focus();
  };
  const addFiles = (files: File[]) => {
    const bad = files.flatMap((f) => {
      const code = fileProblem(f);
      return code ? [{ name: f.name, code }] : [];
    });
    setRefused(bad);
    const good = files.filter((f) => !fileProblem(f));
    if (good.length) add(good.map((file) => ({ file })));
  };

  const create = async (kind: 'own' | 'sample', company: string, load: () => Promise<Array<{ file: File } | { url: string }>>) => {
    setBusy(kind);
    setError(null);
    try {
      const documents = await load();
      const { ownerKey, workspace } = await api.createWorkspace(company);
      saveWorkspace({ id: workspace.workspaceId, key: ownerKey, name: workspace.name });
      const credential = `${workspace.workspaceId}.${ownerKey}`;
      const problems: SetupProblem[] = [];
      for (const d of documents) {
        try {
          await ('file' in d ? api.addFile(credential, d.file) : api.addLink(credential, d.url));
        } catch (err) {
          problems.push({ name: 'file' in d ? d.file.name : d.url, code: err instanceof ApiError ? err.code : 'INTERNAL' });
        }
      }
      navigate(`/w/${workspace.workspaceId}`, { state: { problems } });
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('SERVER_UNREACHABLE', 0));
      setBusy(null);
    }
  };

  const submit = () => {
    if (cleanWorkspaceName(name).length < 2) {
      setMissing('name');
      nameRef.current?.focus();
      return;
    }
    const typed = link.take();
    if (typed === false) return;
    const all: Array<{ file: File } | { url: string }> = typed ? [...sources, { url: typed }] : sources;
    if (!all.length) return setMissing('sources');
    if (typed) add([{ url: typed }]);
    void create('own', name, () => Promise.resolve(all));
  };

  const trySample = () => void create('sample', SAMPLE.company, async () => [{ file: await sampleFile() }]);
  const awake = phase === 'ready' && region !== null;
  const wait = phase === 'paused' ? 'Demo paused' : phase === 'down' ? 'Server unavailable' : 'Waking server…';

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12 lg:py-16">
      <h1 className="max-w-2xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Give your support agent something to read</h1>
      <p className="mt-3 max-w-xl text-ink-2">Add a returns policy, an FAQ or a handbook. Then call the agent and ask. No account needed.</p>

      {mine.length > 0 && (
        <nav aria-label="Your workspaces" className="mt-6 flex flex-wrap gap-2">
          {mine.map((w) => (
            <Link key={w.id} to={`/w/${w.id}`} className="chip min-h-9 px-3.5 text-sm text-ink transition-colors hover:bg-surface-2">
              Open {w.name} <ChevronRight size={14} aria-hidden="true" />
            </Link>
          ))}
        </nav>
      )}

      {region && !region.live ? (
        <div className="mt-8 max-w-2xl">
          <RegionStop region={region} />
        </div>
      ) : (
        <>
          <button type="button" className="btn btn-ghost mt-6 w-full lg:hidden" disabled={!awake || busy !== null} onClick={trySample}>
            {busy === 'sample' ? 'Setting up…' : awake ? 'No file? Use a sample handbook' : wait}
          </button>
          <div className="mt-6 grid gap-6 lg:mt-8 lg:grid-cols-[1.4fr_1fr] lg:items-start [&>*]:min-w-0">
            <form
              className="card p-5 sm:p-7"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <label htmlFor={nameId} className="font-semibold">
                Company name
              </label>
              <p id={`${nameId}-hint`} className="mt-0.5 text-sm text-ink-3">
                The agent says it when it answers.
              </p>
              <input
                id={nameId}
                ref={nameRef}
                className="field mt-2.5"
                value={name}
                maxLength={WORKSPACE_LIMITS.maxNameChars}
                autoComplete="organization"
                aria-describedby={`${nameId}-hint`}
                aria-invalid={missing === 'name'}
                disabled={busy !== null}
                onChange={(e) => {
                  setName(e.target.value);
                  if (missing === 'name') setMissing(null);
                }}
              />
              {missing === 'name' && (
                <p role="alert" className="mt-1.5 text-sm text-fail">
                  Enter a name with at least two letters.
                </p>
              )}

              <h2 className="mb-2.5 mt-6 font-semibold">Documents</h2>
              <DropZone link={link} onFiles={addFiles} onLink={(url) => add([{ url }])} disabled={busy !== null || sources.length >= WORKSPACE_LIMITS.maxDocuments} />

              {refused.map((r) => (
                <p key={r.name} role="alert" className="mt-3 rounded-xl bg-fail-bg px-3.5 py-2.5 text-sm text-ink">
                  <strong className="font-semibold break-all">{r.name}</strong>: {ERROR_INFO[r.code].body} {ERROR_INFO[r.code].next}
                </p>
              ))}
              {sources.length > 0 && (
                <ul className="mt-3 space-y-2" aria-label="Documents to add">
                  {sources.map((s) => {
                    const label = 'file' in s ? s.file.name : s.url;
                    return (
                      <li key={s.id} className="fade-in flex items-center gap-3 rounded-xl border border-line bg-bg px-3.5 py-2">
                        {'file' in s ? (
                          <FileText size={16} className="shrink-0 text-ink-3" aria-hidden="true" />
                        ) : (
                          <Globe size={16} className="shrink-0 text-ink-3" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
                        {'file' in s && <span className="shrink-0 text-xs text-ink-3">{formatSize(s.file.size)}</span>}
                        <button
                          type="button"
                          className="icon-btn -mr-2"
                          aria-label={`Remove ${label}`}
                          disabled={busy !== null}
                          onClick={() => setSources((all) => all.filter((x) => x.id !== s.id))}
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {missing === 'sources' && (
                <p role="alert" className="mt-3 text-sm text-fail">
                  Add at least one document or web page.
                </p>
              )}

              <div className="mt-5">
                <PrivacyNote />
              </div>
              {error && busy === null && (
                <div className="mt-4">
                  <ErrorPanel code={error.code} detail={error.detail} compact />
                </div>
              )}
              <button type="submit" className="btn btn-primary mt-5 w-full sm:w-auto" disabled={!awake || busy !== null}>
                {busy === 'own' || !awake ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : null}
                {busy === 'own' ? 'Uploading…' : awake ? 'Create the agent' : wait}
                {awake && busy !== 'own' && <ArrowRight size={16} aria-hidden="true" />}
              </button>
            </form>

            <aside aria-labelledby="sample" className="card p-5 sm:p-7">
              <h2 id="sample" className="font-semibold">
                Nothing at hand?
              </h2>
              <p className="mt-1 text-sm text-ink-2">
                Use the handbook of {SAMPLE.company}, a made-up bike shop.{' '}
                <a href={SAMPLE.path} target="_blank" rel="noreferrer" className="font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                  Read it first
                </a>
              </p>
              <p className="mt-5 text-sm text-ink-3">Then ask, for example:</p>
              <ul className="mt-2 space-y-3 border-l-2 border-accent pl-3.5">
                {SAMPLE_QUESTIONS.map((q) => (
                  <li key={q.ask} className="text-sm">
                    <span className="block text-ink">“{q.ask}”</span>
                    <span className="block text-xs text-ink-3">{q.note}</span>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn-ghost mt-6 w-full" disabled={!awake || busy !== null} onClick={trySample}>
                {busy === 'sample' || !awake ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : null}
                {busy === 'sample' ? 'Setting up…' : awake ? 'Try the sample handbook' : wait}
              </button>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
