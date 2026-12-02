// One read-only IPC request. This worker imports no deploy, rollback or wrangler implementation.
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeDeps, parseSiteLocal, readSite, type ReadDeps, type SiteLocal } from './read.js';
import { publicStatus, PUBLIC_RECIPES } from './public-status.js';
import { unreadStatus, type SiteStatus } from './status.js';

export interface ReadChildDeps {
  settings(dataDir: string, siteId: string): Promise<SiteLocal | null>;
  read: typeof readSite;
  effects: ReadDeps;
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const absolute = (v: unknown): v is string => typeof v === 'string' && v.length <= 400 && isAbsolute(v) && !/[\x00-\x1f]/.test(v);
export async function handleRead(raw: unknown, deps: ReadChildDeps): Promise<{ sites: SiteStatus[] } | null> {
  if (!object(raw) || raw.t !== 'read-sites' || Object.keys(raw).some((k) => !['t', 'dataDir', 'appRoot'].includes(k)) || !absolute(raw.dataDir) || !absolute(raw.appRoot)) return null;
  const rel = relative(resolve(raw.appRoot), resolve(raw.dataDir));
  if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) return null;
  const sites: SiteStatus[] = [];
  for (const recipe of PUBLIC_RECIPES) {
    let reading: SiteStatus;
    try {
      const local = await deps.settings(raw.dataDir, recipe.id);
      reading = local ? await deps.read(recipe, local, deps.effects) : unreadStatus(recipe, new Date(deps.effects.now()).toISOString(), 'Site settings unavailable.', { kind: 'live', label: 'Read from this office.' });
    } catch {
      reading = unreadStatus(recipe, new Date(deps.effects.now()).toISOString(), 'Site reading unavailable.', { kind: 'live', label: 'Read from this office.' });
    }
    const safe = publicStatus(reading, recipe);
    if (!safe) return null;
    sites.push(safe);
  }
  return { sites };
}

async function settings(dataDir: string, siteId: string): Promise<SiteLocal | null> {
  const file = join(dataDir, 'sites', siteId + '.json');
  const info = await stat(file);
  if (!info.isFile() || info.size > 8192) return null;
  return parseSiteLocal(JSON.parse(await readFile(file, 'utf8')));
}
function main(): void {
  if (!process.send) { process.exitCode = 2; return; }
  const timer = setTimeout(() => process.exit(1), 10_000);
  process.once('message', (raw: unknown) => {
    clearTimeout(timer);
    void handleRead(raw, { settings, read: readSite, effects: nodeDeps() }).catch(() => null).then((answer) => {
      if (!process.connected) return process.exit(0);
      process.send!({ t: 'sites', answer }, () => process.exit(0));
    });
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
