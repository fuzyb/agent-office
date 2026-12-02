// S4-D1: the recipe type's checks, and Galexii's recipe mapped from "Update Galexii.ps1".

import test from 'node:test';
import assert from 'node:assert/strict';
import { GALEXII } from '../../sites/recipes/galexii.js';
import { isLiveUrl, recipeProblems, secretShape, type SiteRecipe } from '../../sites/recipes/recipe.js';

const copy = (): SiteRecipe => JSON.parse(JSON.stringify(GALEXII)) as SiteRecipe;

test("Galexii's recipe is sound: no problems, public facts only", () => {
  assert.deepEqual(recipeProblems(GALEXII), []);
  assert.equal(GALEXII.repo, 'fuzyb/ao-hq-001-lead-capture');
  assert.equal(GALEXII.branch, 'main');
  assert.deepEqual(GALEXII.parts.map((p) => [p.id, p.worker, p.env]), [['api', 'ao-hq-001-api', 'production'], ['web', 'galexii-web', null]]);
  // Machine-local values are named, never held.
  assert.deepEqual([...GALEXII.local], ['repoPath', 'stateFile', 'cloudflareAccountId', 'databaseConnection']);
  const text = JSON.stringify(GALEXII);
  assert.equal(secretShape(text), null);
  assert.doesNotMatch(text, /[A-Za-z]:\\|supabase\.co|pooler/i);
});

test("Galexii's steps follow the script in order, each citing its lines", () => {
  assert.deepEqual(GALEXII.steps.map((s) => s.id), [
    'pre-checks', 'expo-processes', 'latest-main', 'find-migrations', 'install', 'cloudflare-account', 'what-goes-live',
    'migrate', 'api-rollback-point', 'api-deploy', 'api-live-check', 'web-build', 'web-rollback-point', 'web-deploy', 'web-live-check', 'record-state',
  ]);
  for (const s of GALEXII.steps) assert.match(s.source, /^Update Galexii\.ps1, lines [0-9]/, s.id);
  const step = (id: string) => GALEXII.steps.find((s) => s.id === id)!;
  assert.deepEqual(step('latest-main').commands.map((c) => c.args.join(' ')), ['status --porcelain', 'switch main', 'pull --ff-only', 'rev-parse --short HEAD']);
  assert.deepEqual(step('install').commands.map((c) => `${c.exe} ${c.args.join(' ')}`), ['npm ci']);
  assert.deepEqual(step('migrate').commands.map((c) => c.args.join(' ')), ['run db:migrate -w @ao-hq/api -- --url-from-env']);
  assert.equal(step('migrate').secret, 'database-password');
  assert.equal(GALEXII.steps.filter((s) => s.secret !== null).length, 1);
  // The script kills Expo processes; the runner refuses instead (D-7).
  assert.match(step('expo-processes').change ?? '', /refuses instead/);
  // Rollback points come before their deploys.
  assert.ok(step('api-rollback-point').n < step('api-deploy').n && step('web-rollback-point').n < step('web-deploy').n);
});

test("Sky's Decision 18: the API deploy keeps the dashboard vars (--keep-vars); the web deploy has no env", () => {
  const api = GALEXII.steps.find((s) => s.id === 'api-deploy')!;
  assert.deepEqual(api.commands, [{ exe: 'wrangler', args: ['deploy', '--env', 'production', '--keep-vars'], cwd: 'apps/api' }]);
  assert.match(api.change ?? '', /Decision 18/);
  const web = GALEXII.steps.find((s) => s.id === 'web-deploy')!;
  assert.deepEqual(web.commands, [{ exe: 'wrangler', args: ['deploy'], cwd: 'apps/web-host' }]);
  // Every wrangler deploy of the API in the recipe keeps the vars.
  for (const s of GALEXII.steps) for (const c of s.commands) {
    if (c.exe === 'wrangler' && c.args[0] === 'deploy' && c.cwd === 'apps/api') assert.ok(c.args.includes('--keep-vars'));
  }
});

test('the live checks are the public GETs: https, no query, no credentials', () => {
  assert.deepEqual(GALEXII.checks.map((c) => [c.id, c.expect]), [['api-health', 'json-ok'], ['db-health', 'json-db-up'], ['app', 'html-references-bundle'], ['workers-dev', 'html-references-bundle']]);
  for (const c of GALEXII.checks) assert.ok(isLiveUrl(c.url), c.url);
  for (const bad of ['http://app.galexii.com/', 'https://u:p@app.galexii.com/', 'https://app.galexii.com/?token=x', 'https://app.galexii.com/#x', 'javascript:alert(1)', 'not a url']) {
    assert.equal(isLiveUrl(bad), false, bad);
  }
});

