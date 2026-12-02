// What the Sites panel shows, worked out from `SiteStatus` only. Pure, no DOM.
//
// Unknown is said as unknown, with its reason; nothing is guessed. Times are in the owner's zone
// (America/New_York, plan Decision 13).
import type { Fact, HealthStatus, PartStatus, RollbackOffer, SiteStatus } from '../../sites/status.js';
import type { SiteOutcome } from './client.js';

export type Tone = 'good' | 'bad' | 'warn' | 'running' | 'quiet';

export const TIME_ZONE = 'America/New_York';

export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';

// ── The buttons (S4-D3) ──────────────────────────────────────────────────────

/** Why the buttons are off when the panel was given no channel to the office. */
export const NO_CHANNEL = 'This view has no channel to the office, so Deploy and Roll back are off. Nothing is sent from here.';
export const WAITING_ANSWER = "Waiting for the office's answer.";
export const MAIN_UNKNOWN = "main is unknown on this PC, so the commit going live can't be named. Fetch main, then read the site again.";
export const NO_WEB_PART = 'This site has no web part to deploy alone.';
/** Under the buttons when they're available: who decides, and that Roll back is only ever offered. */
export const ACTIONS_WHY = "Deploy and Roll back go to the office, which checks it's the owner, from the desktop app, with the typed confirmation. A rollback point is recorded before anything changes; Roll back is only offered, never automatic.";

/** The typed confirmations: the owner route's own rules (src/server/http/routes/icathos-owner.ts and decision K). */
export const deployConfirmText = (siteId: string, sha: string) => `${siteId} ${sha.slice(0, 7)}`;
export const migrateConfirmText = (siteId: string) => `migrate ${siteId} database`;
/** Spaces and case aside, as the route compares. */
export const typedMatches = (typed: string, want: string) => typed.trim().replace(/\s+/g, ' ').toLowerCase() === want.toLowerCase();

export interface ActionsView {
  /** Why each is off, or `null` when it may be clicked. */
  deploy: string | null;
  web: string | null;
  /** Roll back shows only when a rollback point is recorded. */
  rollback: { shown: boolean; disabled: string | null };
  why: string;
}

export function actionsView(s: SiteStatus, unavailable: string | null, busy: boolean): ActionsView {
  const offer = s.rollback ?? null;
  const off = unavailable ?? (busy ? WAITING_ANSWER : null);
  const noMain = s.main.kind === 'known' ? null : MAIN_UNKNOWN;
  return {
    deploy: off ?? noMain,
    web: off ?? noMain ?? (s.parts.some((p) => p.id === 'web') ? null : NO_WEB_PART),
    rollback: { shown: offer !== null, disabled: off },
    why: unavailable ?? (busy ? WAITING_ANSWER : noMain ?? ACTIONS_WHY),
  };
}

export interface SheetLine {
  label: string;
  value: string;
}

export interface DeploySheet {
  title: string;
  lines: SheetLine[];
  /** The full commit going live, as sent. */
  commit: string;
  confirmText: string;
  /** Migrations wait and this deploy would apply them: the second confirmation and the password are asked. */
  migrations: string[];
  migrateText: string;
  notes: string[];
}

/** The Deploy sheet for a site and a scope; `null` when main is unknown (nothing can be named to confirm). */
export function deploySheet(s: SiteStatus, scope: 'all' | 'web'): DeploySheet | null {
  if (s.main.kind !== 'known') return null;
  const sha = s.main.sha;
  const waiting = s.parts
    .filter((p) => scope === 'all' || p.id === 'web')
    .map((p) => `${p.label}: ${p.waiting.kind === 'known' ? (p.waiting.commits.length ? plural(p.waiting.commits.length, 'commit') : 'nothing new') : 'unknown'}`);
  const migrations = scope === 'all' && s.migrations?.kind === 'known' ? s.migrations.pending : [];
  const notes = [
    'A rollback point is recorded for each part before anything changes. If a live check fails afterwards, Roll back is offered; nothing rolls back by itself.',
    ...(migrations.length ? ['The migrations change the production database, and no button rolls them back. The password is used for that one step and kept nowhere: not here, not in the office, not in any record.'] : []),
    ...(scope === 'all' && s.migrations?.kind === 'unknown' ? [`Whether migrations wait is unknown (${s.migrations.reason}); the office checks again and refuses if it can't tell.`] : []),
  ];
  return {
    title: scope === 'all' ? `Deploy ${s.name}` : `Deploy ${s.name}: web only`,
    lines: [
      { label: 'Site', value: `${s.name} (${s.repo})` },
      { label: 'What', value: scope === 'all' ? 'Every part with changes, and migrations if they wait' : 'The web app only: no API, no migrations' },
      { label: 'Going live', value: `main at ${sha.slice(0, 7)}` },
      { label: 'Waiting', value: waiting.join(' · ') || 'unknown' },
      ...(migrations.length ? [{ label: 'Migrations', value: `${plural(migrations.length, 'migration')}: ${migrations.join(', ')}` }] : []),
    ],
    commit: sha,
    confirmText: deployConfirmText(s.id, sha),
    migrations,
    migrateText: migrateConfirmText(s.id),
    notes,
  };
}

