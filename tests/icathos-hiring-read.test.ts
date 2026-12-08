// GET /api/icathos/hiring (terminals and hiring, PR-B): what Icathos's Hire sheet offers, the named owner's only.
// A stand-in office whose floors carry planted paths, a repository, a remote and an email: none may come out.

import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import { handleHiring, hiringRoutes, HIRING_PATH, type HiringCtx, type HiringFloor } from '../src/server/http/routes/icathos-hiring.js';
import { routes } from '../src/server/http/routes/index.js';
import { SEATS, deskBuilt } from '../src/shared/layout.js';
import { AGENT_EFFORTS, CLAUDE_MODELS } from '../src/shared/providers.js';
import { WORKER_ROLES } from '../src/shared/worker-identity.js';
import type { OwnerState } from '../src/server/accounts.js';

const OWNER = 'owner-acct';
const PLANTED = ['F:\\Users\\sky\\secret-project', '/home/sky/secret-project', 'fuzyb/private-repo', 'git@github.com:fuzyb/private-repo.git', 'sky@example.com', 'ghp_' + 'A'.repeat(36)];

type Floor = HiringFloor & Record<string, unknown>;
function office(opts: { owner?: OwnerState; claudeReady?: boolean; limit?: number } = {}) {
  let reads = 0;
  const occupied = new Set([SEATS[0].id]);
  const floors: Floor[] = [
    {
      id: 'icathos', def: { name: 'Icathos', repo: PLANTED[2], dir: PLANTED[0] } as never, dir: PLANTED[1],
      project: { agentProviders: ['claude', 'codex'], branch: 'main', remote: PLANTED[3], dir: PLANTED[0], agentCmd: PLANTED[5] } as never,
      plan: { wing: 0 }, workers: { deskOccupied: (id) => occupied.has(id), officeDefault: { provider: 'codex' } },
      createdBy: PLANTED[4],
    },
    { id: 'notes', def: { name: 'Notes' }, project: { agentProviders: ['claude'] }, plan: { wing: 0 }, workers: { deskOccupied: () => true, officeDefault: { provider: 'claude' } } },
  ];
  const ctx: HiringCtx = {
    accounts: { owner: opts.owner ?? { kind: 'named', id: OWNER } },
    floors: { values: () => { reads++; return floors; } },
    signins: { claudeReady: () => opts.claudeReady ?? true },
    machine: { state: () => ({ workers: 3, limit: opts.limit, memTotal: 1 } as never) },
  };
  return { ctx, reads: () => reads };
}

function call(ctx: HiringCtx, account: string | null, over: { method?: string; url?: string; headers?: Record<string, string> } = {}) {
  const out = { status: 0, headers: {} as Record<string, string>, text: '' };
  const res = { writeHead: (s: number, h: Record<string, string>) => { out.status = s; out.headers = h; }, end: (t: string) => { out.text = t; } } as unknown as http.ServerResponse;
  const req = { method: over.method ?? 'GET', url: over.url ?? HIRING_PATH, headers: over.headers ?? {} } as http.IncomingMessage;
  handleHiring(ctx, { req, res, url: new URL(`http://x${HIRING_PATH}`), path: HIRING_PATH, session: (account ? { account: { id: account, name: 'Sky' } } : {}) as never });
  return { ...out, json: out.text ? JSON.parse(out.text) : undefined };
}

test('registered once, signed-in only, matching every method so nothing else answers it', () => {
  assert.ok(routes.includes(hiringRoutes.read));
  assert.equal(hiringRoutes.read.auth, 'session');
  assert.equal((hiringRoutes.read as { method?: string }).method, undefined);
});

test('the owner reads each floor, its free seats and providers, the worker count and limit, the sign-in state and the roles', () => {
  const o = office({ limit: 8 });
  const r = call(o.ctx, OWNER);
  assert.equal(r.status, 200);
  assert.equal(r.headers['cache-control'], 'no-store');
  const built = SEATS.filter((d) => deskBuilt(d, 0)).length;
  assert.deepEqual(r.json.floors.map((f: { id: string; name: string; worktreeDefault: boolean; seatsFree: number }) => [f.id, f.name, f.worktreeDefault, f.seatsFree]), [['icathos', 'Icathos', true, built - 1], ['notes', 'Notes', false, 0]]);
  const [claude, codex] = r.json.floors[0].providers;
  assert.deepEqual([claude.id, claude.label, claude.isDefault, claude.efforts], ['claude', 'Claude Code', false, [...AGENT_EFFORTS]]);
  assert.deepEqual(claude.models.map((m: { id: string }) => m.id), [...CLAUDE_MODELS]);
  assert.deepEqual([codex.id, codex.isDefault], ['codex', true]);
  assert.deepEqual(r.json.workers, { active: 3, limit: 8 });
  assert.equal(r.json.claudeSignIn, 'ready');
  assert.deepEqual(r.json.roles, WORKER_ROLES.map((x) => ({ id: x.id, label: x.label })));
  assert.deepEqual(Object.keys(r.json).sort(), ['claudeSignIn', 'floors', 'roles', 'workers']);
  assert.deepEqual(call(office({ claudeReady: false }).ctx, OWNER).json.claudeSignIn, 'needed');
  assert.deepEqual(call(office().ctx, OWNER).json.workers, { active: 3, limit: null }, 'no limit set: null, never a made-up number');
});

test('no path, repository, remote, email, token or other office detail comes out', () => {
  const r = call(office().ctx, OWNER);
  for (const planted of PLANTED) assert.equal(r.text.includes(planted), false, planted);
  assert.doesNotMatch(r.text, /secret-project|private-repo|@example|ghp_|memTotal|"dir"|"repo"|"remote"|agentCmd|createdBy/);
  const floorKeys = [...new Set(r.json.floors.flatMap((f: object) => Object.keys(f)))].sort();
  assert.deepEqual(floorKeys, ['id', 'name', 'providers', 'seatsFree', 'worktreeDefault']);
});

test('no owner, a revoked owner, the shared password and other accounts read nothing', () => {
  for (const [owner, account] of [[{ kind: 'none' }, OWNER], [{ kind: 'missing', id: OWNER }, OWNER], [{ kind: 'named', id: OWNER }, null], [{ kind: 'named', id: OWNER }, 'someone']] as [OwnerState, string | null][]) {
    const o = office({ owner });
    const r = call(o.ctx, account);
    assert.equal(r.status, 403, `${owner.kind} as ${account}`);
    assert.equal(o.reads(), 0);
    assert.equal(r.headers['cache-control'], 'no-store');
  }
});

test('the exact URL only: GET, no query (not even an empty one), no other spelling, no body', () => {
  for (const over of [{ method: 'POST' }, { method: 'HEAD' }, { method: 'DELETE' }, { url: `${HIRING_PATH}?` }, { url: `${HIRING_PATH}?floor=icathos` }, { url: '/api/icathos/%68iring' }, { url: `${HIRING_PATH}/` }, { headers: { 'content-length': '2' } }, { headers: { 'transfer-encoding': 'chunked' } }]) {
    const o = office();
    const r = call(o.ctx, OWNER, over);
    assert.ok([400, 405].includes(r.status), JSON.stringify(over));
    assert.equal(o.reads(), 0);
  }
});
