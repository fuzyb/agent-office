// Read-only Sites child bridge. Neither caller paths nor child errors are returned to the browser.
import { fork as nodeFork, type ChildProcess, type ForkOptions } from 'node:child_process';
import path from 'node:path';
import { appRootOf, childEnv } from './icathos-deploy.js';

export type SitesRead = { ok: true; sites: Record<string, unknown>[] } | { ok: false };
export type ReadSites = (dataDir: string) => Promise<SitesRead>;
export const READ_CHILD = path.join('icathos', 'sites', 'read-child.ts');
const KEYS = new Set('id name repo branch readAt main kind sha fetchedAt reason state updatedAt parts label worker deployed version waiting commits more title migrations last pending packages changed health part where status ms at detail steps n change origin'.split(' '));
// Secondary IPC check; the child constructs all public text from reviewed recipes and fixed phrases.
const PRIVATE = /(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_|\bsk-[A-Za-z0-9_-]{16,}|\bxox[abprs]-|\bAKIA[0-9A-Z]{12,}|postgres(?:ql)?:\/\/|mysql:\/\/|\b[0-9a-f]{32}\b|[A-Za-z]:[\\/]|\/(?:home|Users)\/|Bearer\s+[A-Za-z0-9._-]{8,}|[?&](?:token|key|password|secret|auth)=)/i;
function bounded(v: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.length <= 2000 && !PRIVATE.test(v);
  if (Array.isArray(v)) return v.length <= 80 && v.every((x) => bounded(x, depth + 1));
  return typeof v === 'object' && v !== null && Object.entries(v).every(([k, x]) => KEYS.has(k) && bounded(x, depth + 1));
}
export function sitesAnswer(v: unknown): SitesRead {
  if (!v || typeof v !== 'object' || Object.keys(v).some((k) => k !== 'sites')) return { ok: false };
  const sites = (v as { sites?: unknown }).sites;
  if (!Array.isArray(sites) || sites.length > 8 || !sites.every((s) => s && typeof s === 'object' && !Array.isArray(s) && bounded(s)) || JSON.stringify(sites).length > 128 * 1024) return { ok: false };
  return { ok: true, sites };
}
export interface SitesBridgeDeps {
  root?: string | null;
  fork?: (file: string, args: readonly string[], options: ForkOptions) => ChildProcess;
  env?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
}
export function readSites(dataDir: string, deps: SitesBridgeDeps = {}): Promise<SitesRead> {
  const root = deps.root === undefined ? appRootOf() : deps.root;
  if (!root) return Promise.resolve({ ok: false });
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    let settled = false;
    const finish = (answer: SitesRead) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try {
        if (child?.connected) child.disconnect();
        child?.kill(); // only this request's child; no other process is discovered or stopped
      } catch { /* Cleanup cannot expose a value or prevent the bounded answer. */ }
      resolve(answer);
    };
    const timer = setTimeout(() => finish({ ok: false }), deps.timeoutMs ?? 90_000);
    try {
      child = (deps.fork ?? nodeFork)(path.join(root, READ_CHILD), [], { cwd: root, execArgv: ['--import', 'tsx'], env: childEnv(deps.env ?? process.env), stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json', windowsHide: true });
      child.on('message', (m: unknown) => {
        if (!m || typeof m !== 'object' || (m as { t?: unknown }).t !== 'sites') return finish({ ok: false });
        finish(sitesAnswer((m as { answer?: unknown }).answer));
      });
      child.on('error', () => finish({ ok: false }));
      child.on('exit', () => finish({ ok: false }));
      child.send({ t: 'read-sites', dataDir, appRoot: root }, (err) => { if (err) finish({ ok: false }); });
    } catch { finish({ ok: false }); }
  });
}
