// Running the release manager's child processes (git, and the release's own build and test steps), safely:
//   - never through a shell: `spawn(command, args, { shell: false })`, with a fixed argument array, so nothing in
//     an argument (a commit title, a path) is ever read as shell syntax;
//   - with a CLEAN environment, built from an allowlist (what git, Node and Windows need to run), so no office
//     password, claim, GitHub, Cloudflare or other secret variable reaches a build, a test or git; prompts are off;
//   - with every captured line redacted before it is kept: only exit codes and a first error line are recorded.
// Pure helpers plus one spawn wrapper; no shell, no network of its own, no packages.
import { spawn } from 'node:child_process';

/** The only variables a child process gets from the parent (case-insensitive, as Windows names are). */
export const ENV_ALLOW: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'SYSTEMDRIVE',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
];

/**
 * The environment for every child: the allowlist only, plus git's no-prompt switches. Git still finds the owner's
 * existing credential helper through their own git config (in their profile); nothing is stored or read here.
 * Because the profile folders (HOME, USERPROFILE, APPDATA) are passed for that, a release's own build and tests can
 * read them too: they are main's reviewed code, running as the owner on the owner's machine.
 */
export function cleanEnv(base: Record<string, string | undefined>): Record<string, string> {
  const allow = new Set(ENV_ALLOW.map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && allow.has(k.toUpperCase())) out[k] = v;
  out.GIT_TERMINAL_PROMPT = '0';
  out.GCM_INTERACTIVE = 'never';
  return out;
}

/**
 * Token-shaped text, replaced before anything is kept. Mission Control's patterns (tools/mission-control in
 * fuzyb/ai-operations-hq: agent.mjs, safety-net.mjs, previews.mjs), plus credentials in URLs and `name=value`
 * secrets. Each entry: the pattern, and what replaces a match.
 */
const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  // Authorization: Bearer <value> (a value with a digit or a symbol in it, so "basic setup" stays readable)
  [/\b(Bearer|Basic)\s+(?=[A-Za-z._~+/=-]*[0-9+/=])[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  // https://user:secret@host, https://token@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  // PASSWORD=..., api_key: ..., "token": "..." (the name is kept, the value goes)
  [/\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|claim)[A-Za-z0-9_]*)(["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, '$1$2[redacted]'],
];

/** Any run of 40+ token characters (Mission Control's catch-all), except a full 40-hex commit SHA. */
const LONG = /[A-Za-z0-9_-]{40,}/g;
const SHA40 = /^[0-9a-f]{40}$/;

/** Replace anything token-shaped. A full lowercase 40-hex commit SHA is kept: it is what a record is about. */
export function redact(text: string): string {
  let out = text;
  for (const [re, by] of SECRETS) out = out.replace(re, by);
  return out.replace(LONG, (m) => (SHA40.test(m) ? m : '[redacted]'));
}

/** The first non-empty line of some output, redacted and bounded: the only output a record keeps. */
export function firstLine(text: string, max = 200): string | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? redact(line).slice(0, max) : null;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why it didn't run to an exit code, if it didn't (not found, timed out). */
  error: string | null;
}

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Run one program with a fixed argument array, never through a shell. Output is collected (bounded), not printed.
 * A timeout stops the program itself, not processes it started (a test runner's workers on Windows): the stub
 * (S4-U2), which owns process lifetimes, ends a timed-out step's whole tree.
 */
export function run(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const cap = (s: string, d: Buffer) => (s.length < 200_000 ? s + d.toString('utf8') : s);
    let child;
    try {
      child = spawn(command, [...args], { cwd: opts.cwd, env: opts.env, shell: false, windowsHide: true, timeout: opts.timeoutMs ?? 10 * 60_000 });
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: redact(String(e)) });
      return;
    }
    child.stdout?.on('data', (d: Buffer) => (stdout = cap(stdout, d)));
    child.stderr?.on('data', (d: Buffer) => (stderr = cap(stderr, d)));
    child.on('error', (e) => resolve({ code: null, stdout, stderr, error: redact(String(e)) }));
    child.on('close', (code, signal) => resolve({ code, stdout, stderr, error: signal ? `stopped (${signal})` : null }));
  });
}
