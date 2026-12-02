// The deploy process (decision K, fuzyb/ai-operations-hq#26 7351812539): the office's owner route forks this file
// (src/server/icathos-deploy.ts) for one owner click on Deploy, after every check of the route's own has passed. It
// runs `deploy()` (runner.ts) or `rollback()` (rollback.ts) once, sends the result back, and exits. Owned by the Backend desk.
//
// - **The click arrives once, over IPC** (`DeployStartMessage`): never argv, the environment or a file. The database
//   password, when migrations wait, becomes a `DeployPassword` at once and the message's copy is cleared.
// - **The owner rule is asked afresh before every change** (`recheckFor`, the runner's `recheck()`), synchronously,
//   from this machine's own state, never from anything cached:
//   - the IPC channel to the office is still open (a stopped or restarted office fails it);
//   - the office's accounts file, read again (`Accounts.owner`), passes the route's own `ownerGate` for the account
//     that clicked: still the named owner, not revoked, not changed;
//   - the request came over the office's own machine's network (its facts are fixed once it arrived), and the desktop
//     proof file still holds the key the request presented (a restarted office writes a new one).
// - **The machine-local settings** come from one file per site, `<office data folder>/sites/<site>.json`, outside
//   the repository (`loadSettings`). It holds no secret: exactly `repoPath`, `stateFile`, `cloudflareAccountId` and
//   optionally `database` (`ref`, `pooler`, `caFile`), and any other key (a password, a token) is refused. The run
//   record and the lock live beside it (`<site>.jsonl`, `<site>.lock`).
// - Nothing is printed: no click, setting, password or result. The run record is the runner's.

import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Accounts, type OwnerState } from '../../src/server/accounts.js';
import { ownerGate } from '../../src/server/http/routes/icathos-owner.js';
import { rollback, rollbackConfirmOk, type RollbackResult } from './rollback.js';
import { GALEXII } from './recipes/galexii.js';
import type { SiteRecipe } from './recipes/recipe.js';
import { deploy, DeployPassword, parseRunnerLocal, type DeployResult, type RunnerDeps, type RunnerLocal } from './runner.js';

/** The sites a deploy can name: the reviewed recipes. */
export const RECIPES: Readonly<Record<string, SiteRecipe>> = { [GALEXII.id]: GALEXII };

/** The settings file's folder under the office's data folder, and the most a settings file may hold. */
export const SITES_DIR = 'sites';
export const SETTINGS_MAX = 8 * 1024;
const SETTINGS_KEYS = ['repoPath', 'stateFile', 'cloudflareAccountId', 'database'];
const DATABASE_KEYS = ['ref', 'pooler', 'caFile'];
const PROOF_FILE = 'desktop-proof.key';

/** Where a site's machine-local settings live. */
export function settingsFile(dataDir: string, siteId: string): string {
  return join(dataDir, SITES_DIR, `${siteId}.json`);
}

