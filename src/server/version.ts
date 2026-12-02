// What code this office is running: the full commit of its own checkout (S4-U2, icathos/docs/stage4-plan.md
// section 3.2, step 6). The Icathos launcher's health gate asks GET /api/version for it right after an update, to
// prove that the new code is what answered, not merely that something answered. A release folder is a detached
// `git worktree` checkout of one commit, so the answer comes from the files that are running, not from anything
// the launcher passed in.
//
// Read once and kept: the checkout of a running office doesn't change under it. Outside a git checkout (an npm
// install) the answer is null, and the gate treats that as "no version".

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

/** The office's own folder: the nearest parent with the agent-office package.json (as upgrade.ts finds it). */
export function appDirOf(from: string): string | undefined {
  let dir = from;
  for (let i = 0; i < 6; i++, dir = path.dirname(dir)) {
    try {
      if (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'agent-office') return dir;
    } catch {
      // not here
    }
  }
  return undefined;
}

/** The full commit checked out in `dir`, or null when it isn't a git checkout (or git can't say). */
export function commitOf(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, '--no-pager', 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }).trim();
    return SHA.test(out) ? out : null;
  } catch {
    return null;
  }
}

let cached: { sha: string | null } | undefined;

/** This office's commit, read once. */
export function officeCommit(): string | null {
  if (!cached) {
    const dir = appDirOf(path.dirname(fileURLToPath(import.meta.url)));
    cached = { sha: dir ? commitOf(dir) : null };
  }
  return cached.sha;
}
