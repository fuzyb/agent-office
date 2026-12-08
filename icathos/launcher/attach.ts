// Attach or spawn (the one-click launcher design, L3, section 4): before anything starts, is the office on the port
// THIS launcher's office (the one whose data folder is `<officeHome>\.agent-office`), and if so is it running?
//
//   - Nothing answers and nothing holds the port            -> SPAWN: the app starts its own backend.
//   - An office answers with the instance its run file names, the run file names this port, and its pid runs
//                                                            -> ATTACH: the app opens on it and starts no backend.
//   - Anything else answers -> REFUSE, nothing is started, and the owner is told which case it is:
//       another office (its instance doesn't match this office's run file)        'foreign'
//       an office that can't say which one it is (`{ ok: true }` only: pre-L1)    'unproven'
//       some other program speaking HTTP on the port                               'port-taken'
//   - Something holds the port but gives no health           -> wait a little (it may be about to serve), then decide
//                                                               again; still nothing -> REFUSE.
//
// The office's half (L1, src/server/office-run.ts): once it is listening it writes `<data folder>\office-run.json`,
// `{ pid, port, instance, startedAt }`, where `instance` is 16 random bytes in hex, made for this run only (never
// derived from the desktop proof or any secret), and GET /api/health answers `{ ok: true, instance }`. src/ and
// icathos/ don't import each other, so this file reads that format with its own parser: strict about what it uses
// (pid, port, instance), tolerant of anything else in the file.
//
// Why the run file and the health answer must agree: a port answer alone says "an office", not "this launcher's office".
// A run file alone may be stale (an office that crashed) or name a pid since reused. Together they say: the office
// that wrote this file into this data folder is the one serving this port now.
//
// Known limit (as the desktop proof's, icathos-owner.ts): a program running as the owner's user can read the run file
// and pretend. Nothing here is a credential; attaching only opens the app on an office the owner then signs in to.
//
// Read-only: it reads one bounded file, asks the office GET /api/health and /api/version on loopback, opens one TCP
// connection, and asks whether a pid runs (signal 0, which sends nothing). It never starts or stops anything.
import { closeSync, openSync, readSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { officeGet, versionOf, type OfficeAnswer } from './gate.js';
import { pidRuns } from './lock.js';

/** The office's run file, in its data folder (L1). */
export const OFFICE_RUN_FILE = 'office-run.json';
/** The run file is one small object; more than this isn't one. */
export const RUN_FILE_MAX_BYTES = 4096;
/** How long a port that accepts connections but gives no health is given to start serving. */
export const SERVE_WAIT_MS = 15_000;
/** How often it asks again while waiting. */
export const POLL_MS = 1000;

const INSTANCE = /^[0-9a-f]{32}$/;

/** What the launcher uses of the run file. */
export interface OfficeRun {
  pid: number;
  port: number;
  instance: string;
}

/** The run file's text as an OfficeRun, or null when it isn't one. Other keys (startedAt, anything later) are ignored. */
export function parseOfficeRun(text: string): OfficeRun | null {
  if (text.length > RUN_FILE_MAX_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { pid, port, instance } = v as Record<string, unknown>;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof instance !== 'string' || !INSTANCE.test(instance)) return null;
  return { pid, port, instance };
}

/** The instance a GET /api/health answer names: only from a 200 `{ ok: true, instance }`; else null. */
export function healthInstance(answer: OfficeAnswer): string | null {
  if (!answer || answer.status !== 200) return null;
  try {
    const v = JSON.parse(answer.body) as { ok?: unknown; instance?: unknown } | null;
    return v?.ok === true && typeof v.instance === 'string' && INSTANCE.test(v.instance) ? v.instance : null;
  } catch {
    return null;
  }
}

/**
 * What answered GET /api/health: an office that names its instance; an office that doesn't (`{ ok: true }` only: an
 * office from before L1, started by hand); something else speaking HTTP; or nothing.
 */
export type HealthKind = { kind: 'office'; instance: string } | { kind: 'office-unproven' } | { kind: 'other' } | { kind: 'none' };

export function healthKind(answer: OfficeAnswer): HealthKind {
  if (answer === null) return { kind: 'none' };
  const instance = healthInstance(answer);
  if (instance !== null) return { kind: 'office', instance };
  if (answer.status === 200) {
    try {
      if ((JSON.parse(answer.body) as { ok?: unknown } | null)?.ok === true) return { kind: 'office-unproven' };
    } catch {
      /* not JSON: not an office */
    }
  }
  return { kind: 'other' };
}

export interface AttachDeps {
  port: number;
  /** The run file's text, or null when there is none (or it can't be read). */
  readRun(): string | null;
  health(): Promise<OfficeAnswer>;
  version(): Promise<OfficeAnswer>;
  /** Whether something accepts a TCP connection on the port. */
  portTaken(): Promise<boolean>;
  pidRuns(pid: number): boolean;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export type RefuseReason = 'foreign' | 'unproven' | 'port-taken';

export type OfficeDecision =
  /** Nothing is on the port: the app starts its own backend. */
  | { kind: 'spawn' }
  /** This launcher's office is running: the app opens on it, with no backend of its own. `version`: what it runs. */
  | { kind: 'attach'; pid: number; instance: string; version: string | null }
  /** Something else is on the port: nothing is started. */
  | { kind: 'refuse'; reason: RefuseReason; message: string };

/** The owner-facing text for each refusal. It names the port, never a path, pid or instance. */
export function refusalMessage(reason: RefuseReason, port: number): string {
  switch (reason) {
    case 'foreign':
      return `Port ${port} is in use by an office that isn't your Icathos office. Nothing was started.`;
    case 'unproven':
      return `An office answers on port ${port} but can't show it's your Icathos office (it may be an older version started by hand). Close it when its workers are idle, then open Icathos again. Nothing was started.`;
    case 'port-taken':
      return `Port ${port} is in use by another program. Nothing was started.`;
  }
}

/** Decide once: spawn, attach or refuse. Waits only while a port is held but not yet serving. */
export async function decideOffice(d: AttachDeps): Promise<OfficeDecision> {
  const refuse = (reason: RefuseReason): OfficeDecision => ({ kind: 'refuse', reason, message: refusalMessage(reason, d.port) });
  const start = d.now();
  for (;;) {
    const h = healthKind(await d.health());
    if (h.kind === 'office-unproven') return refuse('unproven');
    if (h.kind === 'other') return refuse('port-taken');
    if (h.kind === 'office') {
      // Read the run file only now, after the answer: an office that has just started has written it by the time it
      // serves (it writes it once listening), and an older file can't vouch for a newer answer.
      const text = d.readRun();
      const run = text === null ? null : parseOfficeRun(text);
      if (run && run.port === d.port && run.instance === h.instance && d.pidRuns(run.pid)) {
        return { kind: 'attach', pid: run.pid, instance: h.instance, version: versionOf(await d.version()) };
      }
      return refuse('foreign');
    }
    if (!(await d.portTaken())) return { kind: 'spawn' };
    if (d.now() - start >= SERVE_WAIT_MS) return refuse('port-taken');
    await d.sleep(POLL_MS);
  }
}

/** Read at most RUN_FILE_MAX_BYTES + 1 of a file (so an oversized one is seen as such), or null. */
export function readBounded(file: string): string | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(RUN_FILE_MAX_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Whether something accepts a TCP connection on 127.0.0.1:port within `timeoutMs`. Sends nothing; closes at once. */
export function tcpTaken(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** The real probes for one office: its data folder and port. */
export function nodeAttachDeps(dataDir: string, port: number): AttachDeps {
  return {
    port,
    readRun: () => readBounded(path.join(dataDir, OFFICE_RUN_FILE)),
    health: () => officeGet(port, '/api/health'),
    version: () => officeGet(port, '/api/version'),
    portTaken: () => tcpTaken(port),
    pidRuns,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}