const inside = (dir: string, p: string) => {
  const r = relative(resolve(dir), resolve(p));
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A site's settings, checked: the file is outside the app's own folder (the repository), a small regular file of
 * JSON with only the known keys, and the values in the runner's shapes. Either the settings or why not.
 */
export function loadSettings(dataDir: string, appRoot: string, siteId: string, read: (p: string) => string = readSmall): { local: RunnerLocal } | { error: string } {
  const file = settingsFile(dataDir, siteId);
  if (inside(appRoot, file)) return { error: `The site settings must live outside the app's own folder, and ${siteId}.json is inside it. Nothing was deployed.` };
  let v: unknown;
  try {
    v = JSON.parse(read(file));
  } catch {
    return { error: `This PC has no readable settings for ${siteId} (${SITES_DIR}/${siteId}.json in the office's data folder). Nothing was deployed.` };
  }
  if (!isObj(v) || !Object.keys(v).every((k) => SETTINGS_KEYS.includes(k))) return { error: `${siteId}.json may hold only ${SETTINGS_KEYS.join(', ')}: no password, token or anything else. Nothing was deployed.` };
  if (v.database !== undefined && v.database !== null && (!isObj(v.database) || !Object.keys(v.database).every((k) => DATABASE_KEYS.includes(k)))) {
    return { error: `${siteId}.json's database may hold only ${DATABASE_KEYS.join(', ')}: never the password, which is typed per deploy. Nothing was deployed.` };
  }
  const local = parseRunnerLocal({ ...v, recordDir: join(dataDir, SITES_DIR) });
  return local ? { local } : { error: `${siteId}.json isn't usable (full paths, a 32-hex account id). Nothing was deployed.` };
}

function readSmall(p: string): string {
  const s = statSync(p);
  if (!s.isFile() || s.size > SETTINGS_MAX) throw new Error('not a small file');
  return readFileSync(p, 'utf8');
}

/** The proof file's key now; `null` when it can't be read. */
export function proofNow(dataDir: string): string | null {
  try {
    const p = join(dataDir, PROOF_FILE);
    const s = statSync(p);
    if (!s.isFile() || s.size > 1024) return null;
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
/** Constant time, as desktop-proof.ts `matches`. */
export function sameKey(now: string | null, presented: string): boolean {
  return now !== null && now.length > 0 && presented.length > 0 && timingSafeEqual(digest(now), digest(presented));
}

export interface RecheckInputs {
  byId: string;
  network: boolean;
  proof: string;
  connected(): boolean;
  owner(): OwnerState;
  proofNow(): string | null;
}

/** The runner's `recheck()`: the owner route's rule, asked afresh, synchronously. */
export function recheckFor(i: RecheckInputs, command: 'site.deploy' | 'site.rollback' = 'site.deploy'): () => { code: string; message: string } | null {
  return () => {
    if (!i.connected()) return { code: 'office-gone', message: 'The office this deploy came from has stopped, so the run stops here.' };
    const no = ownerGate(command, i.owner(), i.byId, i.network && sameKey(i.proofNow(), i.proof));
    return no ? { code: no.code, message: no.message } : null;
  };
}

/** The start message, checked; `null` for anything else. */
export interface StartMessage {
  siteId: string;
  scope: 'all' | 'web';
  commit: string;
  confirm: string;
  by: { id: string; name: string };
  migrationsConfirmed: boolean;
  network: boolean;
  proof: string;
  dataDir: string;
  appRoot: string;
  password: string | null;
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export function parseStart(m: unknown): StartMessage | null {
  if (!isObj(m) || m.t !== 'start') return null;
  if (!text(m.siteId, 63) || (m.scope !== 'all' && m.scope !== 'web') || !text(m.commit, 40) || !text(m.confirm, 120)) return null;
  if (!isObj(m.by) || !text(m.by.id, 200) || !text(m.by.name, 200)) return null;
  if (typeof m.migrationsConfirmed !== 'boolean' || typeof m.network !== 'boolean' || typeof m.proof !== 'string' || m.proof.length > 1024) return null;
  if (!text(m.dataDir, 400) || !isAbsolute(m.dataDir) || !text(m.appRoot, 400) || !isAbsolute(m.appRoot)) return null;
  if (m.password !== null && typeof m.password !== 'string') return null;
  return {
    siteId: m.siteId, scope: m.scope, commit: m.commit, confirm: m.confirm, by: { id: m.by.id, name: m.by.name },
    migrationsConfirmed: m.migrationsConfirmed, network: m.network, proof: m.proof, dataDir: m.dataDir, appRoot: m.appRoot, password: m.password as string | null,
  };
}

const refused = (message: string): Pick<DeployResult, 'ok' | 'code' | 'message'> & Partial<DeployResult> => ({ ok: false, code: 'refused', message });

export interface ChildDeps {
  recipes: Readonly<Record<string, SiteRecipe>>;
  run: typeof deploy;
  rollback?: typeof rollback;
  runnerDeps(): RunnerDeps;
  connected(): boolean;
  owner(dataDir: string): () => OwnerState;
  proofNow(dataDir: string): string | null;
  read?: (p: string) => string;
}

/**
 * One start message to one result. The message's password is moved into a `DeployPassword` and cleared from the
 * message first, whatever happens next; the runner drops it when the run ends.
 */
export async function handleStart(raw: unknown, deps: ChildDeps): Promise<Partial<DeployResult> & Pick<DeployResult, 'ok' | 'code' | 'message'>> {
  let password: DeployPassword | null = null;
  try {
    if (isObj(raw) && typeof raw.password === 'string') {
      try {
        password = new DeployPassword(raw.password);
      } catch {
        password = null;
      }
    }
    if (isObj(raw)) raw.password = null;
    const m = parseStart(raw);
    if (!m) return refused("The deploy process didn't get a readable click. Nothing was deployed.");
    const recipe = Object.hasOwn(deps.recipes, m.siteId) ? deps.recipes[m.siteId] : undefined;
    if (!recipe) return refused(`There's no recipe for ${m.siteId}. Nothing was deployed.`);
    const settings = loadSettings(m.dataDir, m.appRoot, m.siteId, deps.read);
    if ('error' in settings) return refused(settings.error);
    const recheck = recheckFor({ byId: m.by.id, network: m.network, proof: m.proof, connected: deps.connected, owner: deps.owner(m.dataDir), proofNow: () => deps.proofNow(m.dataDir) });
    const migrations = m.migrationsConfirmed && password ? { confirmed: true, password } : null;
    if (!migrations) password?.drop();
    return await deps.run(recipe, settings.local, { siteId: m.siteId, scope: m.scope, commit: m.commit, confirm: m.confirm, by: m.by, migrations, recheck }, deps.runnerDeps());
  } catch {
    return { ok: false, code: 'failed', message: 'The deploy process failed before it finished. Check the run record and the site before deploying again.' };
  } finally {
    password?.drop();
  }
}

/** A rollback start is distinct from deploy and accepts no deploy fields or password. */
export function parseRollbackStart(raw: unknown): { siteId: string; confirm: string; by: { id: string; name: string }; network: boolean; proof: string; dataDir: string; appRoot: string } | null {
  if (!isObj(raw) || raw.t !== 'rollback' || Object.keys(raw).some((k) => !['t', 'siteId', 'confirm', 'by', 'network', 'proof', 'dataDir', 'appRoot'].includes(k))) return null;
  if (!text(raw.siteId, 63) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.siteId) || !text(raw.confirm, 120)) return null;
  if (!isObj(raw.by) || !text(raw.by.id, 200) || !text(raw.by.name, 200) || Object.keys(raw.by).some((k) => k !== 'id' && k !== 'name')) return null;
  if (typeof raw.network !== 'boolean' || !text(raw.proof, 1024)) return null;
  if (!text(raw.dataDir, 400) || !isAbsolute(raw.dataDir) || !text(raw.appRoot, 400) || !isAbsolute(raw.appRoot)) return null;
  return { siteId: raw.siteId, confirm: raw.confirm, by: { id: raw.by.id, name: raw.by.name }, network: raw.network, proof: raw.proof, dataDir: raw.dataDir, appRoot: raw.appRoot };
}

/** Re-validate every gate before even entering the rollback engine, and pass the live re-check through. */
export async function handleRollbackStart(raw: unknown, deps: ChildDeps): Promise<Partial<RollbackResult> & Pick<RollbackResult, 'ok' | 'code' | 'message'>> {
  const refuse = (message: string) => ({ ok: false, code: 'refused' as const, message });
  try {
    const m = parseRollbackStart(raw);
    if (!m) return refuse('The rollback process did not get a readable click. Nothing was rolled back.');
    const recipe = Object.hasOwn(deps.recipes, m.siteId) ? deps.recipes[m.siteId] : undefined;
    if (!recipe) return refuse('There is no reviewed recipe for this site. Nothing was rolled back.');
    if (!rollbackConfirmOk(m.siteId, m.confirm)) return refuse('Type the site id to confirm the rollback. Nothing was rolled back.');
    const settings = loadSettings(m.dataDir, m.appRoot, m.siteId, deps.read);
    if ('error' in settings) return refuse(settings.error.replaceAll('Nothing was deployed.', 'Nothing was rolled back.'));
    const recheck = recheckFor({ byId: m.by.id, network: m.network, proof: m.proof, connected: deps.connected, owner: deps.owner(m.dataDir), proofNow: () => deps.proofNow(m.dataDir) }, 'site.rollback');
    if (!deps.rollback) return refuse('This process has no rollback engine. Nothing was rolled back.');
    const effects = deps.runnerDeps();
    const no = recheck();
    if (no) return refuse(no.message);
    return await deps.rollback(recipe, settings.local, { siteId: m.siteId, confirm: m.confirm, by: m.by, recheck }, effects);
  } catch {
    return { ok: false, code: 'failed', message: 'The rollback process failed. Check the run record and the site before trying again.' };
  }
}

/** The real dependencies. */
async function nodeChildDeps(): Promise<ChildDeps> {
  const { nodeRunnerDeps } = await import('./runner-node.js');
  return {
    recipes: RECIPES,
    run: deploy,
    rollback,
    runnerDeps: nodeRunnerDeps,
    connected: () => process.connected === true,
    owner: (dataDir) => {
      const accounts = new Accounts(dataDir);
      return () => accounts.owner;
    },
    proofNow,
  };
}

/** Started by the office's fork: wait for the one start message, run it, answer, exit. */
function main(): void {
  if (typeof process.send !== 'function') {
    process.exitCode = 2; // only ever started by the office, with an IPC channel
    return;
  }
  const quit = setTimeout(() => process.exit(1), 30_000); // no click came
  process.once('disconnect', () => {
    if (quit) clearTimeout(quit);
  });
  process.once('message', (msg: unknown) => {
    clearTimeout(quit);
    void nodeChildDeps().then(async (deps) => isObj(msg) && msg.t === 'rollback' ? await handleRollbackStart(msg, deps) : await handleStart(msg, deps)).then((result) => {
      if (!process.connected) return process.exit(0);
      process.send!({ t: 'result', result }, () => process.exit(0));
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
