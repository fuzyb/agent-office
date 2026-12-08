// Office identity for the Icathos one-click launcher (L1; docs/icathos-office-run.md): the run file written once
// the office listens, the random `instance` on the public /api/health, and the desktop proof file written only
// after listen, so a second office on the same data folder and port leaves the running office's files alone.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/server/config.js';
import { startServer } from '../src/server/server.js';
import { createDesktopProof, DESKTOP_PROOF_FILE, withDesktopProofHeld } from '../src/server/desktop-proof.js';
import { OFFICE_RUN_FILE, officeInstance, officeRun } from '../src/server/office-run.js';

const HEX32 = /^[0-9a-f]{32}$/;
const root = path.join(import.meta.dirname, '..');
let tmp = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Swallows what a test expects to be logged, and hands it back. */
function quietly<T>(run: () => T): { value: T; logged: string[] } {
  const logged: string[] = [];
  const err = console.error;
  console.error = (...m: unknown[]) => void logged.push(m.map(String).join(' '));
  try {
    return { value: run(), logged };
  } finally {
    console.error = err;
  }
}

before(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'ao-office-run-'));
  for (const k of Object.keys(process.env)) if (k.startsWith('AGENT_OFFICE_')) delete process.env[k];
});
after(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

// ── The run file on its own ─────────────────────────────────────────────────────

test('the run file: exactly pid, port, instance and startedAt, one line, written once, nothing left beside it', () => {
  const dir = mkdtempSync(path.join(tmp, 'unit-'));
  const ctx = {};
  const at = new Date('2026-12-08T10:00:00.000Z');
  const run = officeRun(ctx, dir, 4321, () => at);
  assert.match(run.instance, HEX32);
  assert.equal(officeInstance(ctx), run.instance, 'the health route answers the same id');
  assert.equal(existsSync(path.join(dir, OFFICE_RUN_FILE)), false, 'nothing is written before publish');

  assert.equal(run.publish(4610), true);
  const text = readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8');
  assert.equal(text, `{"pid":4321,"port":4610,"instance":"${run.instance}","startedAt":"2026-12-08T10:00:00.000Z"}\n`);
  assert.deepEqual(Object.keys(JSON.parse(text)), ['pid', 'port', 'instance', 'startedAt']);
  assert.equal(run.publish(9999), true, 'a second publish does nothing');
  assert.equal(readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8'), text);
  assert.deepEqual(readdirSync(dir), [OFFICE_RUN_FILE], 'no temporary file is left');

  run.remove();
  assert.deepEqual(readdirSync(dir), []);
});

test('each run gets its own random instance; a bare ctx has none', () => {
  const dir = mkdtempSync(path.join(tmp, 'ids-'));
  const ids = new Set(Array.from({ length: 50 }, () => officeRun({}, dir).instance));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, HEX32);
  assert.equal(officeInstance({}), undefined);
});

test("remove leaves a run file that isn't this run's, and one never written", () => {
  const dir = mkdtempSync(path.join(tmp, 'other-'));
  const mine = officeRun({}, dir);
  mine.publish(4610);
  const next = officeRun({}, dir);
  next.publish(4610);
  const theirs = readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8');
  mine.remove();
  assert.equal(readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8'), theirs, "another run's file stays");
  officeRun({}, dir).remove();
  assert.equal(readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8'), theirs, 'a run that never published removes nothing');
  writeFileSync(path.join(dir, OFFICE_RUN_FILE), 'not json');
  next.remove();
  assert.equal(readFileSync(path.join(dir, OFFICE_RUN_FILE), 'utf8'), 'not json', 'an unreadable file is left alone');
});

test("a data folder that can't be written: logged without the id, publish answers false, nothing thrown", () => {
  const run = officeRun({}, path.join(tmp, 'no', 'such', 'folder'));
  const { value, logged } = quietly(() => run.publish(4610));
  assert.equal(value, false);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /couldn't write office-run\.json \(ENOENT\)/);
  assert.equal(logged[0].includes(run.instance), false);
  run.remove();
});

// ── The desktop proof, held until listen ──────────────────────────────────────────

test('a held proof stays in memory, matches nothing, and is written only by publish', () => {
  const dir = mkdtempSync(path.join(tmp, 'held-'));
  const proof = withDesktopProofHeld(dir, () => createDesktopProof(dir));
  assert.equal(existsSync(proof.file), false, 'nothing on disk while held');
  assert.equal(proof.matches(''), false);
  assert.equal(proof.publish(), true);
  const key = readFileSync(proof.file, 'utf8');
  assert.equal(proof.matches(key), true);
  assert.equal(proof.publish(), true, 'a second publish does nothing');
  assert.equal(readFileSync(proof.file, 'utf8'), key);
  // Outside the hold (and after a hold that threw), a proof is written at once, as before.
  assert.throws(() => withDesktopProofHeld(dir, () => { throw new Error('createCore failed'); }), /createCore failed/);
  const now = createDesktopProof(dir);
  assert.notEqual(readFileSync(now.file, 'utf8'), key);
  assert.equal(now.matches(readFileSync(now.file, 'utf8')), true);
  // A held proof that can't be written still matches nothing.
  const broken = withDesktopProofHeld(path.join(dir, 'gone'), () => createDesktopProof(path.join(dir, 'gone')));
  const { value } = quietly(() => broken.publish());
  assert.equal(value, false);
  assert.equal(broken.matches(''), false);
});

// ── A real office ──────────────────────────────────────────────────────────────────

let home = '';
let port = 0;
let publicDir = '';
let agent = '';
const argsFor = (p: number) => ['--home', home, '--projects', path.join(tmp, 'projects'), '--host', '127.0.0.1', '--port', String(p), '--password', 'pw-for-tests', '--no-open', '--weather', 'clear', '--agent', agent];

before(async () => {
  home = path.join(tmp, 'home');
  publicDir = path.join(tmp, 'public');
  const bin = path.join(tmp, 'bin');
  for (const d of [home, publicDir, path.join(publicDir, 'assets'), bin, path.join(tmp, 'projects')]) mkdirSync(d, { recursive: true });
  for (const page of ['index', 'login', 'claim', 'join', 'lite']) writeFileSync(path.join(publicDir, `${page}.html`), `<!doctype html><title>${page}</title>`);
  // A stand-in for Claude Code, so reading the plan's limits never runs the real one.
  agent = path.join(bin, 'claude');
  writeFileSync(agent, '#!/bin/sh\nexit 0\n');
  chmodSync(agent, 0o755);
  port = await freePort();
});

/** Starts a second office on the same home and port in its own process, as a repeat click would, and reports how it failed. */
function secondOffice(): Promise<string> {
  const script = path.join(tmp, 'second-office.mjs');
  writeFileSync(script, [
    `import { loadConfig } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/server/config.ts')).href)};`,
    `import { startServer } from ${JSON.stringify(pathToFileURL(path.join(root, 'src/server/server.ts')).href)};`,
    `try { await startServer(loadConfig(${JSON.stringify(argsFor(port))}), { publicDir: ${JSON.stringify(publicDir)} }); console.log('STARTED'); }`,
    `catch (e) { console.log('FAILED ' + (e.code ?? e.message)); }`,
    'process.exit(0);',
  ].join('\n'));
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['--import', 'tsx', script], { cwd: root, env: { ...process.env }, timeout: 60_000 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.trim().split('\n').filter((l) => /^(STARTED|FAILED)/.test(l)).join('\n'));
    });
  });
}

