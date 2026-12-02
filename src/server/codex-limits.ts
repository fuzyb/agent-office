// The Codex plan limits (the 5-hour window and the week), for Icathos's usage bars. Codex's own
// `app-server` answers `account/rateLimits/read` over JSON-RPC on stdin/stdout. Asking starts no
// thread and no turn, and Codex deals with its own sign-in: this module never opens a file, and
// sends exactly three messages (CODEX_METHODS). Everything else Codex asks is refused.
//
// Bounded: one read at a time, at least MIN_GAP_MS apart, polled only while someone watches
// (`wanted`), killed after TIMEOUT_MS or MAX_OUTPUT bytes, backed off after repeated failures.
// The process is started only through an injected launcher, so tests run a fake one.
// Display only: nothing here gates hiring or spending.

import { spawn } from 'node:child_process';
import os from 'node:os';
import type { PlanLimits, PlanWindow } from '../shared/protocol.js';
import { codexLaunch, type CodexLaunch } from './codex-launch.js';

/** The only methods this module ever sends, in order. */
export const CODEX_METHODS = ['initialize', 'initialized', 'account/rateLimits/read'] as const;

const POLL_MS = 2 * 60_000;
const MIN_GAP_MS = 60_000;
const TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 1_000_000;
const FAILS_BEFORE_BACKOFF = 3;
const BACKOFF_MS = 10 * 60_000;
const LABEL_MAX = 24;

/** A running `codex app-server`, as the reader sees it. */
export interface AppServerProcess {
  write(line: string): void;
  onData(fn: (chunk: string) => void): void;
  onExit(fn: () => void): void;
  kill(): void;
}

/** Starts `codex app-server`; may throw. */
export type AppServerLauncher = () => AppServerProcess;

export interface CodexLimitsOptions {
  /** null when Codex isn't installed: nothing is ever read and the limits stay unknown. */
  launcher: AppServerLauncher | null;
  /** Whether anyone is watching; polls are skipped when not. */
  wanted: () => boolean;
  onChange: (limits: PlanLimits) => void;
  /** Start polling on construction (the office); tests call `read()` themselves. */
  autoStart?: boolean;
  now?: () => number;
  timeoutMs?: number;
  minGapMs?: number;
}

export class CodexLimitsReader {
  private limits: PlanLimits = { windows: [], at: 0 };
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lastRead = -Infinity;
  private fails = 0;
  private closed = false;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly minGapMs: number;

  constructor(private readonly opts: CodexLimitsOptions) {
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    this.minGapMs = opts.minGapMs ?? MIN_GAP_MS;
    if (opts.autoStart !== false) this.schedule(0);
  }

  get state(): PlanLimits {
    return this.limits;
  }

  /** Reads now, unless a read is running or one was started recently. */
  refresh(): void {
    if (this.closed || this.running || this.now() - this.lastRead < this.minGapMs) return;
    void this.read();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if (this.opts.wanted()) await this.read();
      this.schedule(this.fails >= FAILS_BEFORE_BACKOFF ? BACKOFF_MS : POLL_MS);
    }, ms);
    this.timer.unref?.();
  }

  /** One bounded read. Resolves when it has finished, however it ended; never throws. */
  async read(): Promise<void> {
    if (this.closed || this.running || !this.opts.launcher) return;
    this.running = true;
    this.lastRead = this.now();
    const got = await ask(this.opts.launcher, this.timeoutMs);
    this.running = false;
    if (this.closed) return;
    const limits = got ? parseRateLimits(got, this.now()) : null;
    if (!limits) {
      this.fails++;
      return;
    }
    this.fails = 0;
    this.limits = limits;
    this.opts.onChange(limits);
  }
}