/** Whether the Deploy sheet may send: the typed line, and with migrations the second line and a password. */
export function deployReady(sheet: DeploySheet, typed: string, migrateTyped: string, passwordLength: number): boolean {
  if (!typedMatches(typed, sheet.confirmText)) return false;
  if (!sheet.migrations.length) return true;
  return typedMatches(migrateTyped, sheet.migrateText) && passwordLength > 0 && passwordLength <= 200;
}

export interface RollbackSheet {
  title: string;
  lines: SheetLine[];
  confirmText: string;
  notes: string[];
}

/** The Roll back sheet: exactly what the record says it would restore; `null` when nothing is recorded. */
export function rollbackSheet(s: SiteStatus): RollbackSheet | null {
  const offer: RollbackOffer | null = s.rollback ?? null;
  if (!offer) return null;
  return {
    title: `Roll back ${s.name}`,
    lines: [
      { label: 'Undoes', value: `the deploy of ${clock(offer.at)}` },
      ...offer.parts.map((p) => ({ label: p.label, value: `back to version ${p.versionId.slice(0, 8)} (commit ${p.deployedCommit.slice(0, 7)} back to ${p.prevCommit ? p.prevCommit.slice(0, 7) : 'an unrecorded commit'})` })),
    ],
    confirmText: s.id,
    notes: [
      'Each part goes back to the Worker version recorded just before that deploy, then its live checks are asked.',
      ...(offer.migrated ? [`Migrations aren't rolled back: the database stays at migration ${offer.migrated}.`] : []),
      'Roll back is only offered: nothing rolls back by itself.',
    ],
  };
}

const TITLES: Record<string, { text: string; tone: Tone }> = {
  'not-available': { text: 'Not built yet', tone: 'warn' },
  'desktop-only': { text: 'Desktop app only', tone: 'warn' },
  'not-owner': { text: 'Owner only', tone: 'warn' },
  'confirm-mismatch': { text: 'Not confirmed', tone: 'warn' },
  busy: { text: 'Busy', tone: 'warn' },
  'nothing-to-deploy': { text: 'Nothing new to deploy', tone: 'good' },
  'nothing-to-roll-back': { text: 'Nothing to roll back', tone: 'quiet' },
  'check-failed': { text: 'A live check failed', tone: 'bad' },
  failed: { text: 'Failed', tone: 'bad' },
  refused: { text: 'Refused', tone: 'warn' },
  'rate-limited': { text: 'Too many requests', tone: 'warn' },
  network: { text: "Couldn't reach the office", tone: 'bad' },
  'bad-answer': { text: "The answer couldn't be read", tone: 'bad' },
};

/** What the office answered, for the card. Only `ok: true` reads as done. */
export function outcomeView(action: 'deploy' | 'rollback', o: SiteOutcome): { title: string; tone: Tone; text: string; note: string } {
  if (o.kind === 'done') return { title: TITLES[o.code]?.text ?? (action === 'deploy' ? 'Deployed' : 'Rolled back'), tone: 'good', text: o.message, note: '' };
  const t = TITLES[o.code] ?? (/^http-4\d\d$/.test(o.code) ? { text: "The office doesn't take this yet", tone: 'warn' as Tone } : { text: 'Refused', tone: 'warn' as Tone });
  const said = /Nothing was|Already changed|already rolled back/i.test(o.message);
  const note = o.rollbackOffered ? 'Roll back is offered: it is the button below. Nothing rolled back by itself.' : said ? '' : action === 'deploy' ? 'Nothing was deployed.' : 'Nothing was rolled back.';
  return { title: t.text, tone: t.tone, text: o.message, note };
}

