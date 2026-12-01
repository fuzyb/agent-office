// What the Approvals tray shows, worked out from its input only. Pure, no DOM.
//
// `cards === null` means the feed has no approvals (the API has no approvals model yet): the tray
// says "not in the feed yet" and lists nothing, never a count derived from tasks.
import type { ApprovalCard } from './cards.js';
import { CHECKS, KIND, NOT_IN_FEED, RISK, verdictText, type Tone } from './labels.js';

export interface ItemView {
  id: string;
  kind: { text: string; tone: Tone };
  title: string;
  from: string;
  ownerOnly: boolean;
}

export interface DetailView extends ItemView {
  summary: string;
  hasSummary: boolean;
  chips: { text: string; tone: Tone; role: 'checks' | 'verdict' | 'risk' }[];
  /** "Head 3e72607", or "Head: unknown". */
  head: string;
}

export interface TrayView {
  /** "3 waiting", "nothing waiting", or "not in the feed yet". */
  waiting: string;
  inFeed: boolean;
  items: ItemView[];
  selected: string | null;
  current: DetailView | null;
}

function item(c: ApprovalCard): ItemView {
  return { id: c.id, kind: KIND[c.kind] ?? { text: c.kind, tone: 'quiet' }, title: c.title, from: c.from, ownerOnly: c.ownerOnly || c.risk === 'owner-only' };
}

export function trayView(cards: readonly ApprovalCard[] | null, selected: string | null): TrayView {
  if (cards === null) return { waiting: NOT_IN_FEED, inFeed: false, items: [], selected: null, current: null };
  const items = cards.map(item);
  const pick = cards.find((c) => c.id === selected) ?? cards[0] ?? null;
  return {
    waiting: cards.length ? `${cards.length} waiting` : 'nothing waiting',
    inFeed: true,
    items,
    selected: pick?.id ?? null,
    current: pick
      ? {
          ...item(pick),
          summary: pick.summary ?? 'No plain-language summary was written for this item.',
          hasSummary: pick.summary !== null,
          chips: [
            { ...(CHECKS[pick.checks] ?? CHECKS.unknown), role: 'checks' },
            { ...verdictText(pick.verdict.state, pick.verdict.by), role: 'verdict' },
            { ...(RISK[pick.risk] ?? RISK.unknown), role: 'risk' },
          ],
          head: pick.head ? `Head ${pick.head.slice(0, 7)}` : 'Head: unknown',
        }
      : null,
  };
}
