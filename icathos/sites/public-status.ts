// Public Sites readings: no untrusted free text or machine-local settings cross this boundary.
import { GALEXII } from './recipes/galexii.js';
import { recipeProblems, secretShape, type SiteRecipe } from './recipes/recipe.js';
import { unknown, whereOf, type SiteStatus } from './status.js';

export const PUBLIC_RECIPES: readonly SiteRecipe[] = [GALEXII];
const obj = (v: unknown): Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v.slice(0, 50) : [];
const sha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{7,40}$/.test(v) && !secretShape(v);
const iso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
const count = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
const known = (v: unknown) => obj(v).kind === 'known';
const unavailable = () => unknown('Not available.');

/** Project facts, never raw titles, errors, filenames, response bodies, settings or rollback records. */
export function publicStatus(value: unknown, recipe: SiteRecipe): SiteStatus | null {
  if (recipeProblems(recipe).length) return null;
  const r = obj(value);
  if (!iso(r.readAt)) return null;
  const main = obj(r.main), state = obj(r.state), migrations = obj(r.migrations), packages = obj(r.packages);
  const out: SiteStatus = {
    id: recipe.id, name: recipe.name, repo: recipe.repo, branch: recipe.branch, readAt: r.readAt,
    main: known(main) && typeof main.sha === 'string' && /^[0-9a-f]{40}$/.test(main.sha) ? { kind: 'known', sha: main.sha, fetchedAt: iso(main.fetchedAt) ? main.fetchedAt : null } : unavailable(),
    state: known(state) ? { kind: 'known', updatedAt: iso(state.updatedAt) ? state.updatedAt : null } : unavailable(),
    parts: recipe.parts.map((p) => {
      const part = obj(list(r.parts).find((x) => obj(x).id === p.id)), deployed = obj(part.deployed), waiting = obj(part.waiting);
      return { id: p.id, label: p.label, worker: p.worker,
        deployed: known(deployed) && sha(deployed.sha) ? { kind: 'known', sha: deployed.sha } : unavailable(),
        version: unknown('Live Worker versions are not read by this reader.'),
        waiting: known(waiting) && Array.isArray(waiting.commits) ? { kind: 'known', more: waiting.more === true, commits: list(waiting.commits).flatMap((c) => {
          const commit = obj(c); return sha(commit.sha) ? [{ sha: commit.sha, title: 'Commit ' + commit.sha }] : [];
        }) } : unavailable(),
      };
    }),
    migrations: !recipe.migrations ? null : known(migrations) && typeof migrations.last === 'string' && new RegExp('^[0-9]{' + recipe.migrations.digits + '}$').test(migrations.last)
      ? { kind: 'known', last: migrations.last, pending: list(migrations.pending).flatMap((n) => {
        const digits = typeof n === 'string' ? n.match(new RegExp('^[0-9]{' + recipe.migrations!.digits + '}'))?.[0] : null;
        return digits ? [digits] : [];
      }) } : unavailable(),
    packages: !recipe.packageLock ? null : known(packages) && typeof packages.changed === 'boolean' ? { kind: 'known', changed: packages.changed } : unavailable(),
    health: recipe.checks.map((c) => {
      const h = obj(list(r.health).find((v) => obj(v).id === c.id));
      const state = h.state === 'up' && h.status === 200 ? 'up' : h.state === 'down' ? 'down' : 'unknown';
      return { id: c.id, label: c.label, part: c.part, where: whereOf(c.url), state,
        status: count(h.status, 599) && Number.isInteger(h.status) && h.status >= 100 ? h.status : null,
        ms: count(h.ms, 3_600_000) ? h.ms : null, at: iso(h.at) ? h.at : null,
        detail: state === 'up' ? (c.expect === 'html-references-bundle' ? 'HTTP 200. Bundle references are checked only during deploy.' : null) : state === 'down' ? 'The live check did not pass.' : 'Not available.',
      };
    }),
    steps: recipe.steps.map((s) => ({ n: s.n, title: s.title, change: s.change })),
    origin: { kind: 'live', label: 'Read from this office.' },
  };
  return secretShape(JSON.stringify(out)) ? null : out;
}

/** The live response accepts only reviewed site ids, with no duplicates. */
export function publicStatuses(value: unknown): SiteStatus[] | null {
  if (!Array.isArray(value) || value.length > PUBLIC_RECIPES.length) return null;
  const seen = new Set<string>();
  const out: SiteStatus[] = [];
  for (const raw of value) {
    const recipe = PUBLIC_RECIPES.find((p) => p.id === obj(raw).id);
    if (!recipe || seen.has(recipe.id) || obj(obj(raw).origin).kind !== 'live') return null;
    const status = publicStatus(raw, recipe);
    if (!status) return null;
    seen.add(recipe.id); out.push(status);
  }
  return out;
}
