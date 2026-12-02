// Galexii's recipe, mapped step for step from its everyday deploy script, "Update Galexii.ps1"
// (read only; the plan's section 4.1 lists the same steps with their lines). READ-ONLY in S4-D1:
// nothing here runs. S4-D2 (the runner, Sky's OK) runs it.
//
// Public facts only: the repository, the Worker names and the live URLs, which the web app itself
// calls. The site's folder, the state file, the Cloudflare account id and the database's address
// are machine-local (`local`), read from the owner's machine at run time.
//
// Sky's decisions (fuzyb/ai-operations-hq#26, comment 7331901325):
// - 18: option (b). The API deploy keeps the dashboard-set plain vars: `--keep-vars` (step 10).
// - 17: the default. The database password is typed per deploy and held for one step (step 8).
// - 19: the default. A failed live check offers Roll back; it never rolls back by itself (steps 11, 15).

import type { Command, SiteRecipe } from './recipe.js';

const SCRIPT = 'Update Galexii.ps1';
const lines = (range: string) => `${SCRIPT}, lines ${range}`;
const git = (...args: string[]): Command => ({ exe: 'git', args, cwd: '.' });
const npm = (...args: string[]): Command => ({ exe: 'npm', args, cwd: '.' });
const wrangler = (cwd: string, ...args: string[]): Command => ({ exe: 'wrangler', args, cwd });

const API_DIR = 'apps/api';
const WEB_DIR = 'apps/web-host';

