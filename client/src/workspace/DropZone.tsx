import { useId, useRef, useState } from 'react';
import { FileUp, Link2 } from 'lucide-react';
import { ACCEPT, toUrl } from '../lib/documents';

/** Takes files by drop or picker, or the address of a public page. */
export function DropZone({ onFiles, onLink, disabled, compact }: { onFiles: (files: File[]) => void; onLink: (url: string) => void; disabled?: boolean; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState('');
  const [badUrl, setBadUrl] = useState(false);
  const id = useId();

  const addLink = () => {
    const clean = toUrl(url);
    setBadUrl(!clean);
    if (!clean) return;
    onLink(clean);
    setUrl('');
  };

  return (
    <div>
      <div
        className={`dropzone ${compact ? 'p-4' : 'p-6 sm:p-8'}`}
        data-over={over && !disabled}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled && e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
        }}
      >
        <span className="dropzone-icon" aria-hidden="true">
          <FileUp size={20} />
        </span>
        <p className="mt-3 font-medium">
          <button
            type="button"
            className="underline decoration-line-strong underline-offset-4 hover:decoration-ink disabled:opacity-50"
            onClick={() => input.current?.click()}
            disabled={disabled}
          >
            Choose a file
          </button>
          <span className="hidden sm:inline"> or drop it here</span>
        </p>
        <p className="mt-1 text-sm text-ink-3">PDF, Markdown or text, up to 2 MB</p>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          aria-label="Documents"
          disabled={disabled}
          onChange={(e) => {
            if (e.target.files?.length) onFiles([...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>

      <div className="mt-3">
        <label htmlFor={id} className="sr-only">
          Address of a public web page
        </label>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Link2 size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden="true" />
            <input
              id={id}
              className="field pl-10"
              inputMode="url"
              autoComplete="off"
              placeholder="or paste a web address"
              value={url}
              disabled={disabled}
              aria-invalid={badUrl}
              aria-describedby={badUrl ? `${id}-error` : undefined}
              onChange={(e) => {
                setUrl(e.target.value);
                setBadUrl(false);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                addLink();
              }}
            />
          </div>
          <button type="button" className="btn btn-ghost" onClick={addLink} disabled={disabled || !url.trim()}>
            Add
          </button>
        </div>
        {badUrl && (
          <p id={`${id}-error`} role="alert" className="mt-1.5 text-sm text-fail">
            That doesn’t look like a web address. Try something like example.com/faq.
          </p>
        )}
      </div>
    </div>
  );
}
