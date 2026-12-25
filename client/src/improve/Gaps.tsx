import { useId, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { IMPROVE_LIMITS, type GapDto } from '@debrief/shared';
import { DeleteButton } from '../workspace/DeleteButton';

interface Props {
  gaps: GapDto[];
  /** Off where the AI plan isn't allowed: an answer has to be made searchable. */
  canAnswer: boolean;
  /** Resolves to whether it was saved. */
  onAnswer: (gapId: string, answer: string) => Promise<boolean>;
  onDelete: (gapId: string) => Promise<void>;
}

function Gap({ gap, canAnswer, onAnswer, onDelete }: Omit<Props, 'gaps'> & { gap: GapDto }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(gap.answer ?? '');
  const [busy, setBusy] = useState(false);
  const editing = canAnswer && (gap.answer === null || open);
  return (
    <li className="py-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p id={`${id}-q`} className="font-medium break-words">
            {gap.question}
          </p>
          {gap.times > 1 && <p className="text-sm text-ink-3">Asked {gap.times} times</p>}
          {gap.answer !== null && !open && (
            <p className="mt-1 flex gap-2 text-sm text-ink-2">
              <Check size={16} className="mt-0.5 shrink-0 text-pass" aria-label="Answered" />
              <span className="min-w-0 break-words whitespace-pre-line">{gap.answer}</span>
            </p>
          )}
        </div>
        {gap.answer !== null && !open && canAnswer && (
          <button type="button" className="btn btn-ghost min-h-10 px-3.5 text-sm" onClick={() => setOpen(true)} aria-describedby={`${id}-q`}>
            Edit
          </button>
        )}
        <DeleteButton what={`the question “${gap.question}”`} onDelete={() => onDelete(gap.gapId)} />
      </div>
      {editing && (
        <form
          className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-start"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            void onAnswer(gap.gapId, text.trim())
              .then((saved) => saved && setOpen(false))
              .finally(() => setBusy(false));
          }}
        >
          <textarea
            className="field field-area"
            rows={2}
            maxLength={IMPROVE_LIMITS.maxAnswerChars}
            aria-label={`Your answer to: ${gap.question}`}
            placeholder="Your answer"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={busy || text.trim().length < 2}>
            {busy && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            Save answer
          </button>
        </form>
      )}
    </li>
  );
}

export function Gaps({ gaps, ...rest }: Props) {
  const open = gaps.filter((g) => g.answer === null);
  const answered = gaps.filter((g) => g.answer !== null);
  return (
    <section aria-labelledby="gaps" className="card p-5 sm:p-6">
      <h2 id="gaps" className="text-lg font-semibold">
        Questions only you can answer
      </h2>
      <p className="mt-1 text-sm text-ink-2">Callers asked these, and your documents don’t say. Your answer becomes a document the agent can use. It is never filled in for you.</p>
      {open.length === 0 && <p className="mt-4 text-sm text-ink-3">{answered.length ? 'All answered.' : 'Nothing yet. After a call, unanswered questions appear here.'}</p>}
      {open.length > 0 && (
        <ul className="mt-1 divide-y divide-line">
          {open.map((g) => (
            <Gap key={g.gapId} gap={g} {...rest} />
          ))}
        </ul>
      )}
      {answered.length > 0 && (
        <details className="mt-3 border-t border-line pt-3">
          <summary className="min-h-6 cursor-pointer text-sm font-medium">{answered.length} answered</summary>
          <ul className="divide-y divide-line">
            {answered.map((g) => (
              <Gap key={g.gapId} gap={g} {...rest} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
