// Starting the Icathos backend as its own process on the host's Node (26.13.1 on this PC), never inside
// Electron: never Electron's own executable, never ELECTRON_RUN_AS_NODE. Host-native modules
// (node-pty and the like) therefore load only in that Node process, built for that Node, and the shell
// needs no native rebuild.
//
// The backend's entry belongs to the Backend desk (icathos/server). Until it names one, the shell starts
// nothing: set ICATHOS_BACKEND_ENTRY (a .js file, or a .ts file run through tsx) to opt in.
import path from 'node:path';

export interface BackendLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

export type LaunchPlan = { start: true; launch: BackendLaunch } | { start: false; reason: string };

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** What to run for the backend, from the environment. Pure: main.ts does the spawning. */
export function planBackend(env: Record<string, string | undefined>, electronExecPath: string, appRoot: string): LaunchPlan {
  const entry = env.ICATHOS_BACKEND_ENTRY;
  if (!entry) return { start: false, reason: 'No backend entry configured (ICATHOS_BACKEND_ENTRY); the renderer uses its fixture feed.' };
  const command = env.ICATHOS_NODE || 'node';
  if (command.includes(path.sep) || command.includes('/')) {
    if (same(command, electronExecPath)) return { start: false, reason: "Refused: ICATHOS_NODE is Electron's own executable; the backend runs on the host's Node." };
  }
  if (/electron(\.exe)?$/i.test(path.basename(command))) return { start: false, reason: "Refused: the backend never runs on Electron's executable." };
  const file = path.resolve(appRoot, entry);
  const args = /\.(c|m)?ts$/i.test(file) ? ['--import', 'tsx', file] : [file];
  // the host's environment, minus anything that would turn a Node into Electron or Electron into Node
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !/^ELECTRON_/i.test(k)) clean[k] = v;
  return { start: true, launch: { command, args, env: clean, cwd: appRoot } };
}
