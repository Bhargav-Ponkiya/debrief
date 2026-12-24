import { useEffect, useId, useState } from 'react';
import { Check, CircleHelp, FileText, Loader2, Send } from 'lucide-react';
import { ERROR_INFO, type Grounding, type SourceRef } from '@debrief/shared';
import { ApiError, api } from '../lib/api';
import { bestSentence, unwrap } from '../lib/excerpt';

function Passage({ source, reply }: { source: SourceRef; reply: string }) {
  const [open, setOpen] = useState(false);
  if (source.text === null) return <p className="mt-1.5 text-sm text-ink-3">This document has been deleted, so its text is gone.</p>;
  const text = unwrap(source.text);
  const hit = bestSentence(text, reply);
  const long = text.length > 240;
  return (
    <>
      <blockquote className="mt-1.5 whitespace-pre-line break-words text-sm leading-relaxed text-ink-2">
        {hit ? (
          <>
            {open ? hit.before : hit.before.trim() ? '… ' : ''}
            <mark className="mark">{hit.match}</mark>
            {open ? hit.after : hit.after.trim() ? ' …' : ''}
          </>
        ) : open || !long ? (
          text
        ) : (
          `${text.slice(0, 220).trimEnd()}…`
        )}
      </blockquote>
      {(long || (hit && hit.before.length + hit.after.length > 4)) && (
        <button
          type="button"
          className="mt-1.5 min-h-6 text-xs font-medium text-ink-2 underline underline-offset-4 hover:text-ink"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Show less' : 'Show the whole passage'}
        </button>
      )}
    </>
  );
}

/** What was typed or sent beside a reply, kept while moving from the call to its review. */
const drafts = new Map<string, { text?: string; contact: string; sent: boolean }>();

/** Sends a question the documents couldn't answer to the workspace's inbox. */
function MessageForm({ draftKey, question, callId, credential, startOpen }: { draftKey: string; question: string; callId: string | null; credential: string; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [draft] = useState(() => drafts.get(draftKey));
  const [text, setText] = useState(draft?.text);
  const [contact, setContact] = useState(draft?.contact ?? '');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>(draft?.sent ? 'sent' : 'idle');
  const [error, setError] = useState<ApiError | null>(null);
  const id = useId();
  const value = text ?? question;
  useEffect(() => {
    drafts.set(draftKey, { text, contact, sent: state === 'sent' });
  }, [draftKey, text, contact, state]);

  if (state === 'sent')
    return (
      <p role="status" className="mt-2 flex items-center gap-1.5 text-sm font-medium text-pass">
        <Check size={15} aria-hidden="true" /> Sent to the team
      </p>
    );
  if (!open)
    return (
      <button type="button" className="btn btn-ghost mt-2.5 min-h-9 px-3.5 text-sm" onClick={() => setOpen(true)}>
        Send it to the team
      </button>
    );
  return (
    <form
      aria-label="Message to the team"
      className="mt-2.5 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setState('sending');
        setError(null);
        api.sendMessage(credential, { question: value, contact: contact.trim() || undefined, callId }).then(
          () => setState('sent'),
          (err: unknown) => {
            setError(err instanceof ApiError ? err : new ApiError('INTERNAL', 0));
            setState('idle');
          },
        );
      }}
    >
      <label htmlFor={`${id}-q`} className="block text-xs font-medium text-ink-2">
        Question for the team
      </label>
      <textarea id={`${id}-q`} className="field min-h-16 py-2 text-sm" rows={2} maxLength={500} required value={value} onChange={(e) => setText(e.target.value)} />
      <label htmlFor={`${id}-c`} className="block text-xs font-medium text-ink-2">
        Email or phone for the reply (optional)
      </label>
      <input id={`${id}-c`} className="field min-h-10 text-sm" maxLength={120} value={contact} onChange={(e) => setContact(e.target.value)} />
      {error && (
        <p role="alert" className="text-sm text-fail">
          {ERROR_INFO[error.code].title}. {ERROR_INFO[error.code].next}
        </p>
      )}
      <button type="submit" className="btn btn-primary min-h-10 px-4 text-sm" disabled={state === 'sending' || value.trim().length < 3}>
        {state === 'sending' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />} Send
      </button>
      {startOpen && <p className="text-xs text-ink-2">You can also send this after the call.</p>}
    </form>
  );
}

export interface SourcesProps {
  grounding?: Grounding;
  sources?: SourceRef[];
  /** Position of the reply in the call. */
  index: number;
  /** The agent's words, used to point at the matching sentence. */
  reply: string;
  /** What the caller asked. */
  question: string;
  callId: string | null;
  /** Null where nothing can be sent, such as a recording. */
  credential: string | null;
  live?: boolean;
}

/** Where a reply came from, or what to do when the documents don't say. Small talk has no source. */
export function Sources({ index, grounding, sources = [], reply, question, callId, credential, live = false }: SourcesProps) {
  if (grounding === 'unknown')
    return (
      <div className="source source-unknown fade-in">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <CircleHelp size={15} className="shrink-0 text-warn" aria-hidden="true" /> Not in the documents
        </p>
        {credential && <MessageForm draftKey={`${callId}:${index}`} question={question} callId={callId} credential={credential} startOpen={live} />}
      </div>
    );
  if (grounding !== 'sourced' || !sources.length) return null;
  return (
    <div className="space-y-2">
      {sources.map((s) => (
        <figure key={s.passageId} className="source fade-in">
          <figcaption className="flex items-start gap-1.5 text-sm font-semibold">
            <FileText size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {s.documentName}
              {s.label && <span className="block text-xs font-normal text-ink-3">{s.label}</span>}
            </span>
          </figcaption>
          <Passage source={s} reply={reply} />
        </figure>
      ))}
    </div>
  );
}
