// What the Approvals tray shows, worked out from the API's approvals snapshot only (icathos/api/approvals.ts,
// the contract from fuzyb/agent-office#56; live through the office's feed with S4-M5). Pure, no DOM.
//
// `snapshot === null`, or a snapshot with `inFeed: false`, means the feed has no approvals: the tray says "not in
// the feed yet" and lists nothing, never a count derived from tasks. Unknowns are said plainly.
import type { ReadonlyApproval, ReadonlyApprovalsSnapshot } from '../../api/approvals.js';
import { CHECKS, KIND, NOT_IN_FEED, type Tone } from './labels.js';

export const TIME_ZONE = 'America/New_York';

export interface ItemView {
  id: string;
  kind: { text: string; tone: Tone };
  title: string;
  from: string;
  ownerOnly: boolean;
  held: boolean;
}

export interface DetailView extends ItemView {
  summary: string;
  hasSummary: boolean;
  chips: { text: string; tone: Tone; role: 'checks' | 'verdict' | 'risk' | 'order' }[];
  /** The risk, in the office's plain words; empty when it found none. */
  risks: string[];
  /** Why only the owner may merge it; empty when nothing reserves it. */
  ownerOnlyReasons: string[];
  /** "Held by Sky · Dec 1, 11:15 AM: “Wait for the art review”"; null when not held. */
  held: boolean;
  heldLine: string | null;
  /** "Head 1f3e5a7 · squash only"; null for cards without a pull request. */
  head: string | null;
  /** Decision and spend cards have no buttons (read only in Stage 4). */
  readOnly: boolean;
}

export interface TrayView {
  /** "3 waiting · 1 held", "nothing waiting", or "not in the feed yet". */
  waiting: string;
  inFeed: boolean;
  items: ItemView[];
  selected: string | null;
  current: DetailView | null;
  /** The snapshot's own label when it is FIXTURE data; null for live data. */
  fixture: string | null;
}

const PROVIDER: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

export function clock(iso: string | null): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return 'an unknown time';
  const d = new Date(t);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, month: 'short', day: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day}, ${time}`;
}

function verdict(a: ReadonlyApproval): { text: string; tone: Tone } {
  const v = a.verdict;
  if (!v) return { text: 'Not reviewed yet', tone: 'quiet' };
  const who = v.reviews.map((r) => (r.provider ? `${r.reviewer} (${PROVIDER[r.provider] ?? r.provider})` : r.reviewer));
  if (v.state === 'changes-needed') return { text: `Changes asked by ${who.join(' + ')}`, tone: 'bad' };
  return { text: who.length === 1 ? `Approved by ${who[0]}` : `${who.length} reviews: ${who.join(' + ')}`, tone: 'good' };
}

function item(a: ReadonlyApproval): ItemView {
  return {
    id: a.id,
    kind: KIND[a.kind] ?? { text: a.kind, tone: 'quiet' },
    title: a.title,
    from: a.kind === 'pr' ? `${a.repo} · PR ${a.pr}` : 'A question recorded by the Chief',
    ownerOnly: a.ownerOnly.length > 0,
    held: a.heldBy !== null,
  };
}

function detail(a: ReadonlyApproval): DetailView {
  const chips: DetailView['chips'] = [
    { ...(CHECKS[a.checks] ?? CHECKS.unknown), role: 'checks' },
    { ...verdict(a), role: 'verdict' },
    a.risk.length ? { text: a.risk.length === 1 ? '1 risk noted' : `${a.risk.length} risks noted`, tone: 'warn', role: 'risk' } : { text: 'No risk found', tone: 'good', role: 'risk' },
  ];
  if (a.mergeOrder !== null) chips.push({ text: `Merge order ${a.mergeOrder}`, tone: 'running', role: 'order' });
  const h = a.heldBy;
  return {
    ...item(a),
    summary: a.summary ?? 'No plain-language summary was written for this item.',
    hasSummary: a.summary !== null,
    chips,
    risks: [...a.risk],
    ownerOnlyReasons: [...a.ownerOnly],
    held: h !== null,
    heldLine: h ? `Held by ${h.by} · ${clock(h.at)}${h.reason ? `: “${h.reason}”` : ''}` : null,
    head: a.kind === 'pr' && a.headSha ? `Head ${a.headSha.slice(0, 7)} · squash only` : null,
    readOnly: a.kind !== 'pr',
  };
}

export function trayView(snapshot: ReadonlyApprovalsSnapshot | null, selected: string | null): TrayView {
  const fixture = snapshot && snapshot.origin.kind === 'fixture' ? snapshot.origin.label : null;
  if (!snapshot || !snapshot.inFeed) return { waiting: NOT_IN_FEED, inFeed: false, items: [], selected: null, current: null, fixture };
  const list = snapshot.approvals;
  const pick = list.find((a) => a.id === selected) ?? list[0] ?? null;
  const held = list.filter((a) => a.heldBy !== null).length;
  const open = list.length - held;
  return {
    waiting: list.length ? `${open} waiting${held ? ` · ${held} held` : ''}` : 'nothing waiting',
    inFeed: true,
    items: list.map(item),
    selected: pick?.id ?? null,
    current: pick ? detail(pick) : null,
    fixture,
  };
}
