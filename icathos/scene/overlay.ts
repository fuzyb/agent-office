// HTML over the map: each unit's name under it (a button, so units can be chosen by keyboard too), the selected
// unit's last message in a bubble over its head, as in the mockup, and (Stage 3) a short bubble over any unit the
// moment the feed reports a new message from it, plus the pause chips. Crisp text, zero draw calls.
//
// Nothing here appears by itself: a speech bubble needs a message the feed sent (a `worker.message` event changing
// the worker's last message); a pause chip needs a track stream that carries Pause and its report.
import * as THREE from 'three';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import { heightToWorld } from './iso.js';
import { STATE_LABEL, shownState } from './palette.js';

/** How long the bubble over a unit that has just spoken stays, in seconds. */
export const SPOKE_SECONDS = 6;

export interface OverlayOptions {
  /**
   * Stage 3's Pause is in the feed: a track stream is present (track/source.ts). Only then is a reported `paused`
   * shown (a chip, and its message), and are pause requests shown as "pausing". Without it, Stage 2's rule stands.
   */
  pauseShown: boolean;
  /** Workers whose pause was asked for while mid-turn (the track's `pausing`). */
  pausing: ReadonlySet<string>;
}

export interface Overlay {
  element: HTMLElement;
  sync(snapshot: Snapshot, opts?: OverlayOptions): void;
  /** A unit has just spoken (its last message changed through an event): its bubble shows for SPOKE_SECONDS. */
  spoke(id: string, now: number): void;
  /** Reposition everything for this frame. */
  place(anchor: (id: string) => THREE.Vector3 | null, toScreen: (p: THREE.Vector3) => { x: number; y: number }, selected: string | null, now?: number): void;
  /** Units with a "just spoke" bubble showing now (tests and the test hooks). */
  speaking(): string[];
}

/**
 * A unit's speech bubble text, under the Stage 2 eligibility (owner 7320139175, the same rule the unit card keeps):
 * only a worker in a shown state (working, needs you, done) has its message shown. A paused worker's message stays
 * hidden too, as on the unit card, until the panels' Stage 3 Pause UI shows it there; the map shows its pause chip.
 */
export function bubbleText(u: { readonly state: string; readonly lastMessage: string | null }): string | null {
  return shownState(u.state) && u.lastMessage ? u.lastMessage : null;
}

/** The pause chip over a unit, or null: only while Pause is in the feed. */
export function pauseChip(u: { readonly id: string; readonly state: string }, opts: OverlayOptions): string | null {
  if (!opts.pauseShown) return null;
  if (u.state === 'paused') return '⏸ Paused';
  if (opts.pausing.has(u.id)) return 'Pausing after this turn';
  return null;
}

const LABEL_DROP = 20; // px under the feet, as in the mockup
const BUBBLE_RISE = heightToWorld(92 - 20); // the mockup's bubble sits 92 px above the unit's base
const CHIP_DROP = LABEL_DROP + 20; // px under the feet: just under the unit's own name label
const NO_PAUSE: OverlayOptions = { pauseShown: false, pausing: new Set() };

