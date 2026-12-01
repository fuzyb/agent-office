// HTML over the map: each unit's name under it (a button, so units can be chosen by keyboard too) and the
// selected unit's last message in a bubble over its head, as in the mockup. Crisp text, zero draw calls.
import * as THREE from 'three';
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import { heightToWorld } from './iso.js';
import { STATE_LABEL, shownState } from './palette.js';

export interface Overlay {
  element: HTMLElement;
  sync(snapshot: Snapshot): void;
  /** Reposition everything for this frame. */
  place(anchor: (id: string) => THREE.Vector3 | null, toScreen: (p: THREE.Vector3) => { x: number; y: number }, selected: string | null): void;
}

const LABEL_DROP = 20; // px under the feet, as in the mockup
const BUBBLE_RISE = heightToWorld(92 - 20); // the mockup's bubble sits 92 px above the unit's base

export function createOverlay(onPick: (id: string) => void): Overlay {
  const el = document.createElement('div');
  el.className = 'ic-overlay';
  const labels = new Map<string, HTMLButtonElement>();
  const bubble = document.createElement('div');
  bubble.className = 'ic-bubble';
  bubble.setAttribute('role', 'status');
  bubble.hidden = true;
  el.appendChild(bubble);
  let snap: Snapshot | null = null;
  const v = new THREE.Vector3();

  return {
    element: el,
    sync(s) {
      snap = s;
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
        b.setAttribute('aria-label', `${u.name}${shown ? `, ${STATE_LABEL[shown].toLowerCase()}` : ''}. Select`);
        b.dataset.unit = u.id;
      }
      for (const [id, b] of labels) if (!ids.has(id)) b.dataset.leaving = '1';
    },
    place(anchor, toScreen, selected) {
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
      const u = selected ? snap?.workers.find((x) => x.id === selected) : undefined;
      const a = selected ? anchor(selected) : null;
      if (!u || !a || !u.lastMessage) {
        bubble.hidden = true;
        return;
      }
      bubble.hidden = false;
      bubble.textContent = u.lastMessage;
      const p = toScreen(v.set(a.x, BUBBLE_RISE, a.z));
      bubble.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    },
  };
}
