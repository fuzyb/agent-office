// The one-click launcher's own settings: `launcher.json`, beside the launcher in %LOCALAPPDATA%\Icathos\launcher\
// (the one-click launcher design, L3). The owner's install script writes it once; the launcher only reads it.
//
// It binds the launcher to ONE office: its home (the folder holding `.agent-office`), its port (4610),
// the host Node that runs the office backend, and, only if the office was started with one, its projects folder.
// Paths and a port, nothing else: no password, token, claim or account. Every key is checked, and an unknown key is
// refused rather than ignored, so a setting can't be added here without this file (and its review) knowing it.
//
// Pure apart from `readLauncherConfig`, which reads one bounded file.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** The settings file's name, in the launcher's own folder. */
export const LAUNCHER_CONFIG_FILE = 'launcher.json';
/** The office's data folder under its home (src/server/config.ts: `<home>/.agent-office`). */
export const OFFICE_DATA_DIR = '.agent-office';
/** The settings file is a few lines; anything bigger isn't one. */
export const CONFIG_MAX_BYTES = 4096;
/** Mission Control's bridge probes 4600 (switch-over G-1): Icathos's office never uses it. */
export const RESERVED_PORT = 4600;

export interface LauncherConfig {
  /** The office's home: AGENT_OFFICE_HOME, the folder that holds `.agent-office`. */
  officeHome: string;
  /** The office's loopback port. */
  port: number;
  /** The host's Node executable, which runs the office backend (never Electron's). */
  node: string;
  /** The office's projects folder (AGENT_OFFICE_PROJECTS), only when the office is started with one. */
  projectsDir: string | null;
}

export type ConfigResult = { ok: true; config: LauncherConfig } | { ok: false; message: string };

const KEYS = ['officeHome', 'port', 'node'] as const;
const OPTIONAL = ['projectsDir'] as const;

/** A full path: absolute, bounded, no control characters (a NUL would cut a path short). */
function fullPath(v: unknown, isAbsolute: (p: string) => boolean): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 1024 && !/[\u0000-\u001f]/.test(v) && isAbsolute(v);
}

/**
 * The settings from the file's text, or why they aren't usable. The messages name the setting, never its value.
 * `isAbsolute` is injected so the Windows rules can be tested anywhere (default: this platform's).
 */
export function parseLauncherConfig(text: string, isAbsolute: (p: string) => boolean = path.isAbsolute): ConfigResult {
  const no = (message: string): ConfigResult => ({ ok: false, message });
  if (text.length > CONFIG_MAX_BYTES) return no(`${LAUNCHER_CONFIG_FILE} is too big to be the launcher's settings.`);
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return no(`${LAUNCHER_CONFIG_FILE} isn't valid JSON.`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return no(`${LAUNCHER_CONFIG_FILE} isn't a JSON object.`);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!(KEYS as readonly string[]).includes(k) && !(OPTIONAL as readonly string[]).includes(k)) return no(`${LAUNCHER_CONFIG_FILE} has a setting the launcher doesn't know: ${JSON.stringify(k.slice(0, 40))}.`);
  }
  for (const k of KEYS) if (!Object.hasOwn(o, k)) return no(`${LAUNCHER_CONFIG_FILE} is missing "${k}".`);
  if (!fullPath(o.officeHome, isAbsolute)) return no('"officeHome" must be a full path (like D:\\...\\office-home).');
  if (typeof o.port !== 'number' || !Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) return no('"port" must be a whole number from 1024 to 65535.');
  if (o.port === RESERVED_PORT) return no(`"port" can't be ${RESERVED_PORT}: Mission Control's bridge uses it.`);
  if (!fullPath(o.node, isAbsolute)) return no('"node" must be the full path of node.exe.');
  // The backend runs on the host's Node, never on Electron (shell/backend.ts): only a file named node or node.exe.
  // win32.basename splits on both separators, so it reads Windows and POSIX paths alike.
  if (!/^node(\.exe)?$/i.test(path.win32.basename(o.node))) return no('"node" must be the host\'s node.exe, not another program.');
  const projectsDir = o.projectsDir ?? null;
  if (projectsDir !== null && !fullPath(projectsDir, isAbsolute)) return no('"projectsDir" must be a full path when it is set.');
  return { ok: true, config: { officeHome: o.officeHome, port: o.port, node: o.node, projectsDir } };
}

/** The office's data folder: `<officeHome>/.agent-office` (where it writes its run file and desktop proof). */
export function officeDataDir(c: Pick<LauncherConfig, 'officeHome'>): string {
  return path.join(c.officeHome, OFFICE_DATA_DIR);
}

/** The settings file in the launcher's folder. */
export function launcherConfigFile(launcherDir: string): string {
  return path.join(launcherDir, LAUNCHER_CONFIG_FILE);
}

/** What `readLauncherConfig` checks on disk, injected for the tests. */
export interface ConfigFs {
  read(file: string): string;
  /** 'dir', 'file', or null when there is nothing there. */
  kind(p: string): 'dir' | 'file' | null;
  isAbsolute(p: string): boolean;
}

export const nodeConfigFs: ConfigFs = {
  read: (file) => {
    if (statSync(file).size > CONFIG_MAX_BYTES) return 'x'.repeat(CONFIG_MAX_BYTES + 1);
    return readFileSync(file, 'utf8');
  },
  kind: (p) => {
    try {
      const s = statSync(p);
      return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
    } catch {
      return null;
    }
  },
  isAbsolute: path.isAbsolute,
};

/**
 * Read and check `launcher.json`, then check that what it names is there: the office home is a folder with an
 * `.agent-office` data folder in it (the launcher binds to an existing office and never creates a home), and Node is
 * a file. A missing projects folder is the office's to report, not the launcher's.
 */
export function readLauncherConfig(file: string, fs: ConfigFs = nodeConfigFs): ConfigResult {
  let text: string;
  try {
    text = fs.read(file);
  } catch {
    return { ok: false, message: `${LAUNCHER_CONFIG_FILE} couldn't be read. Run the Icathos install script again.` };
  }
  const parsed = parseLauncherConfig(text.replace(/^\uFEFF/, ''), fs.isAbsolute);
  if (!parsed.ok) return parsed;
  const c = parsed.config;
  if (fs.kind(c.officeHome) !== 'dir') return { ok: false, message: 'The office home in launcher.json is not a folder on this PC.' };
  if (fs.kind(officeDataDir(c)) !== 'dir') return { ok: false, message: `The office home in launcher.json has no ${OFFICE_DATA_DIR} folder, so it isn't an office home.` };
  if (fs.kind(c.node) !== 'file') return { ok: false, message: 'The Node named in launcher.json is not on this PC.' };
  return parsed;
}