export function createOverlay(onPick: (id: string) => void): Overlay {
  const el = document.createElement('div');
  el.className = 'ic-overlay';
  const labels = new Map<string, HTMLButtonElement>();
  const chips = new Map<string, HTMLDivElement>();
  const spokeBubbles = new Map<string, { el: HTMLDivElement; until: number }>();
  const bubble = document.createElement('div');
  bubble.className = 'ic-bubble';
  bubble.setAttribute('role', 'status');
  bubble.hidden = true;
  el.appendChild(bubble);
  let snap: Snapshot | null = null;
  let opts: OverlayOptions = NO_PAUSE;
  let lastNow = 0;
  const v = new THREE.Vector3();

  const workerOf = (id: string) => snap?.workers.find((x) => x.id === id);

  return {
    element: el,
    sync(s, o = NO_PAUSE) {
      snap = s;
      opts = o;
      const ids = new Set(s.workers.map((u) => u.id));
      for (const u of s.workers) {
        let b = labels.get(u.id);
        if (!b) {
          b = document.createElement('button');
          b.type = 'button';
          b.className = 'ic-label';
          b.addEventListener('click', () => onPick(u.id));
          el.appendChild(b);
          labels.set(u.id, b);
        }
        b.textContent = u.name;
        const shown = shownState(u.state);
        const chip = pauseChip(u, opts);
        const said = shown ? `, ${STATE_LABEL[shown].toLowerCase()}` : chip ? `, ${chip.replace('⏸ ', '').toLowerCase()}` : '';
        b.setAttribute('aria-label', `${u.name}${said}. Select`);
        b.dataset.unit = u.id;
        b.classList.toggle('ic-label--paused', chip !== null);
        let c = chips.get(u.id);
        if (chip) {
          if (!c) {
            c = document.createElement('div');
            c.className = 'ic-chip';
            c.setAttribute('aria-hidden', 'true');
            el.appendChild(c);
            chips.set(u.id, c);
          }
          c.textContent = chip;
          c.classList.toggle('ic-chip--pausing', u.state !== 'paused');
        } else if (c) {
          c.remove();
          chips.delete(u.id);
        }
      }
      for (const [id, b] of labels) if (!ids.has(id)) b.dataset.leaving = '1';
      for (const [id, c] of chips) {
        if (!ids.has(id)) {
          c.remove();
          chips.delete(id);
        }
      }
    },
    spoke(id, now) {
      const u = workerOf(id);
      const text = u ? bubbleText(u) : null;
      if (!text) return; // a message the eligibility rule hides is not shown here either
      let sb = spokeBubbles.get(id);
      if (!sb) {
        const b = document.createElement('div');
        b.className = 'ic-bubble ic-bubble--spoke';
        b.setAttribute('role', 'status');
        el.appendChild(b);
        sb = { el: b, until: 0 };
        spokeBubbles.set(id, sb);
      }
      sb.el.textContent = text;
      sb.until = now + SPOKE_SECONDS;
    },
    speaking() {
      return [...spokeBubbles].filter(([, s]) => s.until > lastNow).map(([id]) => id);
    },
    place(anchor, toScreen, selected, now = lastNow) {
      lastNow = now;
      for (const [id, b] of labels) {
        const a = anchor(id);
        if (!a) {
          b.remove();
          labels.delete(id);
          continue;
        }
        const p = toScreen(v.set(a.x, 0, a.z));
        b.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y + LABEL_DROP)}px) translate(-50%, -50%)`;
        b.classList.toggle('ic-label--on', id === selected);
      }
      for (const [id, c] of chips) {
        const a = anchor(id);
        c.hidden = !a;
        if (!a) continue;
        const p = toScreen(v.set(a.x, 0, a.z));
        c.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y + CHIP_DROP)}px) translate(-50%, -50%)`;
      }
      // a unit that has just spoken: its bubble, for SPOKE_SECONDS (the selected one shows its own, below)
      for (const [id, s] of [...spokeBubbles]) {
        const a = anchor(id);
        const u = workerOf(id);
        const text = u ? bubbleText(u) : null;
        if (!a || !text || s.until <= now || id === selected) {
          s.el.hidden = true;
          if (!a || s.until <= now) {
            s.el.remove();
            spokeBubbles.delete(id);
          }
          continue;
        }
        s.el.hidden = false;
        s.el.textContent = text;
        const p = toScreen(v.set(a.x, BUBBLE_RISE, a.z));
        s.el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
      }
      const u = selected ? workerOf(selected) : undefined;
      const a = selected ? anchor(selected) : null;
      const text = u ? bubbleText(u) : null;
      if (!u || !a || !text) {
        bubble.hidden = true;
        bubble.textContent = '';
        return;
      }
      bubble.hidden = false;
      bubble.textContent = text;
      const p = toScreen(v.set(a.x, BUBBLE_RISE, a.z));
      bubble.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    },
  };
}
