// FIXTURE DATA for the Sites panel's preview and screenshots. Galexii's real recipe (public facts)
// with MADE-UP readings: the commits, titles, times and health answers are samples, not read from
// anywhere. Every status built here says `origin.kind: 'fixture'`.

import { GALEXII } from './recipes/galexii.js';
import { stepsOf, unknown, unreadStatus, VERSION_UNKNOWN, whereOf, type SiteStatus } from './status.js';

export const FIXTURE_SITES_LABEL = 'FIXTURE: sample site readings, not read from this PC or the live sites';
const origin = { kind: 'fixture' as const, label: FIXTURE_SITES_LABEL };

/** 2026-12-01 12:30 in New York, as the other Icathos fixtures. */
const NOW = Date.parse('2026-12-01T17:30:00.000Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const check = (id: string) => GALEXII.checks.find((c) => c.id === id)!;

function health(id: string, state: 'up' | 'down' | 'unknown', status: number | null, ms: number | null, detail: string | null) {
  const c = check(id);
  return { id: c.id, label: c.label, part: c.part, where: whereOf(c.url), state, status, ms, at: state === 'unknown' ? null : at(1), detail };
}

/** Galexii with work waiting: three web commits (one touches the API), one migration, healthy. */
export const FIXTURE_GALEXII: SiteStatus = {
  id: GALEXII.id, name: GALEXII.name, repo: GALEXII.repo, branch: GALEXII.branch, readAt: at(1), origin,
  main: { kind: 'known', sha: 'f1c2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4', fetchedAt: at(14) },
  state: { kind: 'known', updatedAt: '2026-11-30T21:04:12' },
  parts: [
    {
      id: 'api', label: 'API', worker: 'ao-hq-001-api', deployed: { kind: 'known', sha: '9e8d7c6' }, version: unknown(VERSION_UNKNOWN),
      waiting: { kind: 'known', more: false, commits: [{ sha: 'f1c2a3b', title: 'Sample: creator payouts list pages by month' }] },
    },
    {
      id: 'web', label: 'Web app', worker: 'galexii-web', deployed: { kind: 'known', sha: '9e8d7c6' }, version: unknown(VERSION_UNKNOWN),
      waiting: {
        kind: 'known', more: false, commits: [
          { sha: 'f1c2a3b', title: 'Sample: creator payouts list pages by month' },
          { sha: 'a7b8c9d', title: 'Sample: glass cards on the studio home (option B)' },
          { sha: '4d5e6f7', title: 'Sample: fix the sign-in button focus ring' },
        ],
      },
    },
  ],
  migrations: { kind: 'known', last: '0044', pending: ['0045_sample_payout_months'] },
  packages: { kind: 'known', changed: false },
  health: [
    health('api-health', 'up', 200, 182, null),
    health('db-health', 'up', 200, 240, null),
    health('app', 'up', 200, 95, null),
    health('workers-dev', 'up', 200, 110, null),
  ],
  steps: stepsOf(GALEXII),
};

/**
 * Galexii just deployed (f1c2a3b), with the database check failing: the moment Roll back is offered. The rollback
 * point is a sample: made-up Worker version ids, as the runner would have recorded them before the deploy.
 */
export const FIXTURE_GALEXII_DOWN: SiteStatus = {
  ...FIXTURE_GALEXII,
  parts: FIXTURE_GALEXII.parts.map((p) => ({ ...p, deployed: { kind: 'known', sha: 'f1c2a3b' }, waiting: { kind: 'known', commits: [], more: false } })),
  migrations: { kind: 'known', last: '0045', pending: [] },
  rollback: {
    runId: 'galexii-fixture-run', at: at(6), migrated: '0045',
    parts: [
      { part: 'api', label: 'API', versionId: '5a6b7c8d-1111-4111-8111-111111111111', deployedCommit: 'f1c2a3b', prevCommit: '9e8d7c6' },
      { part: 'web', label: 'Web app', versionId: '9d8c7b6a-2222-4222-8222-222222222222', deployedCommit: 'f1c2a3b', prevCommit: '9e8d7c6' },
    ],
  },
  health: [
    health('api-health', 'up', 200, 175, null),
    health('db-health', 'down', 200, 2210, 'The database answered "down".'),
    health('app', 'up', 200, 88, null),
    health('workers-dev', 'unknown', null, null, 'No answer in 10 s.'),
  ],
};

/** Galexii when this PC can't read it: every fact unknown, with its reason. */
export const FIXTURE_GALEXII_UNREAD: SiteStatus = unreadStatus(GALEXII, at(1), 'The site folder is not set on this PC.', origin);
