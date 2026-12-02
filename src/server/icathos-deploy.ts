// Deploy and rollback, wired to the Sites engines (decision K, fuzyb/ai-operations-hq#26 7351812539; icathos/docs/stage4-plan.md §4.2:
// "run by the office backend as a child process"). The owner route (routes/icathos.ts) calls `run` only after every
// check of its own has passed: owner, desktop only with this run's proof, the typed confirmations.
//
// - **The runner is its own process:** `icathos/sites/deploy-child.ts`, started with Node's `fork` under tsx (as the
//   Icathos shell starts a .ts backend), with an IPC channel and no shell. src/ can't import icathos/, and a deploy
//   that runs for many minutes shouldn't run inside the office's own event loop.
// - **What crosses to it, once, over IPC only** (never argv, the environment or a file): the click (site, scope,
//   commit, what was typed, who), the request's network facts, the desktop proof the request presented, and the
//   database password when migrations wait. The password leaves the `OneStepPassword` by `take()`, so the office
//   holds no copy after the message is sent.
// - **The child re-checks the owner rule itself before every change** (deploy-child.ts `recheckFor`): this office's
//   accounts file read afresh (`ownerGate`), the request's network facts, the proof file still holding the presented
//   key (a restarted office writes a new one), and its IPC channel to this office still open. A closed channel (the
//   office stopped) fails every re-check, so the run stops before its next change.
// - **The child's environment** is the runner's allow-list (runner.ts `ENV_ALLOWED`): no token, secret or office
//   variable. The runner narrows it again for each program.
// - Nothing about a deploy is logged here. The route logs who asked and the result code; the run record is the
//   runner's (`<data folder>/sites/<site>.jsonl`).

import { fork as nodeFork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OneStepPassword } from './http/routes/icathos-owner.js';

/** Where the child entry is, from the app's root. */
export const DEPLOY_CHILD = path.join('icathos', 'sites', 'deploy-child.ts');

/** One owner click on Deploy, after the route's checks. */
export interface DeployClick {
  siteId: string;
  scope: 'all' | 'web';
  commit: string;
  confirm: string;
  /** The owner's account, from the session. */
  by: { id: string; name: string };
  /** The migrations confirmation was typed and matched (the route checked it). */
  migrationsConfirmed: boolean;
  /** The request's network facts (`desktopNetwork`), fixed once it arrived. */
  network: boolean;
  /** The desktop proof the request presented, for the child to compare with the proof file at each re-check. */
  proof: string;
}

/** One owner click on Roll back: no commit, migration or password. */
export type RollbackClick = Pick<DeployClick, 'siteId' | 'confirm' | 'by' | 'network' | 'proof'>;
export interface RollbackStartMessage extends RollbackClick {
  t: 'rollback';
  dataDir: string;
  appRoot: string;
}

/** The message the child gets, once. */
export interface DeployStartMessage extends DeployClick {
  t: 'start';
  dataDir: string;
  appRoot: string;
  password: string | null;
}

/** What a deploy answers the owner route: the runner's result, cut to what the card shows. */
export interface DeployAnswer {
  ok: boolean;
  code: string;
  message: string;
  rollback?: {
    runId: string;
    forRunId: string | null;
    rolledBack: { part: string; versionId: string; already: boolean }[];
    checks: { id: string; label: string; where: string; state: string; detail: string | null }[];
    migrated: string | null;
    recordComplete: boolean;
  };
  deploy: {
    runId: string;
    deployed: { part: string; commit: string; versionId: string | null }[];
    rollbackPoints: { part: string; versionId: string }[];
    checks: { id: string; label: string; where: string; state: string; detail: string | null }[];
    rollbackOffered: boolean;
    migrated: string | null;
    recordComplete: boolean;
  } | null;
}

export interface SiteDeploys {
  run(click: DeployClick, password: OneStepPassword | null): Promise<DeployAnswer>;
  rollback?(click: RollbackClick): Promise<DeployAnswer>;
}

/** The variables the child process gets: the runner's own allow-list (icathos/sites/runner.ts `ENV_ALLOWED`). */
export const CHILD_ENV_ALLOWED: readonly string[] = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ComSpec', 'OS',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
];

export function childEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of CHILD_ENV_ALLOWED) {
    const v = base[k];
    if (typeof v === 'string') env[k] = v;
  }
  return env;
}

