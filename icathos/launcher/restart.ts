// Icathos's Update & Restart, L6: the restart request (the one-click launcher design, section 7).
//
// When an update is staged, built and tested, and the moment has come (no worker mid-turn, or the owner said "now"),
// the office's update process writes `<launcher home>\restart-request.json`. The resident launcher (L8) reads it,
// judges it against the update record and main's tip, and only then quits the app and switches the release.
//
// The file says only which release, when, who asked, and a random id: no path, no secret. Because any program
// running as the owner's user could write it, the launcher never trusts it on its own: `judgeRestartRequest` asks the
// record and the cache whether that release is exactly the one that was just built and tested from main's tip. The
// worst a forged request can do is restart into the already-built, already-tested tip of main.
//
// Pure, apart from the three small file helpers, which write atomically and never follow anything but a regular file.
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { isSha, type Current, type UpdateRecord } from './release.js';

/** The request's file name, in the launcher home. */
export const RESTART_REQUEST_FILE = 'restart-request.json';
/** A request older than this is stale: whatever it was for, it's not this moment's. */
export const REQUEST_MAX_AGE_MS = 10 * 60_000;
/** How far in the future a request's time may be (clock skew between the office and the launcher): none to speak of. */
export const REQUEST_FUTURE_MS = 60_000;
/** The step the update record names for the build and self-test that passed (release.ts prepareUpdate). */
export const BUILT_STEP = 'build-and-test';
const MAX_BYTES = 2048;
const ID = /^[0-9a-f]{32}$/;
const KEYS = ['sha', 'at', 'by', 'id'];

export interface RestartRequest {
  /** The release to restart into: a full commit SHA. */
  sha: string;
  /** When it was asked for (ISO 8601). */
  at: string;
  /** Who asked: the owner's account name, as the record names people. */
  by: string;
  /** A random id, so the launcher removes only the request it judged. */
  id: string;
}

/** Where the request is in a launcher home. */
export const restartRequestFile = (home: string) => path.join(home, RESTART_REQUEST_FILE);

/** The request from the file's text, or null when it isn't exactly one. */
export function parseRestartRequest(text: string): RestartRequest | null {
  if (text.length > MAX_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(o, k))) return null;
  if (!isSha(o.sha) || typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at)) || o.at.length > 40) return null;
  if (typeof o.by !== 'string' || o.by.length === 0 || o.by.length > 60 || /[\u0000-\u001f\u007f]/.test(o.by)) return null;
  if (typeof o.id !== 'string' || !ID.test(o.id)) return null;
  return { sha: o.sha, at: o.at, by: o.by, id: o.id };
}

/** Write the request atomically (an exclusive temp file, then a rename over any older one). Returns what was written. */
export function writeRestartRequest(home: string, r: { sha: string; by: string }, now: () => number = Date.now): RestartRequest {
  if (!isSha(r.sha)) throw new Error('A restart request names a release by its full commit SHA.');
  const req: RestartRequest = { sha: r.sha, at: new Date(now()).toISOString(), by: r.by.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 60) || 'owner', id: randomBytes(16).toString('hex') };
  const file = restartRequestFile(home);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(req)}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return req;
}

/** The request in a launcher home, or null when there is none, or it isn't a small regular file holding exactly one. */
export function readRestartRequest(home: string): RestartRequest | null {
  const file = restartRequestFile(home);
  try {
    const s = lstatSync(file);
    if (!s.isFile() || s.size > MAX_BYTES) return null;
    return parseRestartRequest(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Remove the request, only if it is still the one with this id (a newer request is left for its own judging). */
export function removeRestartRequest(home: string, id: string): void {
  if (readRestartRequest(home)?.id !== id) return;
  try {
    unlinkSync(restartRequestFile(home));
  } catch {
    /* gone already */
  }
}

/** What a request is judged against: all of it read fresh by the launcher, never taken from the request. */
export interface RequestFacts {
  now: number;
  /** current.json now. */
  current: Current | null;
  /** The update record (updates.jsonl). */
  records: readonly UpdateRecord[];
  /** The cache clone's main tip now (null when it can't be read). */
  tip: string | null;
  /** Releases that rolled back: never restarted into. */
  rolledBack: ReadonlySet<string>;
  /** Whether releases\<sha>\ is there. */
  releaseExists(sha: string): boolean;
}

export type RequestVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Whether the launcher may act on this request: a fresh request for main's tip, which isn't the running release, has
 * not rolled back, is staged, and whose build and self-test passed in the record after the running release was
 * switched to. Every reason names no path and no secret.
 */
export function judgeRestartRequest(r: RestartRequest, f: RequestFacts): RequestVerdict {
  const no = (reason: string): RequestVerdict => ({ ok: false, reason });
  const at = Date.parse(r.at);
  if (!Number.isFinite(at) || at > f.now + REQUEST_FUTURE_MS) return no('the request is dated in the future');
  if (f.now - at > REQUEST_MAX_AGE_MS) return no('the request is too old');
  if (f.current?.sha === r.sha) return no('that version is already running');
  if (f.tip === null) return no("main's latest commit couldn't be read");
  if (r.sha !== f.tip) return no("it isn't main's latest commit");
  if (f.rolledBack.has(r.sha)) return no('that version rolled back before');
  if (!f.releaseExists(r.sha)) return no("that version isn't staged");
  const since = f.current ? Date.parse(f.current.at) : Number.NEGATIVE_INFINITY;
  const built = f.records.some((rec) => rec.step === BUILT_STEP && rec.result === 'ok' && rec.to === r.sha && Date.parse(rec.at) >= since);
  if (!built) return no("that version's build and self-test haven't passed");
  return { ok: true };
}
