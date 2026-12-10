// The shell's private parent channel and bounded local files. No Electron or renderer access.
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, writeSync } from 'node:fs';
import { Socket } from 'node:net';
import path from 'node:path';
import type { Readable } from 'node:stream';

export function backendPidLine(pid: number | undefined): string | null {
  return Number.isSafeInteger(pid) && pid! > 0 && pid! <= 9_999_999_999 ? `ICATHOS_BACKEND_PID ${pid}` : null;
}

export type LifecycleCommand = 'ICATHOS_FOCUS' | 'ICATHOS_QUIT_FOR_UPDATE';
/** Buffer bytes, not decoded characters. Oversized frames are discarded through their newline. */
export function createLifecycleInput(accept: (command: LifecycleCommand) => void): (chunk: Buffer) => void {
  let bytes: number[] = [];
  let overflow = false;
  return (chunk) => {
    for (const byte of chunk) {
      if (byte === 10) {
        if (!overflow) {
          if (bytes.at(-1) === 13) bytes.pop();
          const line = Buffer.from(bytes).toString('utf8');
          if (line === 'ICATHOS_FOCUS' || line === 'ICATHOS_QUIT_FOR_UPDATE') accept(line);
        }
        bytes = [];
        overflow = false;
      } else if (!overflow) {
        if (bytes.length === 64) { bytes = []; overflow = true; }
        else bytes.push(byte);
      }
    }
  };
}

/**
 * The launcher's private channel: the shell's fd 0, read as a stream. Electron's main process on Windows doesn't give
 * fd 0 to `process.stdin`: there it is a placeholder stream with no fd that ends at once, so no line ever arrived
 * (focus and quit-for-update alike). Then fd 0 is opened as a pipe socket of its own, which reads the launcher's lines
 * and doesn't hold the app open when it quits. Null when there is no channel (a terminal, or fd 0 isn't a pipe).
 */
export function openLifecycleInput(
  stdin: Readable & { isTTY?: boolean; fd?: number },
  openFd0: () => Readable = () => new Socket({ fd: 0, readable: true, writable: false }),
): Readable | null {
  if (stdin.isTTY) return null;
  if (typeof stdin.fd === 'number') return stdin.destroyed || stdin.readableEnded ? null : stdin;
  try { return openFd0(); } catch { return null; }
}

// Copied from launcher/process.ts: the shell bundle must not import launcher code.
const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\b(Bearer|Basic)\s+(?=[A-Za-z._~+/=-]*[0-9+/=])[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|claim)[A-Za-z0-9_]*)(["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, '$1$2[redacted]'],
];
export function redact(text: string): string {
  let out = text;
  for (const [re, by] of SECRETS) out = out.replace(re, by);
  return out.replace(/[A-Za-z0-9_-]{40,}/g, (m) => /^[0-9a-f]{40}$/.test(m) ? m : '[redacted]');
}

/** Refuse symlinks/non-regular files before opening, then check the opened identity too. */
function regularRead(file: string): number {
  const before = lstatSync(file);
  if (!before.isFile()) throw new Error('not regular');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  const after = fstatSync(fd);
  if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino) {
    closeSync(fd);
    throw new Error('changed file');
  }
  return fd;
}

export function consumeBanner(home: string, show: (banner: { text: string; at: string }) => void = () => {}): { text: string; at: string } | null {
  let fd: number | undefined;
  try {
    const file = path.join(home, 'banner.json');
    fd = regularRead(file);
    if (fstatSync(fd).size > 2048) return null;
    const buf = Buffer.alloc(2049);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n > 2048) return null;
    const value: unknown = JSON.parse(buf.subarray(0, n).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const b = value as Record<string, unknown>;
    if (Object.keys(b).sort().join(',') !== 'at,text' || typeof b.text !== 'string' || !b.text.trim() ||
        typeof b.at !== 'string' || !Number.isFinite(Date.parse(b.at))) return null;
    closeSync(fd); fd = undefined;
    show({ text: b.text, at: b.at });
    renameSync(file, path.join(home, 'banner.consumed.json'));
    return { text: b.text, at: b.at };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export const LOG_BYTES = 1024 * 1024;
const LINE_BYTES = 16 * 1024;
/** One serialized writer shared by independent stdout/stderr line framers. Fail closed on file errors. */
export function createOfficeLog(home: string, limit = LOG_BYTES): { stream(): { write(chunk: Buffer): void; end(): void } } {
  const dir = path.join(home, 'logs');
  const file = path.join(dir, 'office.log');
  let failed = false;
  const append = (line: string) => {
    if (failed) return;
    let fd: number | undefined;
    try {
      mkdirSync(dir, { recursive: true });
      if (!lstatSync(dir).isDirectory()) throw new Error('not a directory');
      try { if (!lstatSync(file).isFile()) throw new Error('not regular'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      const data = Buffer.from(`${redact(line)}\n`);
      if (data.length > limit) return;
      fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
      if (!fstatSync(fd).isFile()) throw new Error('not regular');
      if (fstatSync(fd).size + data.length > limit) {
        closeSync(fd); fd = undefined;
        renameSync(file, `${file}.1`);
        fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      }
      writeSync(fd, data);
    } catch { failed = true; /* never print backend data or filesystem errors */ }
    finally { if (fd !== undefined) closeSync(fd); }
  };
  return { stream() {
    let bytes: number[] = [];
    let overflow = false;
    let privateKey = false;
    const flush = () => {
      if (overflow) { privateKey = true; } // an unseen key marker may have occurred: suppress this stream thereafter
      else {
        const line = Buffer.from(bytes).toString('utf8');
        if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) privateKey = true;
        if (!privateKey) append(line);
        if (/-----END [A-Z ]*PRIVATE KEY-----/.test(line)) { privateKey = false; append('[redacted]'); }
      }
      bytes = []; overflow = false;
    };
    return {
      write(chunk) {
        for (const byte of chunk) {
          if (byte === 10) flush();
          else if (!overflow) {
            if (bytes.length === LINE_BYTES) { bytes = []; overflow = true; }
            else bytes.push(byte);
          }
        }
      },
      end() { if (bytes.length || overflow) flush(); },
    };
  } };
}
