import { useState } from 'react';
import { toUrl } from '../lib/documents';

/** The address box. The page owns it, so an address that was typed but not added isn't lost when the form is sent. */
export function useLinkField() {
  const [url, setUrl] = useState('');
  const [bad, setBad] = useState(false);
  /** The typed address, emptied from the box. Null when the box is empty, false when it isn't an address. */
  const take = (): string | null | false => {
    if (!url.trim()) return null;
    const clean = toUrl(url);
    setBad(!clean);
    if (clean) setUrl('');
    return clean ?? false;
  };
  return { url, bad, take, change: (v: string) => (setUrl(v), setBad(false)) };
}
