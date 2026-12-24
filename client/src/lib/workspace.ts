import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceDto } from '@debrief/shared';
import { ApiError, api } from './api';

const KEY = 'debrief.workspaces';

/** A workspace this browser can open. The key is its only credential, so it stays in local storage. */
export interface SavedWorkspace {
  id: string;
  key: string;
  name: string;
}

let memory: SavedWorkspace[] = [];

export function savedWorkspaces(): SavedWorkspace[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((w): w is SavedWorkspace => typeof w?.id === 'string' && typeof w?.key === 'string' && typeof w?.name === 'string') : [];
  } catch {
    return memory;
  }
}

function store(list: SavedWorkspace[]) {
  memory = list;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* Private mode without storage: the workspace lasts as long as this page. */
  }
}

export const saveWorkspace = (w: SavedWorkspace) => store([w, ...savedWorkspaces().filter((s) => s.id !== w.id)]);
export const forgetWorkspace = (id: string) => store(savedWorkspaces().filter((s) => s.id !== id));

/** The value of the workspace header, or null when this browser has no key for it. */
export function credentialFor(id: string): string | null {
  const w = savedWorkspaces().find((s) => s.id === id);
  return w ? `${w.id}.${w.key}` : null;
}

/** The owner's link. The key sits after `#`, which browsers never send to a server. */
export function privateLink(id: string): string | null {
  const w = savedWorkspaces().find((s) => s.id === id);
  return w ? `${location.origin}/w/${w.id}#key=${w.key}` : null;
}

/** Takes the key out of a private link, saves it, and cleans the address bar so it isn't shared by accident. */
export function adoptLinkKey(id: string) {
  const key = /^#key=([\w-]{10,100})$/.exec(location.hash)?.[1];
  if (!key) return;
  const known = savedWorkspaces().find((s) => s.id === id);
  saveWorkspace({ id, key, name: known?.name ?? 'Workspace' });
  history.replaceState(history.state, '', location.pathname + location.search);
}

const POLL_MS = 900;

/** Loads a workspace and keeps it current while a document is being processed. */
export function useWorkspace(id: string, enabled: boolean) {
  const [workspace, setWorkspace] = useState<WorkspaceDto | null>(null);
  const [credential] = useState(() => {
    adoptLinkKey(id);
    return credentialFor(id);
  });
  const [error, setError] = useState<ApiError | null>(credential ? null : new ApiError('WORKSPACE_NOT_FOUND', 404));

  const refresh = useCallback(async () => {
    if (!credential) return;
    try {
      const ws = await api.workspace(credential);
      setWorkspace(ws);
      setError(null);
      const saved = savedWorkspaces().find((s) => s.id === id);
      if (saved && saved.name !== ws.name) store(savedWorkspaces().map((s) => (s.id === id ? { ...s, name: ws.name } : s)));
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('INTERNAL', 0));
    }
  }, [credential, id]);

  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => void refresh());
    return () => clearTimeout(t);
  }, [enabled, refresh]);

  const busy = workspace?.documents.some((d) => d.status === 'processing') ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [busy, refresh]);

  return { workspace, error, credential, refresh };
}