/** The `account/rateLimits/read` result, or null however it failed. */
function ask(launch: AppServerLauncher, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    let proc: AppServerProcess;
    try {
      proc = launch();
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    let buf = '';
    let seen = 0;
    const finish = (v: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    const send = (msg: object) => {
      try {
        proc.write(JSON.stringify(msg) + '\n');
      } catch {
        finish(null);
      }
    };
    proc.onExit(() => finish(null));
    proc.onData((chunk) => {
      if (settled) return;
      seen += chunk.length;
      if (seen > MAX_OUTPUT) return finish(null);
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (!msg || typeof msg !== 'object') continue;
        if (msg.method !== undefined) {
          // Codex asking us something (an approval, a sign-in): refused. Notifications are ignored.
          if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'This client handles no requests.' } });
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(null);
          send({ method: CODEX_METHODS[1] });
          send({ id: 2, method: CODEX_METHODS[2] });
        } else if (msg.id === 2) {
          return finish(msg.error ? null : (msg.result ?? null));
        }
      }
    });
    send({ id: 1, method: CODEX_METHODS[0], params: { clientInfo: { name: 'agent_office_icathos', title: 'Agent Office (Icathos)', version: '0.1.0' } } });
  });
}

function windowLabel(minutes: unknown, fallback: string): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return fallback;
  if (minutes === 300) return '5h session';
  if (minutes === 10080) return 'Week';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day window`;
  if (minutes % 60 === 0) return `${minutes / 60}h window`;
  return `${minutes}-minute window`;
}

function toWindow(w: any, fallback: string): PlanWindow | null {
  if (!w || typeof w !== 'object' || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return null;
  const r = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? (w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt) : undefined;
  return { label: windowLabel(w.windowDurationMins, fallback), pct: Math.max(0, Math.min(100, w.usedPercent)), ...(r !== undefined ? { resetsAt: r } : {}) };
}

/**
 * Codex's rate-limit answer as PlanLimits (the 5-hour window first, then the week), or null when it
 * holds no usable window. Uses `rateLimits`, else the first entry of `rateLimitsByLimitId`.
 */
export function parseRateLimits(result: unknown, at: number): PlanLimits | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as any;
  let snap = r.rateLimits;
  if (!snap || typeof snap !== 'object') {
    const byId = r.rateLimitsByLimitId;
    snap = byId && typeof byId === 'object' ? Object.values(byId)[0] : undefined;
  }
  if (!snap || typeof snap !== 'object') return null;
  const windows = [toWindow(snap.primary, '5h session'), toWindow(snap.secondary, 'Week')].filter((w): w is PlanWindow => w !== null);
  if (windows.length === 0) return null;
  const plan = typeof snap.planType === 'string' ? snap.planType.replace(/[\x00-\x1f\x7f]/g, '').slice(0, LABEL_MAX) : undefined;
  return { ...(plan ? { plan } : {}), windows, at };
}

/**
 * The office's launcher: `codex app-server` in the temp folder, with no shell and fixed arguments. `codex` is
 * the command resolved on PATH; `launchOf` (codex-launch.ts) turns it into what to start: the file itself, or
 * on Windows, for an npm `codex.cmd` shim, the office's Node with the package's validated `codex.js` (as npm's
 * shim and Mission Control do). null when there's nothing that can be started safely: the limits stay unknown.
 * `start` is Node's `spawn`; tests pass a stand-in so no real Codex ever runs.
 */
export function appServerLauncher(
  codex: string | null,
  env: Record<string, string>,
  launchOf: (codex: string | null) => CodexLaunch | null = codexLaunch,
  start: typeof spawn = spawn,
): AppServerLauncher | null {
  const launch = launchOf(codex);
  if (!launch) return null;
  const args = [...launch.args, 'app-server'];
  return () => {
    const child = start(launch.command, args, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false });
    child.stdout.setEncoding('utf8');
    child.stdin.on('error', () => {});
    return {
      write: (line) => {
        child.stdin.write(line);
      },
      onData: (fn) => {
        child.stdout.on('data', fn);
      },
      onExit: (fn) => {
        child.on('error', fn);
        child.on('close', fn);
      },
      kill: () => {
        child.stdin.end();
        if (child.exitCode === null && child.signalCode === null) child.kill();
      },
    };
  };
}
