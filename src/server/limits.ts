// The Claude plan limits of the account the workers run on (the 5-hour session and the week) for
// the meter under the workers in the sidebar. Claude Code answers a `get_usage` control request on
// its stream-json protocol with the numbers its /usage screen shows. Asking starts no conversation
// and costs nothing, and Claude Code deals with the sign-in (keychain, token refresh) itself.

import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import os from 'node:os';
import type { PlanLimits, PlanWindow } from '../shared/protocol.js';

const POLL_MS = 2 * 60_000;
/** Someone walking in, or clicking the meter, reads again, at most this often. */
const MIN_GAP_MS = 20_000;
const TIMEOUT_MS = 30_000;
/** No plan limits to show (an API key, Bedrock, Vertex, signed out): look again much later. */
const NO_PLAN_MS = 30 * 60_000;
/** After this many failed reads in a row (no network, a `claude` too old to answer), wait longer. */
const FAILS_BEFORE_BACKOFF = 3;
const BACKOFF_MS = 10 * 60_000;
const LABEL_MAX = 24;

export class PlanLimitsReader {
  private limits: PlanLimits = { windows: [], at: 0 };
  /** Per-model weeks from the last answer that listed them; an answer from Claude Code's cache may not. */
  private modelWeeks: PlanWindow[] = [];
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lastRead = 0;
  private fails = 0;
  private closed = false;

  /**
   * @param claude the `claude` binary, or null when it isn't installed (nothing is ever shown)
   * @param env environment for it (the office's own, minus anything that marks a child session)
   * @param wanted whether anyone needs the numbers: someone in the office to see them, or the office itself (office/usage-reads.ts); polls are skipped when not
   * @param askFor how `claude` is asked; tests pass a stand-in so the real one is never run
   * @param offline whether there's no network now; tests pass a stand-in
   */
  constructor(
    private claude: string | null,
    private env: Record<string, string>,
    private wanted: () => boolean,
    private onChange: (limits: PlanLimits) => void,
    private askFor: (claude: string, env: Record<string, string>) => Promise<any> = ask,
    private offline: () => Promise<boolean> = () => noNetwork(env),
  ) {
    this.schedule(0);
  }

  get state(): PlanLimits {
    return this.limits;
  }

  /** Reads now, unless a read is running or one just finished. */
  refresh() {
    if (this.running || Date.now() - this.lastRead < MIN_GAP_MS) return;
    this.schedule(0);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    if (this.closed || !this.claude) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.read(), ms);
    this.timer.unref();
  }

  /** One turn of the poll. Whatever goes wrong in it, the next one is planned: nothing else would start it again. */
  private async read() {
    let next = POLL_MS;
    try {
      if (this.wanted()) next = await this.readOnce();
    } catch (err) {
      console.error(`plan limits: ${(err as Error).message}`);
    }
    this.running = false;
    this.schedule(next);
  }

  /** Reads once. Returns how long to wait for the next. */
  private async readOnce(): Promise<number> {
    this.running = true;
    // One that can't even start is a failed read.
    const [answer, offline] = await Promise.all([this.askFor(this.claude!, this.env).catch(() => null), this.offline()]);
    this.lastRead = Date.now();
    if (this.closed) return POLL_MS;
    let next = POLL_MS;
    if (answer === null) {
      // With no network nothing reached the service: that's no reason to leave it alone for longer.
      if (!offline && ++this.fails >= FAILS_BEFORE_BACKOFF) {
        this.fails = 0;
        next = BACKOFF_MS;
      }
    } else {
      this.fails = 0;
      this.limits = this.parse(answer);
      if (!this.limits.windows.length && !offline) next = NO_PLAN_MS;
      this.onChange(this.limits);
    }
    return next;
  }

  private parse(answer: any): PlanLimits {
    const rl = answer?.rate_limits;
    const plan = typeof answer?.subscription_type === 'string' ? answer.subscription_type.slice(0, LABEL_MAX) : undefined;
    if (answer?.rate_limits_available === false || !rl || typeof rl !== 'object') {
      this.modelWeeks = [];
      return { plan, windows: [], at: Date.now() };
    }
    const windows = [toWindow('5h session', rl.five_hour), toWindow('Week', rl.seven_day)];
    if (Array.isArray(rl.model_scoped)) {
      this.modelWeeks = rl.model_scoped
        .filter((m: any) => typeof m?.display_name === 'string' && m.display_name.trim())
        .map((m: any) => toWindow(`${m.display_name.trim().slice(0, LABEL_MAX)} week`, m))
        .filter((w: PlanWindow | null): w is PlanWindow => w !== null);
    } else if (rl.seven_day_opus || rl.seven_day_sonnet) {
      // Claude Code before per-model buckets
      this.modelWeeks = [toWindow('Opus week', rl.seven_day_opus), toWindow('Sonnet week', rl.seven_day_sonnet)].filter((w): w is PlanWindow => w !== null);
    }
    return { plan, windows: [...windows.filter((w): w is PlanWindow => w !== null), ...this.modelWeeks], at: Date.now() };
  }
}

function toWindow(label: string, w: any): PlanWindow | null {
  if (typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization)) return null;
  const resetsAt = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
  return { label, pct: Math.max(0, Math.min(100, w.utilization)), resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined };
}

/**
 * Whether the service's name can't be looked up: no network. That asks the machine's name server, never the
 * service. Behind a proxy names may only resolve there, so it says nothing.
 */
export async function noNetwork(env: Record<string, string>, find: (host: string) => Promise<unknown> = lookup): Promise<boolean> {
  if (Object.keys(env).some((k) => /^(https?|all)_proxy$/i.test(k) && env[k])) return false;
  return find('api.anthropic.com').then(() => false, () => true);
}

/** Claude Code's structured /usage answer, or null when it couldn't give one. */
function ask(claude: string, env: Record<string, string>): Promise<any> {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--tools', '',
    // Not the user's or the project's settings: no hooks, no MCP servers, no plugins, no transcript.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
  ];
  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    const child = spawn(claude, args, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (v: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
      // No prompt was sent, so a closed stdin ends the session; a stuck one is killed.
      child.stdin.end();
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 10_000).unref();
    };
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const res = msg?.type === 'control_response' ? msg.response : undefined;
        if (res?.request_id === 'usage') finish(res.subtype === 'success' ? (res.response ?? null) : null);
      }
    });
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}
