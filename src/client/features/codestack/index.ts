/**
 * The code stack (I9): every line of text on each project's main branch, printed out (50 lines a page,
 * 0.004 in a sheet, 5 lb a ream). The office counts it (server/codestack.ts) and sends it again when
 * it changes; this shows it:
 *
 * - a card in the Commander view (and over the Archipelago), "Code stack: 3.3 ft · 99 lb · 9,900 pages",
 *   with today's change, that opens out to every project's own;
 * - on the Icathos map, a stack of stone tablets beside the island's obelisk, as tall as the floor's
 *   own code printed out, that grows as merges land, with a burst off the top as it passes each foot.
 *
 * Icathos lite (world/icathos/motion.ts) shows the card only; with reduced motion there's no burst.
 */
import type { CodeStackState } from '../../../shared/protocol';
import { paper } from '../../../shared/codestack';
import type { Ctx } from '../../core/context';
import type { Parts } from '../../core/parts';
import { store } from '../../state';
import { $ } from '../../ui/dom';
import { icathosLite } from '../../world/icathos/motion';
import { CodeStackCard } from './ui';
import { TabletStack } from './world';

export type CodeStackParts = Pick<Parts, 'worlds' | 'commander' | 'archipelago'>;

/** Where the tablets stand from the obelisk's middle (m): beside it, clear of its stepped base. */
const BESIDE = { x: 3.4, z: 0.6 };

const reduce = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

export function installCodeStack(ctx: Ctx, parts: CodeStackParts) {
  const card = new CodeStackCard();
  $('hud').append(card.el);
  const stack = new TabletStack();
  /** Each floor's whole feet the last time they were shown, for the burst as it passes another. */
  const feetSeen = new Map<string, number>();

  /** Stands the tablets by the obelisk of the map you're on, if it's Icathos (and not lite). */
  function place() {
    const plan = store.plan();
    const obelisk = plan.style === 'icathos' ? plan.config?.props?.find((p) => p.kind === 'obelisk') : undefined;
    if (!obelisk || icathosLite()) {
      stack.group.removeFromParent();
      return;
    }
    stack.group.position.set(obelisk.x + BESIDE.x, 0, obelisk.z + BESIDE.z);
    // In the world's own group: shown and hidden with it (off up on the roof), gone with it.
    const group = parts.worlds.world().group;
    if (stack.group.parent !== group) group.add(stack.group);
  }

  /** The card, and this floor's stack, from the latest counts. */
  function render() {
    const state = store.codeStack;
    card.render(state, store.floor);
    const here = state.floors.find((f) => f.id === store.floor);
    if (!here || !here.countedAt || here.error) return stack.set(0);
    const feet = paper(here.lines).feet;
    stack.set(feet);
    const whole = Math.floor(feet);
    const before = feetSeen.get(here.id);
    feetSeen.set(here.id, whole);
    // Passed another foot since it was last shown (not on first sight): a burst, unless motion's reduced.
    if (before !== undefined && whole > before && stack.group.parent && !reduce?.matches) stack.burst();
  }

  store.on('codestack', render);
  store.on('floor', () => {
    place();
    render();
  });
  store.on('map', () => {
    place();
    render();
  });

  // The counts as they are now, for a page that's just come in; after this the office sends each change.
  async function load() {
    try {
      const res = await fetch('/api/codestack', { cache: 'no-store' });
      if (!res.ok) return;
      store.codeStack = (await res.json()) as CodeStackState;
      store.emit('codestack');
    } catch {
      // the card says "counting…" until the office sends them
    }
  }
  void load();

  // In the card, keys are the card's (Tab, Enter, Space): the office's own keys leave you be.
  ctx.keys.add('guard', (e) => !!(e.target as Element | null)?.closest?.('#codestack-card'));

  let litePlaced = icathosLite();
  let sinceLite = 0;
  ctx.ticks.add('hud', ({ dt }) => {
    card.show(parts.commander.active() || parts.archipelago.active());
    // Icathos lite switched (looked at once a second): the tablets come or go with it.
    sinceLite += dt;
    if (sinceLite > 1) {
      sinceLite = 0;
      const lite = icathosLite();
      if (lite !== litePlaced) {
        litePlaced = lite;
        place();
      }
    }
    stack.update(dt);
  });

  place();
  return { card, stack };
}