test("Galexii's web build: the script's folder, the API check's origin, Expo's entry bundle path", () => {
  const web = GALEXII.parts.find((p) => p.id === 'web')!;
  assert.deepEqual(web.build, { outDir: 'apps/web-host/public/_expo', mustReferenceOriginOf: 'api-health', entryDir: 'static/js/web', entryUrl: '/_expo/static/js/web/' });
  assert.equal(GALEXII.parts.find((p) => p.id === 'api')!.build, undefined);
  // The address isn't repeated: it's the origin of the recipe's own public API check.
  assert.equal(new URL(GALEXII.checks.find((c) => c.id === 'api-health')!.url).origin, 'https://ao-hq-001-api.ao-hq-api.workers.dev');
  const step = (id: string) => GALEXII.steps.find((s) => s.id === id)!;
  assert.match(step('web-build').change ?? '', /production API address/);
  assert.match(step('web-live-check').change ?? '', /loads the bundle this run built/);
});

test('recipeProblems refuses shell strings, escapes, unknown programs, secrets and machine-local values', () => {
  const cases: [string, (r: SiteRecipe) => void, RegExp][] = [
    ['a shell string', (r) => { (r.steps[2].commands as unknown as { args: string[] }[])[0].args = ['status && del /q *']; }, /not plain text/],
    ['a pipe', (r) => { (r.steps[2].commands as unknown as { args: string[] }[])[0].args = ['log', '|', 'sh']; }, /not plain text/],
    ['a quote', (r) => { (r.steps[2].commands as unknown as { args: string[] }[])[0].args = ['log', '"x"']; }, /not plain text/],
    ['powershell', (r) => { (r.steps[2].commands as unknown as { exe: string }[])[0].exe = 'powershell'; }, /not a program/],
    ['a parent folder', (r) => { (r.steps[4].commands as unknown as { cwd: string }[])[0].cwd = '../other'; }, /not inside/],
    ['an absolute folder', (r) => { (r.steps[4].commands as unknown as { cwd: string }[])[0].cwd = '/etc'; }, /not inside/],
    ['an option-like folder', (r) => { (r.parts as unknown as { dir: string }[])[0].dir = '-rf'; }, /not inside/],
    ['an account id', (r) => { (r as unknown as { mappedFrom: string }).mappedFrom = `account ${'0123abcd'.repeat(4)}`; }, /secret-shaped/],
    ['a connection string', (r) => { (r.steps[7] as unknown as { when: string }).when = 'postgresql://postgres.x:y@host:5432/postgres'; }, /secret-shaped/],
    ['a token', (r) => { (r.steps[0] as unknown as { when: string }).when = 'ghp_' + 'A'.repeat(36); }, /secret-shaped/],
    ['a Windows path', (r) => { (r as unknown as { mappedFrom: string }).mappedFrom = 'F:\\Sites\\x'; }, /secret-shaped/],
    ['a check URL with a query', (r) => { (r.checks as unknown as { url: string }[])[0].url = 'https://example.com/health?x=1'; }, /https with no credentials/],
    ['a check on a missing part', (r) => { (r.checks as unknown as { part: string }[])[0].part = 'db'; }, /no part db/],
    ['a rollback with no version', (r) => { (r.parts as unknown as { rollback: { args: string[] } }[])[0].rollback.args = ['rollback']; }, /names no recorded version/],
    ['another branch', (r) => { (r as unknown as { branch: string }).branch = 'dev'; }, /only ships main/],
    ['steps out of order', (r) => { (r.steps as unknown as { n: number }[])[3].n = 9; }, /expected 4/],
    ['no state file', (r) => { (r as unknown as { local: string[] }).local = ['repoPath']; }, /state file/],
    // The two deploy checks' recipe fields (decision K's live checks).
    ['a build folder with ..', (r) => { r.parts[1].build!.outDir = 'apps/../..'; }, /build folder is not inside/],
    ['a build folder outside', (r) => { r.parts[1].build!.outDir = '/tmp/out'; }, /build folder is not inside/],
    ['the site root as the build folder', (r) => { r.parts[1].build!.outDir = '.'; }, /build folder is not inside/],
    ['an entry folder with ..', (r) => { r.parts[1].build!.entryDir = '../x'; }, /entry bundle folder/],
    ['an entry page path with ..', (r) => { r.parts[1].build!.entryUrl = '/_expo/../x/'; }, /page path/],
    ['an entry page path with a quote', (r) => { r.parts[1].build!.entryUrl = '/a"b/'; }, /page path/],
    ['an entry page path without the closing slash', (r) => { r.parts[1].build!.entryUrl = '/_expo/static'; }, /page path/],
    ['a build pointing at a missing check', (r) => { r.parts[1].build!.mustReferenceOriginOf = 'nope'; }, /check nope, which doesn't exist/],
    ['a bundle check on a part with no build', (r) => { (r.checks as unknown as { expect: string }[])[0].expect = 'html-references-bundle'; }, /needs its part's build/],
    ['a bundle check after the build is removed', (r) => { delete r.parts[1].build; }, /needs its part's build/],
    ['an unknown check kind', (r) => { (r.checks as unknown as { expect: string }[])[0].expect = 'html-200'; }, /unknown kind/],
  ];
  for (const [why, mutate, expect] of cases) {
    const r = copy();
    mutate(r);
    const problems = recipeProblems(r);
    assert.ok(problems.some((p) => expect.test(p)), `${why}: ${JSON.stringify(problems)}`);
  }
});
