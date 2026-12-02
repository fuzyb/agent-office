// Icathos Stage 4, S4-U2: the health gate (icathos/docs/stage4-plan.md section 3.2, step 6). After an update has
// switched current.json, the launcher stub starts the new release and watches it until U1's `decide` (decide.ts)
// says keep or roll back:
//   - GET /api/health answers 200;
//   - GET /api/version answers the expected commit (src/server/version.ts: read from the running checkout);
//   - the shell reports the renderer's `app.ready`, by writing APP_READY_LINE on its stdout (the shell's side is
//     Scene's: icathos/shell/main.ts);
//   - and the new shell doesn't exit within two minutes.
// The office is asked only on loopback, GET only, with a timeout and a bounded body. Nothing here starts, stops or
// changes anything: the stub (stub.ts) does, with what this returns.
import http from 'node:http';
import { decide, type Observed, type RollbackReason } from './decide.js';

/** The line the shell writes on its stdout once the renderer has sent `app.ready` after its first live snapshot. */
export const APP_READY_LINE = 'ICATHOS_APP_READY';
/** How often the gate asks the office and looks at the clock. */
export const TICK_MS = 1000;
const BODY_MAX = 4096;
const SHA = /^[0-9a-f]{40}$/;

export type OfficeAnswer = { status: number; body: string } | null;

/**
 * One GET to the office on this machine's loopback: its status and at most 4 KB of its body, or null when it
 * doesn't answer in time (refused, still starting, timed out). Redirects are not followed.
 */
export function officeGet(port: number, path: '/api/health' | '/api/version', timeoutMs = 2000): Promise<OfficeAnswer> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: OfficeAnswer) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const req = http.get({ host: '127.0.0.1', port, path, timeout: timeoutMs, headers: { accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        if (body.length < BODY_MAX) body += d.slice(0, BODY_MAX - body.length);
      });
      res.on('end', () => finish({ status: res.statusCode ?? 0, body }));
      res.on('error', () => finish(null));
    });
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

/** The commit an answer of GET /api/version names: a full SHA, the string it said (a wrong version), or null. */
export function versionOf(answer: OfficeAnswer): string | null {
  if (!answer || answer.status !== 200) return null;
  let v: unknown;
  try {
    v = JSON.parse(answer.body);
  } catch {
    return null;
  }
  const sha = (v as { sha?: unknown } | null)?.sha;
  if (typeof sha !== 'string') return null;
  // A full commit, or whatever else it said, bounded: anything but the expected commit is a wrong version.
  return SHA.test(sha) ? sha : sha.slice(0, 80);
}

/** The started shell, as the gate sees it. */
export interface Running {
  /** Each line the shell writes on its stdout. */
  onLine(cb: (line: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
}

export interface GateDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
  get(path: '/api/health' | '/api/version'): Promise<OfficeAnswer>;
}

export type GateVerdict = { kind: 'keep' } | { kind: 'rollback'; reason: RollbackReason };

/** Watch `child` (the release `expectedSha`, just started) until U1's `decide` keeps it or rolls it back. */
export async function runGate(expectedSha: string, child: Running, deps: GateDeps, tickMs: number = TICK_MS): Promise<GateVerdict> {
  const startedAt = deps.now();
  const o: Observed = { expectedSha, startedAt, now: startedAt, health: false, version: null, appReady: false, exitedAt: null };
  child.onLine((line) => {
    if (line.trim() === APP_READY_LINE) o.appReady = true;
  });
  child.onExit(() => {
    if (o.exitedAt === null) o.exitedAt = deps.now();
  });
  for (;;) {
    if (o.exitedAt === null) {
      if (!o.health) o.health = (await deps.get('/api/health'))?.status === 200;
      if (o.version === null) o.version = versionOf(await deps.get('/api/version'));
    }
    o.now = deps.now();
    const d = decide(o);
    if (d.kind === 'keep' || d.kind === 'rollback') return d;
    await deps.sleep(tickMs);
  }
}
