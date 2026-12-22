// A worker's last reply, for Icathos: the last assistant text in ITS OWN session transcript, read
// locally and read-only (owner decision E, fuzyb/ai-operations-hq#26 7331868919).
//
// - Only the transcript of the worker's own session, under the worker's OWN config folder: the file
//   must be named after its session id, in that folder's transcript place (Claude:
//   <its config folder>/projects/<project>/<session>.jsonl; Codex: <its CODEX_HOME>/sessions or
//   archived_sessions/.../rollout-...-<session>.jsonl), and not a hard link (one name only). Anything
//   else is refused, so a hook payload naming a file outside the worker's own folder is never read.
//   Limit: workers that share one config folder (office workers without their own CLAUDE_CONFIG_DIR
//   all use ~/.claude) are told apart only by session id, which their own hooks report; a worker
//   forging another's session id could get that session's cleaned last reply shown as its own.
// - At most TAIL_BYTES from the end of the file; nothing is written, kept on disk or sent anywhere
//   but the read-only observer (GET /api/observer, the signed-in Icathos reader).
// - The text is cleaned before it leaves: well-known token shapes, private keys and
//   "password=..."-style values are replaced, and any path into a credential location
//   (~/.claude, ~/.codex, auth.json, .env, .ssh, ...) is withheld. At most MAX_CHARS characters.

import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

export interface LastSaid {
  text: string;
  /** When it was said (ms): the transcript line's own time, else the file's modification time. */
  at: number;
}

export const TAIL_BYTES = 256 * 1024;
export const MAX_CHARS = 500;
const SESSION = /^[A-Za-z0-9-]{1,160}$/;

/** Where a transcript may be, for one worker: its provider, its own session, and its own home. */
export interface TranscriptRef {
  provider: 'claude' | 'codex';
  file: string;
  sessionId: string;
  /**
   * The worker's OWN config folder, as its launch environment sets it: Claude's CLAUDE_CONFIG_DIR
   * (else ~/.claude; an account's own folder for a worker an account hired), or CODEX_HOME. Required:
   * without it nothing is read.
   */
  home?: string;
}

/** The real path of `ref.file` when it is that worker's own session transcript; otherwise undefined. */
export function ownTranscript(ref: TranscriptRef): string | undefined {
  try {
    if (!path.isAbsolute(ref.file) || !SESSION.test(ref.sessionId) || !ref.home) return undefined;
    const target = realpathSync(ref.file);
    const base = path.basename(target);
    const root = realpathSync(ref.home);
    const relPath = path.relative(root, target);
    const rel = relPath.split(path.sep);
    if (!relPath || path.isAbsolute(relPath) || rel.includes('..')) return undefined;
    if (ref.provider === 'claude') {
      // Exactly <its config folder>/projects/<project folder>/<session id>.jsonl
      return rel.length === 3 && rel[0] === 'projects' && base === `${ref.sessionId}.jsonl` ? target : undefined;
    }
    if (!['sessions', 'archived_sessions'].includes(rel[0])) return undefined;
    if (!base.endsWith(`-${ref.sessionId}.jsonl`)) return undefined;
    return target;
  } catch {
    return undefined;
  }
}

// ── Cleaning ─────────────────────────────────────────────────────────────────

const TOKENS = new RegExp(
  [
    'sk-(?:ant-)?[A-Za-z0-9_-]{16,}', // Anthropic / OpenAI style keys
    'gh[pousr]_[A-Za-z0-9]{20,}', // GitHub tokens
    'github_pat_[A-Za-z0-9_]{20,}',
    'npm_[A-Za-z0-9]{20,}',
    'glpat-[A-Za-z0-9_-]{16,}', // GitLab
    '[rs]k_(?:live|test)_[A-Za-z0-9]{10,}', // Stripe
    'xox[abprs]-[A-Za-z0-9-]{10,}', // Slack
    'AKIA[0-9A-Z]{16}', // AWS access key id
    'AIza[0-9A-Za-z_-]{30,}', // Google API key
    'eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}', // JWTs
  ].join('|'),
  'g',
);
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const ASSIGNED = /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|session[_-]?(?:id|key|token)|session(?=\s*=)|cookie|authorization)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;
/** The sign-in in a link: https://name:password@host. */
const IN_LINK = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*:[^\s/@]+@/gi;
const BEARER = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CREDENTIAL_PATH = /\S*(?:\.claude[\\/]|\.codex[\\/]|auth\.json|\.credentials|(?<!\w)\.env(?:\.[\w-]+)?(?=$|[\s"'`),;:])|\.ssh[\\/]|id_rsa|id_ed25519|\.netrc|\.npmrc|\.git-credentials|gh[\\/]hosts\.yml)\S*/gi;

/** The text with secrets and credential paths withheld, its lines as they were. */
export function redact(raw: string): string {
  return raw
    .replace(PRIVATE_KEY, '[redacted]')
    .replace(IN_LINK, '$1[redacted]@')
    .replace(TOKENS, '[redacted]')
    .replace(BEARER, '$1 [redacted]')
    .replace(ASSIGNED, '$1$2[redacted]')
    .replace(CREDENTIAL_PATH, '[path withheld]');
}

/** The text as Icathos may show it: secrets and credential paths withheld, one line, bounded. */
export function cleanSaid(raw: string): string {
  const t = redact(raw).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > MAX_CHARS ? `${t.slice(0, MAX_CHARS - 1)}…` : t;
}

// ── Reading ──────────────────────────────────────────────────────────────────

const texts = (content: unknown, kinds: readonly string[]): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && typeof b === 'object' && kinds.includes((b as { type?: unknown }).type as string) && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => (b as { text: string }).text)
    .join('\n');
};

/** The assistant text on one transcript line, or '' when it has none. Formats are defensive: unknown lines say nothing. */
export function assistantText(provider: 'claude' | 'codex', line: unknown): string {
  if (!line || typeof line !== 'object' || Array.isArray(line)) return '';
  const o = line as Record<string, unknown>;
  if (provider === 'claude') {
    if (o.type !== 'assistant' || o.isSidechain === true) return '';
    const m = o.message as Record<string, unknown> | undefined;
    if (!m || m.role !== 'assistant') return '';
    return texts(m.content, ['text']);
  }
  const p = o.payload as Record<string, unknown> | undefined;
  if (!p) return '';
  if (o.type === 'response_item' && p.type === 'message' && p.role === 'assistant') return texts(p.content, ['output_text', 'text']);
  if (o.type === 'event_msg' && p.type === 'agent_message' && typeof p.message === 'string') return p.message;
  return '';
}

/**
 * The last assistant text in the worker's own transcript, cleaned; `null` when the file isn't its
 * own transcript, can't be read, or holds no assistant text in its last TAIL_BYTES.
 */
export function readLastSaid(ref: TranscriptRef): LastSaid | null {
  const target = ownTranscript(ref);
  if (!target) return null;
  let fd: number | undefined;
  try {
    fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return null; // a regular file with one name: never a hard link to another
    const len = Math.min(stat.size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, stat.size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < stat.size) lines.shift(); // a cut-off first line
    for (let i = lines.length - 1; i >= 0; i--) {
      const s = lines[i].trim();
      if (!s) continue;
      let obj: unknown;
      try { obj = JSON.parse(s); } catch { continue; }
      const raw = assistantText(ref.provider, obj);
      if (!raw.trim()) continue;
      const text = cleanSaid(raw);
      if (!text) continue;
      const stamp = Date.parse(String((obj as { timestamp?: unknown }).timestamp ?? ''));
      return { text, at: Number.isFinite(stamp) ? stamp : Math.round(stat.mtimeMs) };
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