export interface Row {
  label: string;
  value: string;
  note: string | null;
  tone: Tone;
}

export interface HealthView {
  id: string;
  label: string;
  where: string;
  text: string;
  tone: Tone;
}

export interface WaitingGroup {
  label: string;
  /** "3 commits", "Nothing waiting", or "Unknown". */
  count: string;
  tone: Tone;
  items: { sha: string; title: string }[];
  /** "and more not listed", or the reason it is unknown; `null` when the list is complete. */
  note: string | null;
}

export interface CardView {
  id: string;
  name: string;
  sub: string;
  readAt: string;
  /** For the list item and the card's chips. */
  healthChip: { text: string; tone: Tone };
  waitingChip: { text: string; tone: Tone };
  live: Row[];
  /** Why the Worker versions are unknown, once for all parts; `null` when every version is known. */
  versionNote: string | null;
  main: string;
  waiting: WaitingGroup[];
  flags: Row[];
  health: HealthView[];
  steps: { n: number; title: string; change: string | null }[];
  fixture: string | null;
}

export interface SitesView {
  title: string;
  cards: CardView[];
  selected: string | null;
  current: CardView | null;
}

export function clock(iso: string | null): string {
  if (!iso) return 'unknown';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'unknown';
  const d = new Date(t);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, month: 'short', day: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day}, ${time}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function healthView(h: HealthStatus): HealthView {
  if (h.state === 'up') return { id: h.id, label: h.label, where: h.where, text: `Up${h.ms !== null ? ` · ${h.ms} ms` : ''}`, tone: 'good' };
  if (h.state === 'down') return { id: h.id, label: h.label, where: h.where, text: `Down · ${h.detail ?? (h.status ? `HTTP ${h.status}` : 'no detail')}`, tone: 'bad' };
  return { id: h.id, label: h.label, where: h.where, text: `Unknown · ${h.detail ?? 'not checked'}`, tone: 'quiet' };
}

function healthChip(s: SiteStatus): { text: string; tone: Tone } {
  const down = s.health.filter((h) => h.state === 'down').length;
  const unknownN = s.health.filter((h) => h.state === 'unknown').length;
  if (s.health.length === 0) return { text: 'No live checks', tone: 'quiet' };
  if (down > 0) return { text: `${plural(down, 'check')} down`, tone: 'bad' };
  if (unknownN === s.health.length) return { text: 'Health unknown', tone: 'quiet' };
  if (unknownN > 0) return { text: `Up · ${unknownN} unknown`, tone: 'warn' };
  return { text: 'All checks up', tone: 'good' };
}

function deployedRow(p: PartStatus): Row {
  const version = p.version.kind === 'known' ? `version ${p.version.id}` : 'version unknown';
  return p.deployed.kind === 'known'
    ? { label: p.label, value: `commit ${p.deployed.sha.slice(0, 7)}`, note: `Worker ${p.worker} · ${version}`, tone: 'good' }
    : { label: p.label, value: 'unknown', note: p.deployed.reason, tone: 'quiet' };
}

function group(p: PartStatus): WaitingGroup {
  const w = p.waiting;
  if (w.kind === 'unknown') return { label: p.label, count: 'Unknown', tone: 'quiet', items: [], note: w.reason };
  if (w.commits.length === 0) return { label: p.label, count: 'Nothing waiting', tone: 'good', items: [], note: null };
  return {
    label: p.label,
    count: `${w.more ? 'over ' : ''}${plural(w.commits.length, 'commit')}`,
    tone: 'warn',
    items: w.commits.slice(0, 6).map((c) => ({ sha: c.sha.slice(0, 7), title: c.title })),
    note: w.more || w.commits.length > 6 ? `and ${w.more ? 'more' : w.commits.length - 6} not listed here` : null,
  };
}