export const GALEXII: SiteRecipe = {
  id: 'galexii',
  name: 'Galexii',
  repo: 'fuzyb/ao-hq-001-lead-capture',
  branch: 'main',
  local: ['repoPath', 'stateFile', 'cloudflareAccountId', 'databaseConnection'],
  mappedFrom: `${SCRIPT} (with "Update Galexii.cmd", and "Update Galexii (web only).cmd" for -SkipApi), read 2026-12-01`,
  parts: [
    {
      id: 'api', label: 'API', worker: 'ao-hq-001-api', dir: API_DIR, env: 'production', stateKey: 'lastApiCommit',
      changedPaths: ['apps/api', 'packages'],
      versionStatus: wrangler(API_DIR, 'deployments', 'status', '--env', 'production'),
      rollback: wrangler(API_DIR, 'rollback', '{versionId}', '--env', 'production'),
    },
    {
      id: 'web', label: 'Web app', worker: 'galexii-web', dir: WEB_DIR, env: null, stateKey: 'lastWebCommit',
      changedPaths: null,
      versionStatus: wrangler(WEB_DIR, 'deployments', 'status'),
      rollback: wrangler(WEB_DIR, 'rollback', '{versionId}'),
      // Expo's web export: the script's check (lines 251-253) searches these *.js files for the production API
      // address, and index.html loads the entry bundle from /_expo/static/js/web/entry-<hash>.js.
      build: { outDir: `${WEB_DIR}/public/_expo`, mustReferenceOriginOf: 'api-health', entryDir: 'static/js/web', entryUrl: '/_expo/static/js/web/' },
    },
  ],
  migrations: { dir: 'apps/api/src/db/migrations', stateKey: 'lastMigration', digits: 4 },
  packageLock: 'package-lock.json',
  packageStateKey: 'lastWebCommit',
  // The same public, read-only GETs as Mission Control's health strip (fuzyb/ai-operations-hq#61), plus the
  // workers.dev address the script waits for.
  checks: [
    { id: 'api-health', label: 'API', part: 'api', url: 'https://ao-hq-001-api.ao-hq-api.workers.dev/health', expect: 'json-ok' },
    { id: 'db-health', label: 'Database', part: 'api', url: 'https://ao-hq-001-api.ao-hq-api.workers.dev/v1/health/db', expect: 'json-db-up' },
    { id: 'app', label: 'app.galexii.com', part: 'web', url: 'https://app.galexii.com/', expect: 'html-references-bundle' },
    { id: 'workers-dev', label: 'Web app on workers.dev', part: 'web', url: 'https://galexii-web.ao-hq-api.workers.dev/', expect: 'html-references-bundle' },
  ],
  steps: [
    {
      n: 1, id: 'pre-checks', kind: 'precheck', title: 'Pre-checks', part: null, commands: [],
      when: 'Always. The site folder exists; git, npm and wrangler are there; no deploy variable is already set (the database URL, the API login password, EXPO_PUBLIC_*, CLOUDFLARE_API_TOKEN).',
      source: lines('96-100'), change: 'The runner starts the steps with a clean environment instead (plan section 4.2, step 4).', secret: null,
    },
    {
      n: 2, id: 'expo-processes', kind: 'precheck', title: 'Leftover Expo preview servers', part: null, commands: [],
      when: 'Always: looks for Expo preview servers holding files in the site folder.',
      source: lines('103-117'), change: 'The script stops them. Icathos refuses instead, and names them (D-7: deploys never kill processes).', secret: null,
    },
    {
      n: 3, id: 'latest-main', kind: 'git', title: 'Get the latest main', part: null,
      commands: [git('status', '--porcelain'), git('switch', 'main'), git('pull', '--ff-only'), git('rev-parse', '--short', 'HEAD')],
      when: 'Always. Refuses on uncommitted changes; ships main only, fast-forward (D-1).',
      source: lines('120-127'), change: null, secret: null,
    },
    {
      n: 4, id: 'find-migrations', kind: 'migrations-check', title: 'Find new database migrations', part: 'api', commands: [],
      when: 'Always: the SQL files numbered above the last applied migration are waiting.',
      source: lines('130-143'), change: null, secret: null,
    },
    {
      n: 5, id: 'install', kind: 'install', title: 'Install tools', part: null, commands: [npm('ci')],
      when: 'Only when package-lock.json changed since the last web deploy, or wrangler is missing.',
      source: lines('146-156'), change: null, secret: null,
    },
    {
      n: 6, id: 'cloudflare-account', kind: 'account', title: 'Check the Cloudflare sign-in', part: null, commands: [wrangler(WEB_DIR, 'whoami')],
      when: "Always. Refuses unless wrangler is signed in to the office's Cloudflare account (its id is machine-local).",
      source: lines('159-170'), change: 'When nobody is signed in, the script opens "wrangler login". The runner refuses and says so instead (D-6).', secret: null,
    },
    {
      n: 7, id: 'what-goes-live', kind: 'confirm', title: 'What will go live', part: null, commands: [git('--no-pager', 'log', '--oneline', '--no-merges', '{range}')],
      when: 'Always. The API deploys when apps/api or packages changed since its last deploy, or migrations wait; the web app when anything changed since its last deploy.',
      source: lines('173-193'), change: 'The script waits for Enter. In Icathos it is the Deploy confirmation sheet: the owner types the site name and the commit going live.', secret: null,
    },
    {
      n: 8, id: 'migrate', kind: 'migrate', title: 'Apply database migrations', part: 'api',
      commands: [npm('run', 'db:migrate', '-w', '@ao-hq/api', '--', '--url-from-env')],
      when: 'Only when migrations wait (never on a web-only deploy). It needs a second confirmation: it changes the production database, and no button rolls it back.',
      source: lines('196-229'), change: 'The password is a masked field per deploy, held in memory for this one step (Decision 17, the default).', secret: 'database-password',
    },
    {
      n: 9, id: 'api-rollback-point', kind: 'rollback-point', title: 'Record the API rollback point', part: 'api',
      commands: [wrangler(API_DIR, 'deployments', 'status', '--env', 'production')],
      when: 'Before the API deploys. Without a recorded version, the deploy refuses (D-2).',
      source: lines('231-241'), change: 'The script only prints it. The runner records it.', secret: null,
    },
    {
      n: 10, id: 'api-deploy', kind: 'deploy', title: 'Deploy the API', part: 'api',
      commands: [wrangler(API_DIR, 'deploy', '--env', 'production', '--keep-vars')],
      when: 'When the API has changes, migrations were applied, or the owner forces it; never with "web only".',
      source: lines('231-241'), change: "Adds --keep-vars, so the dashboard-set plain vars (AI_TOOLS, AI_LIVE_ALLOWLIST) survive the deploy (Sky's Decision 18, option b).", secret: null,
    },
    {
      n: 11, id: 'api-live-check', kind: 'verify', title: 'Check the API is live', part: 'api', commands: [],
      when: 'After the API deploy: /health answers {"ok":true} (the script waits up to 120 s for a 200), and /v1/health/db answers {"db":"up"}.',
      source: lines('231-241'), change: 'The script checks for a 200 only. A failed check offers Roll back at once, never automatically (Decision 19).', secret: null,
    },
    {
      n: 12, id: 'web-build', kind: 'build', title: 'Build the web app', part: 'web',
      commands: [npm('run', 'build:production', '-w', '@ao-hq/web-host')],
      when: 'When the web app has changes. Refuses unless the built JavaScript points at the production API.',
      source: lines('243-259'),
      change: 'As the script does, the built *.js files must contain the production API address (the origin of the API check); otherwise the web app is not deployed. The runner also reads the build\'s one entry bundle name, for the live check.',
      secret: null,
    },
    {
      n: 13, id: 'web-rollback-point', kind: 'rollback-point', title: 'Record the web rollback point', part: 'web',
      commands: [wrangler(WEB_DIR, 'deployments', 'status')],
      when: 'Before the web app deploys (D-2).',
      source: lines('243-259'), change: 'The script records no web rollback point. The runner does (plan section 4.2, step 3).', secret: null,
    },
    {
      n: 14, id: 'web-deploy', kind: 'deploy', title: 'Deploy the web app', part: 'web', commands: [wrangler(WEB_DIR, 'deploy')],
      when: 'When the web app has changes.',
      source: lines('243-259'), change: null, secret: null,
    },
    {
      n: 15, id: 'web-live-check', kind: 'verify', title: 'Check the web app is live', part: 'web', commands: [],
      when: 'After the web deploy: app.galexii.com and its workers.dev address answer 200 and load the new entry bundle (each asked for up to 300 s).',
      source: lines('243-259'), change: 'Also checks the page loads the bundle this run built (a page still served from a cache is asked again within the wait). A failed check offers Roll back at once (Decision 19).', secret: null,
    },
    {
      n: 16, id: 'record-state', kind: 'record', title: 'Record what is live', part: null, commands: [],
      when: 'After each part succeeds: the commit it deployed and the last applied migration, in the state file.',
      source: lines('84-92, 226, 239, 258'), change: 'Each step is also recorded (who, commit, exit code, Worker versions, check results).', secret: null,
    },
  ],
};
