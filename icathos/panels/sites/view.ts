// What the Sites panel shows, worked out from `SiteStatus` only. Pure, no DOM.
//
// Unknown is said as unknown, with its reason; nothing is guessed. Times are in the owner's zone
// (America/New_York, plan Decision 13).
import type { Fact, HealthStatus, PartStatus, SiteStatus } from '../../sites/status.js';

export type Tone = 'good' | 'bad' | 'warn' | 'running' | 'quiet';

export const TIME_ZONE = 'America/New_York';

/** Why Deploy and Deploy web only are disabled: the panel only reads. */
export const DEPLOY_UNAVAILABLE = "This panel only reads. Deploys come with the deploy runner (S4-D2), after Sky's OK; nothing here deploys, rolls back or runs wrangler.";
export const BACK_UNAVAILABLE = 'There is no map to go back to in this preview.';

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
