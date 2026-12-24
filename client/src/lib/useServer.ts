import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { regionVerdict, type RegionVerdict, type StatusResponse } from '@debrief/shared';
import { api } from './api';
import { getRegion } from './region';

export type ServerPhase = 'checking' | 'waking' | 'ready' | 'paused' | 'down';

export interface ServerState {
  phase: ServerPhase;
  /** Seconds spent waiting for a cold start. */
  wakingFor: number;
  status: StatusResponse | null;
  /** Whether this visitor may call. The API decides; until it is awake, the same rule runs here. Null while unknown. */
  region: RegionVerdict | null;
  retry: () => void;
}

/** The free host sleeps after 15 idle minutes; a cold start takes about 30–60 s. */
const GIVE_UP_AFTER_S = 120;
const SLOW_AFTER_MS = 2500;

export function useServerState(): ServerState {
  const [phase, setPhase] = useState<ServerPhase>('checking');
  const [wakingFor, setWakingFor] = useState(0);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [hostRegion, setHostRegion] = useState<RegionVerdict | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    let cancelled = false;
    started.current = Date.now();
    const slow = setTimeout(() => !cancelled && setPhase((p) => (p === 'checking' ? 'waking' : p)), SLOW_AFTER_MS);
    const ticker = setInterval(() => setWakingFor(Math.round((Date.now() - started.current) / 1000)), 1000);

    void getRegion().then((r) => !cancelled && setHostRegion(regionVerdict(r.country)));

    const poll = async () => {
      while (!cancelled) {
        try {
          const h = await api.health();
          if (h.ready) {
            const s = await api.status().catch(() => null);
            if (cancelled) return;
            setStatus(s);
            setPhase(h.demoEnabled ? 'ready' : 'paused');
            return;
          }
        } catch {
          /* still asleep, or the host's proxy answered before the app started */
        }
        if (Date.now() - started.current > GIVE_UP_AFTER_S * 1000) {
          if (!cancelled) setPhase('down');
          return;
        }
        if (!cancelled) setPhase('waking');
        await new Promise((r) => setTimeout(r, 2500));
      }
    };
    void poll().finally(() => {
      clearTimeout(slow);
      clearInterval(ticker);
    });
    return () => {
      cancelled = true;
      clearTimeout(slow);
      clearInterval(ticker);
    };
  }, [attempt]);

  const retry = () => {
    setPhase('checking');
    setStatus(null);
    setHostRegion(null);
    setWakingFor(0);
    setAttempt((a) => a + 1);
  };
  return { phase, wakingFor, status, region: status?.region ?? hostRegion, retry };
}

export const ServerContext = createContext<ServerState | null>(null);

export function useServer(): ServerState {
  const ctx = useContext(ServerContext);
  if (!ctx) throw new Error('useServer outside ServerContext');
  return ctx;
}
