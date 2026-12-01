/**
 * What the archipelago says in words, over the 3D: a label over each island (its floor's name, and who's
 * there doing what), and the floors panel down the right with the building's totals at its head. Plain
 * HTML (crisp at any zoom, and no draw calls), every number straight from the floors the office sends.
 * A click on a label or a row goes to that floor, as a click on its island does.
 */
import './ui.css';
import { h } from '../../ui/dom';
import { STATE, clearOf, totals, type Box, type Island } from './layout';

/** How a floor's workers read, briefly: "3 workers · 1 needs you", "cloning 40%", "nobody here". */
export function line(isl: Pick<Island, 'floor' | 'state'>): string {
  const f = isl.floor;
  if (f.cloning) return f.clone?.percent !== undefined ? `cloning ${Math.round(f.clone.percent)}%` : 'cloning';
  if (!f.workers) return f.people ? `${f.people} here · no workers` : 'no workers';
  const bits = [`${f.workers} worker${f.workers === 1 ? '' : 's'}`];
  if (f.waiting) bits.push(`${f.waiting} need${f.waiting === 1 ? 's' : ''} you`);
  else if (f.busy) bits.push(`${f.busy} at work`);
  return bits.join(' · ');
}

export class ArchipelagoUi {
  readonly root = h('div.arch-ui.hidden', { 'aria-hidden': 'true' });
  private readonly labelsEl = h('div.arch-labels');
  private readonly panel = h('aside.arch-panel', { 'aria-label': 'Floors' });
  private labels: HTMLElement[] = [];

  constructor(private readonly go: (floorId: string) => void) {
    this.root.append(this.labelsEl, this.panel);
    document.body.append(this.root);
  }

  show(on: boolean) {
    this.root.classList.toggle('hidden', !on);
    // The floor's own HUD (I5) is about one floor: it steps aside while every floor is shown.
    document.body.classList.toggle('archipelago-on', on);
    this.root.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  /** Writes the labels and the panel for these islands; `current` is the floor you're on. */
  render(islands: readonly Island[], current: string | null) {
    const t = totals(islands.map((i) => i.floor));
    this.labels = islands.map((isl) => {
      const color = STATE[isl.state].color;
      const el = h(
        'button.arch-label',
        { type: 'button', title: `Go to ${isl.floor.name}`, style: `--state:${color}`, onclick: () => this.go(isl.floor.id) },
        h('span.arch-name', {}, isl.floor.name),
        h('span.arch-line', {}, line(isl)),
      );
      el.classList.toggle('here', isl.floor.id === current);
      return el;
    });
    this.labelsEl.replaceChildren(...this.labels);
    const rows = islands.map((isl) =>
      h(
        'button.arch-row',
        { type: 'button', class: isl.floor.id === current ? 'here' : '', disabled: !!isl.floor.cloning, onclick: () => this.go(isl.floor.id) },
        h('span.arch-row-name', {}, isl.floor.name, isl.floor.id === current ? h('span.arch-you', {}, 'you') : null),
        h('span.arch-row-line', {}, line(isl)),
        h('span.arch-state', { style: `--state:${STATE[isl.state].color}` }, STATE[isl.state].label),
      ),
    );
    this.panel.replaceChildren(
      h(
        'div.arch-head',
        {},
        h('div.arch-title', {}, '🏝️ All floors'),
        h(
          'div.arch-totals',
          {},
          h('span', {}, h('b', {}, String(t.workers)), ` worker${t.workers === 1 ? '' : 's'}`),
          h('span', {}, h('b', {}, String(t.busy)), ' at work'),
          h('span', { class: t.waiting ? 'arch-alert' : '' }, h('b', {}, String(t.waiting)), ' waiting on you'),
        ),
      ),
      h('div.arch-rows', {}, ...rows),
      h('div.arch-foot', {}, islands.length ? 'Click an island or a floor to go there' : 'No floors yet: add a project in the elevator'),
    );
  }

  /** Puts each label over its island: `at(i)` is where island i's label goes on screen (pixels), or null off it. */
  place(at: (i: number) => { x: number; y: number } | null) {
    // What a label mustn't slide under: the floors panel, and the hint bar while it's showing.
    const over: Box[] = [this.panel.getBoundingClientRect()];
    const hint = document.getElementById('hint');
    if (hint && !hint.classList.contains('hidden')) over.push(hint.getBoundingClientRect());
    this.labels.forEach((el, i) => {
      const p = at(i);
      // Centred over its spot and standing on it (as the transform below puts it).
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const shown = !!p && clearOf({ left: p.x - w / 2, right: p.x + w / 2, top: p.y - h, bottom: p.y }, over);
      el.style.visibility = shown ? '' : 'hidden';
      if (p) el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    });
  }

  dispose() {
    this.root.remove();
  }
}
