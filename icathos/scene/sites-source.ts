// Live Sites data, using the existing session through the browser or approved shell GET forward.
import { publicStatuses } from '../sites/public-status.js';
import type { SiteStatus } from '../sites/status.js';
export const SITES_PATH = '/api/icathos/sites';
export interface SitesFetch { (url: string, options: { method: 'GET'; credentials: 'same-origin'; cache: 'no-store'; signal: AbortSignal; headers: { accept: string } }): Promise<{ status: number; text(): Promise<string> }> }
export interface LiveSitesSource {
  state(): readonly SiteStatus[] | null;
  subscribe(fn: () => void): () => void;
  start(): void;
  refresh(): Promise<void>;
  dispose(): void;
}
export function createSitesSource(fetcher: SitesFetch = fetch, delay: (fn: () => void, ms: number) => () => void = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }): LiveSitesSource {
  let state: SiteStatus[] | null = null;
  let running = false, disposed = false, pending = false;
  let cancel = () => {}, controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  const refresh = async () => {
    if (disposed || pending) return;
    pending = true; cancel(); controller = new AbortController();
    const timeout = setTimeout(() => controller?.abort(), 100_000);
    let next: SiteStatus[] | null = null;
    try {
      const res = await fetcher(SITES_PATH, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { accept: 'application/json' } });
      if (res.status === 200) {
        const text = await res.text();
        if (text.length <= 128 * 1024) next = publicStatuses((JSON.parse(text) as { sites?: unknown })?.sites);
      }
    } catch { next = null; }
    finally { clearTimeout(timeout); pending = false; controller = null; }
    if (disposed) return;
    state = next; for (const fn of listeners) fn();
    if (running) cancel = delay(() => { void refresh(); }, 60_000);
  };
  return { state: () => state, subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    start() { if (running || disposed) return; running = true; void refresh(); }, refresh,
    dispose() { disposed = true; running = false; cancel(); controller?.abort(); listeners.clear(); state = null; },
  };
}

/** One app mount owns the source's subscription, refresh loop and cancellation together. */
export function connectSitesSource(source: LiveSitesSource | null, update: () => void): () => void {
  if (!source) return () => {};
  const unsubscribe = source.subscribe(update);
  source.start();
  let stopped = false;
  return () => { if (stopped) return; stopped = true; unsubscribe(); source.dispose(); };
}
