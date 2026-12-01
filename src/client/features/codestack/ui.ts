import './ui.css';
import { fmtFeet, fmtInt, fmtToday, paper } from '../../../shared/codestack';
import type { CodeStackFloor, CodeStackState } from '../../../shared/protocol';
import { h } from '../../ui/dom';

// The code stack's card in the Commander view: "Code stack: 3.3 ft · 99 lb · 9,900 pages", the change
// today under it, and a button that opens it out to every project's own.

/** "3.3 ft · 99 lb · 9,900 pages" */
export function summary(lines: number): string {
  const p = paper(lines);
  return `${fmtFeet(p.feet)} · ${fmtInt(p.pounds)} lb · ${fmtInt(p.pages)} pages`;
}

/** The pages a floor has gained (or lost) today. */
export const todayPages = (f: Pick<CodeStackFloor, 'lines' | 'todayStart'>) => paper(f.lines).pages - paper(f.todayStart).pages;

/** Every counted floor's lines, and their pages today, added up. */
export function totals(state: CodeStackState): { lines: number; today: number; counted: number } {
  const counted = state.floors.filter((f) => f.countedAt > 0 && !f.error);
  return { lines: counted.reduce((n, f) => n + f.lines, 0), today: counted.reduce((n, f) => n + todayPages(f), 0), counted: counted.length };
}

export class CodeStackCard {
  readonly el: HTMLElement;
  private head: HTMLButtonElement;
  private list: HTMLUListElement;
  private open = false;

  constructor() {
    this.list = h('ul.cs-list', { id: 'codestack-list' }) as HTMLUListElement;
    this.list.hidden = true;
    this.head = h('button.cs-head', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'codestack-list', onclick: () => this.toggle() }) as HTMLButtonElement;
    this.el = h('section.cs-card', { id: 'codestack-card', 'aria-label': 'Code stack: every project printed out' }, this.head, this.list);
    this.el.hidden = true;
  }

  show(on: boolean) {
    if (this.el.hidden === !on) return;
    this.el.hidden = !on;
  }

  private toggle() {
    this.open = !this.open;
    this.head.setAttribute('aria-expanded', String(this.open));
    this.list.hidden = !this.open;
    const chev = this.head.querySelector('.cs-chev');
    if (chev) chev.textContent = this.open ? '▾' : '▸';
  }

  render(state: CodeStackState, here: string | null) {
    const t = totals(state);
    this.head.replaceChildren(
      h('span.cs-label', {}, 'Code stack'),
      h('span.cs-sum', {}, t.counted ? summary(t.lines) : 'counting…'),
      h('span.cs-today', { class: t.today > 0 ? 'up' : '' }, t.counted ? fmtToday(t.today) : ''),
      h('span.cs-chev', { 'aria-hidden': 'true' }, this.open ? '▾' : '▸'),
    );
    this.head.title = 'Every line of text on each project’s main branch, printed at 50 lines a page: open for each project';
    this.list.replaceChildren(
      ...state.floors.map((f) =>
        h(
          `li.cs-floor${f.id === here ? '.here' : ''}`,
          {},
          h('span.cs-name', {}, f.name),
          f.error
            ? h('span.cs-err', { title: f.error }, 'not counted')
            : f.countedAt
              ? h('span.cs-nums', { title: `${fmtInt(f.lines)} lines in ${fmtInt(f.files)} files on ${f.ref ?? 'main'}${f.commit ? ` (${f.commit.slice(0, 7)})` : ''}` }, summary(f.lines), h('span.cs-today', { class: todayPages(f) > 0 ? 'up' : '' }, fmtToday(todayPages(f))))
              : h('span.cs-nums', {}, 'counting…'),
        ),
      ),
    );
  }
}