/** The app's root: the folder above this file that holds the child entry; `null` when there's none (an office without Icathos). */
export function appRootOf(from: string = path.dirname(fileURLToPath(import.meta.url)), exists: (p: string) => boolean = existsSync): string | null {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    if (exists(path.join(dir, DEPLOY_CHILD))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

const failed = (message: string): DeployAnswer => ({ ok: false, code: 'failed', message, deploy: null });

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** The child's result, re-shaped field by field: nothing it sends passes through unchecked. */
export function answerOf(v: unknown, rollback = false): DeployAnswer | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.ok !== 'boolean' || typeof r.code !== 'string' || typeof r.message !== 'string') return null;
  const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 20).filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null) : []);
  return {
    ok: r.ok,
    code: str(r.code, 40),
    message: str(r.message, 2000),
    ...(rollback ? { rollback: {
      runId: str(r.runId, 100),
      forRunId: typeof r.forRunId === 'string' ? str(r.forRunId, 100) : null,
      rolledBack: list(r.rolledBack).map((p) => ({ part: str(p.part, 40), versionId: str(p.versionId, 60), already: p.already === true })),
      checks: list(r.checks).map((c) => ({ id: str(c.id, 60), label: str(c.label, 120), where: str(c.where, 200), state: str(c.state, 20), detail: typeof c.detail === 'string' ? str(c.detail, 300) : null })),
      migrated: typeof r.migrated === 'string' ? str(r.migrated, 40) : null,
      recordComplete: r.recordComplete !== false,
    } } : {}),
    deploy: rollback ? null : {
      runId: str(r.runId, 100),
      deployed: list(r.deployed).map((d) => ({ part: str(d.part, 40), commit: str(d.commit, 40), versionId: typeof d.versionId === 'string' ? str(d.versionId, 60) : null })),
      rollbackPoints: list(r.rollbackPoints).map((d) => ({ part: str(d.part, 40), versionId: str(d.versionId, 60) })),
      checks: list(r.checks).map((c) => ({ id: str(c.id, 60), label: str(c.label, 120), where: str(c.where, 200), state: str(c.state, 20), detail: typeof c.detail === 'string' ? str(c.detail, 300) : null })),
      rollbackOffered: r.rollbackOffered === true,
      migrated: typeof r.migrated === 'string' ? str(r.migrated, 40) : null,
      recordComplete: r.recordComplete !== false,
    },
  };
}

type Fork = (file: string, args: readonly string[], o: ForkOptions) => ChildProcess;

/**
 * The office's deploys: one child process per click, which runs the runner once and exits. `null` appRoot (no
 * Icathos in this install) answers every deploy `not-available` at the route.
 */
export function siteDeployer(appRoot: string, dataDir: string, fork: Fork = nodeFork, env: Readonly<Record<string, string | undefined>> = process.env): SiteDeploys {
  const run = (click: DeployClick | RollbackClick, password: OneStepPassword | null): Promise<DeployAnswer> => {
      const rollingBack = !('scope' in click);
      const failure = (message: string) => failed(rollingBack ? message.replaceAll('deploying', 'rolling back').replaceAll('deployed', 'rolled back').replaceAll('deploy', 'rollback') : message);
      return new Promise<DeployAnswer>((resolve) => {
        let settled = false;
        const settle = (a: DeployAnswer) => {
          if (settled) return;
          settled = true;
          resolve(a);
        };
        let child: ChildProcess;
        try {
          child = fork(path.join(appRoot, DEPLOY_CHILD), [], {
            cwd: appRoot,
            execArgv: ['--import', 'tsx'],
            env: childEnv(env),
            stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
            serialization: 'json',
            windowsHide: true,
          });
        } catch {
          password?.drop();
          return settle(failure("The deploy process couldn't be started. Nothing was deployed."));
        }
        child.on('message', (m: unknown) => {
          if (typeof m !== 'object' || m === null || (m as { t?: unknown }).t !== 'result') return;
          const a = answerOf((m as { result?: unknown }).result, rollingBack);
          settle(a ?? failure('The deploy process answered something unreadable. Check the run record before deploying again.'));
        });
        child.on('error', () => {
          password?.drop();
          settle(failure("The deploy process couldn't be started. Nothing was deployed."));
        });
        child.on('exit', () => settle(failure('The deploy process stopped without an answer. Check the run record (and the site) before deploying again.')));
        // The one message: the password leaves the holder here, and no copy is kept.
        const start: DeployStartMessage | RollbackStartMessage = 'scope' in click
          ? { t: 'start', ...click, dataDir, appRoot, password: password?.held ? password.take() : null }
          : { t: 'rollback', ...click, dataDir, appRoot };
        try {
          child.send(start, (err) => {
            if (err) settle(failure("The deploy process couldn't be given the click. Nothing was deployed."));
          });
        } catch {
          settle(failure("The deploy process couldn't be given the click. Nothing was deployed."));
        }
      });
  };
  return { run, rollback: (click) => run(click, null) };
}
