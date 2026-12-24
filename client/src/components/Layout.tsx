import { Monitor, Moon, Sun } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router';
import { useTheme, type ThemePref } from '../lib/theme';
import { SITE } from '../lib/site';
import { ServerBanner } from './ServerBanner';

export function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="#15161b" stroke="var(--line-strong)" />
        <path d="M9 17.5h2.5l2-6 3 12 2.5-9 1.5 3H23" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {SITE.name}
    </span>
  );
}

export function GitHubIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

const THEMES: Array<{ value: ThemePref; label: string; Icon: typeof Sun }> = [
  { value: 'light', label: 'Light theme', Icon: Sun },
  { value: 'system', label: 'System theme', Icon: Monitor },
  { value: 'dark', label: 'Dark theme', Icon: Moon },
];

function ThemeSwitch() {
  const [pref, setPref] = useTheme();
  return (
    <div role="radiogroup" aria-label="Color theme" className="flex items-center rounded-full border border-line p-0.5">
      {THEMES.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={pref === value}
          aria-label={label}
          title={label}
          onClick={() => setPref(value)}
          className={`grid h-11 w-11 place-items-center rounded-full transition-colors sm:h-7 sm:w-7 ${pref === value ? 'bg-ink text-bg' : 'text-ink-3 hover:text-ink'}`}
        >
          <Icon size={14} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

const navClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${isActive ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:text-ink'}`;

export function Layout() {
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-line/70 bg-bg/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
          <Link to="/" className="mr-auto rounded-md text-ink" aria-label={`${SITE.name} home`}>
            <Logo />
          </Link>
          <nav aria-label="Main" className="flex items-center gap-0.5">
            <NavLink to="/setup" className={navClass}>
              <span className="hidden sm:inline">Your documents</span>
              <span className="sm:hidden">Documents</span>
            </NavLink>
            <NavLink to="/how-it-works" className={navClass}>
              How it works
            </NavLink>
            <NavLink to="/history" className={(s) => `${navClass(s)} hidden sm:block`}>
              History
            </NavLink>
          </nav>
          <div className="hidden sm:block">
            <ThemeSwitch />
          </div>
        </div>
      </header>
      <ServerBanner />
      <main id="main" className="flex-1">
        <Outlet />
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="max-w-2xl">
            A personal project by {SITE.author}. NovaTel and Larkspur Cycles are made-up companies. The demo runs on free tiers, so it can occasionally hit their limits.
          </p>
          <div className="flex items-center justify-between gap-4">
            <div className="sm:hidden">
              <ThemeSwitch />
            </div>
            <Link to="/history" className="font-medium text-ink-2 hover:text-ink sm:hidden">
              History
            </Link>
            <a href={SITE.repoUrl} className="inline-flex items-center gap-1.5 font-medium text-ink-2 hover:text-ink" target="_blank" rel="noreferrer">
              <GitHubIcon /> <span className="sm:hidden">GitHub</span>
              <span className="hidden sm:inline">Source on GitHub</span>
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
