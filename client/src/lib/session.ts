const KEY = 'debrief.session';

/**
 * A random id per browser. It lets a visitor see their own calls without an account.
 * It is not a secret and identifies nobody.
 */
export function getSessionId(): string {
  try {
    const existing = localStorage.getItem(KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    // Private mode without storage: one id per page load.
    return (fallback ??= crypto.randomUUID());
  }
}
let fallback: string | undefined;