test('a real office: run file after listen, the same instance on /api/health, a second office on the port changes nothing, shutdown removes the file', async () => {
  const office = await startServer(loadConfig(argsFor(port)), { publicDir });
  let closed = false;
  try {
    const dataDir = path.join(home, '.agent-office');
    const runFile = path.join(dataDir, OFFICE_RUN_FILE);
    const proofFile = path.join(dataDir, DESKTOP_PROOF_FILE);
    const run = JSON.parse(readFileSync(runFile, 'utf8'));
    assert.deepEqual(Object.keys(run), ['pid', 'port', 'instance', 'startedAt']);
    assert.equal(run.pid, process.pid);
    assert.equal(run.port, port);
    assert.match(run.instance, HEX32);
    assert.ok(!Number.isNaN(Date.parse(run.startedAt)));

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.deepEqual(body, { ok: true, instance: run.instance }, 'one more field, and nothing else');
    // Not the proof, in any form.
    const key = readFileSync(proofFile, 'utf8');
    assert.equal(key.includes(run.instance) || run.instance.includes(key), false);

    const before = { proof: readFileSync(proofFile), run: readFileSync(runFile) };
    assert.equal(await secondOffice(), 'FAILED EADDRINUSE');
    assert.ok(readFileSync(proofFile).equals(before.proof), 'desktop-proof.key is byte-identical');
    assert.ok(readFileSync(runFile).equals(before.run), 'office-run.json is byte-identical');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).instance, run.instance);

    office.shutdown();
    closed = true;
    assert.equal(existsSync(runFile), false, 'a clean shutdown removes the run file');

    // The next start on the same home is a new run, with a new id.
    const nextPort = await freePort();
    const next = await startServer(loadConfig(argsFor(nextPort)), { publicDir });
    try {
      const again = JSON.parse(readFileSync(runFile, 'utf8'));
      assert.match(again.instance, HEX32);
      assert.notEqual(again.instance, run.instance);
      assert.equal(again.port, nextPort);
    } finally {
      next.shutdown();
    }
  } finally {
    if (!closed) office.shutdown();
  }
});