function waitingChip(s: SiteStatus): { text: string; tone: Tone } {
  // The web app ships every commit, so the most any part waits for is the number going live.
  const total = Math.max(0, ...s.parts.map((p) => (p.waiting.kind === 'known' ? p.waiting.commits.length : 0)));
  const migrations = s.migrations?.kind === 'known' ? s.migrations.pending.length : 0;
  const anyUnknown = s.parts.some((p) => p.waiting.kind === 'unknown') || s.migrations?.kind === 'unknown';
  // Never "up to date" while something could not be read.
  if (total === 0 && migrations === 0) return anyUnknown ? { text: 'Waiting: unknown', tone: 'quiet' } : { text: 'Up to date', tone: 'good' };
  const bits = [total > 0 ? `${plural(total, 'commit')} waiting` : null, migrations > 0 ? plural(migrations, 'migration') : null].filter(Boolean);
  return { text: bits.join(' · '), tone: 'warn' };
}

function fact<T>(f: Fact<T> | null, known: (v: T) => Row, label: string): Row | null {
  if (f === null) return null;
  return f.kind === 'known' ? known(f as T) : { label, value: 'unknown', note: f.reason, tone: 'quiet' };
}

function versionNote(s: SiteStatus): string | null {
  for (const p of s.parts) if (p.version.kind === 'unknown') return p.version.reason;
  return null;
}

export function card(s: SiteStatus): CardView {
  const live: Row[] = s.parts.map(deployedRow);
  const db = fact(s.migrations, (m) => ({ label: 'Database', value: `migrations through ${m.last}`, note: null, tone: 'good' }), 'Database');
  if (db) live.push(db);
  live.push(s.state.kind === 'known'
    ? { label: 'Last recorded', value: s.state.updatedAt ?? 'no time recorded', note: 'from the deploy state file', tone: 'quiet' }
    : { label: 'Last recorded', value: 'unknown', note: s.state.reason, tone: 'quiet' });

  const flags: Row[] = [];
  const m = s.migrations;
  if (m) {
    flags.push(m.kind === 'unknown'
      ? { label: 'Migrations', value: 'unknown', note: m.reason, tone: 'quiet' }
      : m.pending.length
        ? { label: 'Migrations', value: `${plural(m.pending.length, 'migration')} waiting`, note: `${m.pending.join(', ')}. Applying one changes the production database, and no button rolls it back.`, tone: 'warn' }
        : { label: 'Migrations', value: 'none waiting', note: null, tone: 'good' });
  }
  const pk = s.packages;
  if (pk) {
    flags.push(pk.kind === 'unknown'
      ? { label: 'Packages', value: 'unknown', note: pk.reason, tone: 'quiet' }
      : pk.changed
        ? { label: 'Packages', value: 'the package lock changed', note: 'A deploy would run npm ci first.', tone: 'warn' }
        : { label: 'Packages', value: 'no change', note: null, tone: 'good' });
  }

  return {
    id: s.id,
    name: s.name,
    sub: `${s.repo} · ${s.branch}`,
    readAt: `Read ${clock(s.readAt)}`,
    healthChip: healthChip(s),
    waitingChip: waitingChip(s),
    live,
    versionNote: versionNote(s),
    main: s.main.kind === 'known'
      ? `main is at ${s.main.sha.slice(0, 7)} on this PC, last fetched ${s.main.fetchedAt ? clock(s.main.fetchedAt) : 'at an unknown time'}. Commits pushed since then don't show.`
      : `main is unknown: ${s.main.reason}`,
    waiting: s.parts.map(group),
    flags,
    health: s.health.map(healthView),
    steps: s.steps,
    fixture: s.origin.kind === 'fixture' ? s.origin.label : null,
  };
}

/** `sites === null`: nothing has been read yet (or this build has no source for it). */
export function sitesView(sites: readonly SiteStatus[] | null, selected: string | null): SitesView {
  if (sites === null) return { title: 'Sites · not read yet', cards: [], selected: null, current: null };
  const cards = sites.map(card);
  const pick = cards.find((c) => c.id === selected) ?? cards[0] ?? null;
  return { title: `Sites · ${plural(cards.length, 'site')}`, cards, selected: pick?.id ?? null, current: pick };
}
