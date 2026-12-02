// The Sites panel (Stage 4: S4-D1 read, S4-D3 the buttons): one card per website, laid out in the Approvals screen's
// language: a header (the ICATHOS mark, "Sites · …", Back to map), a list of sites, and the selected site's card.
// The card shows the live version, what is waiting on main, the live checks, how a deploy runs, and Deploy, Deploy web
// only and Roll back.
//
//   const panel = mountSites(host, { onBack, channel: siteChannel(fetch.bind(window)) });
//   panel.update(statuses);   // SiteStatus[] from icathos/sites (read.ts), or null when none was read
//
// The buttons send the owner route's `site.deploy` and `site.rollback` through `channel` (client.ts); without one
// they're off, with why. Each opens a confirmation sheet first: the site and the commit going live typed exactly,
// and for migrations a second line and the database password, in a masked field that is cleared as it sends and
// kept nowhere (Decision 17 (a)). Roll back shows only when a rollback point is recorded, and is only ever offered.
// Every answer is shown in the office's words; nothing reads as done unless the office says `ok: true`.
import type { SiteStatus } from '../../sites/status.js';
import type { SiteChannel, SiteCommand, SiteOutcome } from './client.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import {
  actionsView, BACK_UNAVAILABLE, deployReady, deploySheet, NO_CHANNEL, outcomeView, rollbackSheet, sitesView, typedMatches,
  type CardView, type Row, type SheetLine,
} from './view.js';

export interface SitesOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  /** Where Deploy and Roll back go; without one, the buttons are off with the reason. */
  channel?: SiteChannel;
  reducedMotion?: boolean;
  /** A line for the foot, e.g. the preview's "the office's answers are simulated". */
  note?: string;
}

export interface SitesPanel {
  readonly root: HTMLElement;
  update(sites: readonly SiteStatus[] | null): void;
  readonly selected: string | null;
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'ics-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

const chip = (text: string, tone: string, role: string) => h('span', { class: 'ics-chip', 'data-tone': tone, 'data-role': role }, text);

function rowEl(r: Row): HTMLElement {
  return h(
    'div',
    { class: 'ics-row' },
    h('span', { class: 'ics-row-label' }, r.label),
    h('span', { class: 'ics-row-value', 'data-tone': r.tone }, r.value),
    r.note ? h('span', { class: 'ics-row-note' }, r.note) : null,
  );
}

function section(title: string, ...children: (Node | null)[]): HTMLElement {
  return h('section', { class: 'ics-sec' }, h('h3', { class: 'ics-sec-title' }, title), ...children);
}

const linesEl = (lines: SheetLine[]) => h('dl', { class: 'ics-sheet-lines' }, ...lines.flatMap((l) => [h('dt', {}, l.label), h('dd', {}, l.value)]));

type Action = 'deploy' | 'deploy-web' | 'rollback';

export function mountSites(host: HTMLElement, opts: SitesOptions = {}): SitesPanel {
  let sites: readonly SiteStatus[] | null = null;
  let selected: string | null = null;
  /** The site a command is waiting on, if any. */
  let busy: string | null = null;
  /** The office's last answer for each site, shown on its card. Never holds a command or a password. */
  const answers = new Map<string, { action: 'deploy' | 'rollback'; outcome: SiteOutcome }>();
  const unavailable = !opts.channel ? NO_CHANNEL : 'unavailable' in opts.channel ? opts.channel.unavailable : null;

  const h1 = h('h1', { class: 'ics-h1' });
  const readAt = h('span', { class: 'ics-read' });
  const backNote = h('span', { class: 'ics-sr', id: uid('ics-back-why') });
  const back = h('button', { type: 'button', class: 'ics-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });
  const header = h(
    'header',
    { class: 'ics-head' },
    h('div', { class: 'ics-brand' }, mark(), h('span', { class: 'ics-wordmark' }, 'ICATHOS')),
    h1,
    h('div', { class: 'ics-spacer' }),
    readAt,
    back,
    backNote,
  );

  const list = h('nav', { class: 'ics-list', 'aria-label': 'Sites' });

  const name = h('h2', { class: 'ics-title', id: 'ics-card-title' });
  const sub = h('div', { class: 'ics-sub' });
  const chips = h('div', { class: 'ics-chips' });
  const liveRows = h('div', { class: 'ics-rows' });
  const versionNote = h('p', { class: 'ics-note' });
  const mainNote = h('p', { class: 'ics-main' });
  const waitingBox = h('div', { class: 'ics-waiting' });
  const flagRows = h('div', { class: 'ics-rows ics-flags' });
  const healthRows = h('ul', { class: 'ics-health' });
  const stepList = h('ol', { class: 'ics-steps' });
  const stepsBox = h('details', { class: 'ics-how' }, h('summary', {}, 'How a deploy runs'), stepList);
  const why = h('p', { class: 'ics-why', id: uid('ics-actions-why') });
  const deploy = h('button', { type: 'button', class: 'ics-btn ics-btn-gold', 'data-action': 'deploy' }, 'Deploy');
  const webOnly = h('button', { type: 'button', class: 'ics-btn', 'data-action': 'deploy-web' }, 'Deploy web only');
  const rollbackBtn = h('button', { type: 'button', class: 'ics-btn ics-btn-warn', 'data-action': 'rollback', hidden: true }, 'Roll back');
  const result = h('div', { class: 'ics-result', role: 'status', 'aria-live': 'polite', hidden: true });

  const card = h(
    'article',
    { class: 'ics-card', 'aria-labelledby': 'ics-card-title' },
    h('div', { class: 'ics-card-head' }, h('div', {}, name, sub), chips),
    h(
      'div',
      { class: 'ics-grid' },
      section('Live version', liveRows, versionNote),
      section('Waiting on main', mainNote, waitingBox, flagRows),
      section('Live checks', healthRows, h('p', { class: 'ics-note' }, 'Public GETs only: no sign-in, no cookies, redirects not followed.')),
    ),
    stepsBox,
    h('div', { class: 'ics-actions' }, deploy, webOnly, rollbackBtn),
    why,
    result,
  );

  const empty = h(
    'section',
    { class: 'ics-empty', hidden: true },
    h('h2', { class: 'ics-title' }, 'No site has been read yet'),
    h('p', { class: 'ics-summary' }, "When the office reads a site, its card shows here: the live version, what's waiting on main, and its live checks."),
    h('p', { class: 'ics-why' }, 'Nothing can be deployed or rolled back from here until a site is read.'),
  );

  // The confirmation sheet (one at a time).
  const sheet = h('div', { class: 'ics-sheet', hidden: true });

  const body = h('div', { class: 'ics-body' }, list, card, empty);
  const origin = h('span', { class: 'ics-origin' });
  const foot = h(
    'p',
    { class: 'ics-foot' },
    origin,
    opts.note ? h('span', { class: 'ics-origin', 'data-role': 'note' }, opts.note) : null,
    h('span', {}, 'Read from the deploy state file, read-only git on this PC and public GETs. Deploy and Roll back go to the office, which decides; only its answer counts.'),
  );
  const root = h('section', { class: 'ics-sites', 'aria-label': 'Sites', 'data-icathos-sites': '' }, header, body, foot, sheet);
  root.classList.toggle('ics-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  let listKey = '';
  let opener: HTMLElement | null = null;

  const current = (): SiteStatus | null => sites?.find((s) => s.id === selected) ?? null;

  function closeSheet(): void {
    // Whatever was typed (the password included) goes with the sheet's fields.
    sheet.replaceChildren();
    sheet.hidden = true;
    opener?.focus();
    opener = null;
  }

  async function send(siteId: string, action: 'deploy' | 'rollback', command: SiteCommand): Promise<void> {
    if (!opts.channel || 'unavailable' in opts.channel) return;
    busy = siteId;
    render();
    const outcome = await opts.channel.send(command);
    answers.set(siteId, { action, outcome });
    busy = null;
    render();
  }

  function field(label: string, input: HTMLInputElement): HTMLElement {
    return h('label', { class: 'ics-field' }, h('span', {}, label), input);
  }

  function textInput(fieldName: string, type: 'text' | 'password' = 'text'): HTMLInputElement {
    return h('input', { class: 'ics-input', type, 'data-field': fieldName, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', ...(type === 'password' ? { maxlength: '200' } : {}) }) as HTMLInputElement;
  }

  function openSheet(action: Action, from: HTMLElement): void {
    const s = current();
    if (!s || busy || !opts.channel || 'unavailable' in opts.channel) return;
    opener = from;
    const confirmBtn = h('button', { type: 'button', class: 'ics-btn ics-btn-gold', 'data-sheet': 'confirm', disabled: true }, action === 'rollback' ? 'Roll back' : action === 'deploy' ? 'Deploy' : 'Deploy web only');
    const cancel = h('button', { type: 'button', class: 'ics-btn', 'data-sheet': 'cancel' }, 'Cancel');
    cancel.addEventListener('click', closeSheet);
    const typed = textInput('confirm');
    let ready = () => false;
    let submit = () => {};
    let content: (Node | null)[];

    if (action === 'rollback') {
      const v = rollbackSheet(s);
      if (!v) return;
      ready = () => typedMatches(typed.value, v.confirmText);
      submit = () => {
        const confirm = typed.value;
        closeSheet();
        void send(s.id, 'rollback', { type: 'site.rollback', siteId: s.id, confirm });
      };
      content = [h('h2', { class: 'ics-sheet-title', id: 'ics-sheet-title' }, v.title), linesEl(v.lines), ...v.notes.map((n) => h('p', { class: 'ics-sheet-note' }, n)), field(`Type "${v.confirmText}" to confirm the rollback`, typed)];
    } else {
      const v = deploySheet(s, action === 'deploy' ? 'all' : 'web');
      if (!v) return;
      const migrate = textInput('migrate-confirm');
      const password = textInput('password', 'password');
      const mig = v.migrations.length
        ? h(
            'div',
            { class: 'ics-sheet-mig' },
            h('p', { class: 'ics-sheet-warn' }, `${v.migrations.length === 1 ? 'A migration waits' : `${v.migrations.length} migrations wait`}: they change the production database, and no button rolls them back.`),
            field(`Type "${v.migrateText}" to apply them`, migrate),
            field('Database password (used for this one step, kept nowhere)', password),
          )
        : null;
      ready = () => deployReady(v, typed.value, migrate.value, password.value.length);
      submit = () => {
        const confirm = typed.value;
        // Decision 17 (a): the password goes into this one request, and the field is cleared as it sends.
        const migrations = v.migrations.length ? { confirm: migrate.value, password: password.value } : null;
        password.value = '';
        closeSheet();
        void send(s.id, 'deploy', { type: 'site.deploy', siteId: s.id, scope: action === 'deploy' ? 'all' : 'web', commit: v.commit, confirm, migrations });
      };
      content = [h('h2', { class: 'ics-sheet-title', id: 'ics-sheet-title' }, v.title), linesEl(v.lines), ...v.notes.map((n) => h('p', { class: 'ics-sheet-note' }, n)), field(`Type "${v.confirmText}" to confirm`, typed), mig];
    }

    const update = () => {
      confirmBtn.disabled = !ready();
    };
    const box = h('div', { class: 'ics-sheet-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ics-sheet-title' }, ...content, h('div', { class: 'ics-sheet-actions' }, confirmBtn, cancel));
    sheet.replaceChildren(box);
    for (const input of box.querySelectorAll('input')) {
      input.addEventListener('input', update);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && ready()) submit();
      });
    }
    confirmBtn.addEventListener('click', () => {
      if (ready()) submit();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSheet();
    });
    sheet.hidden = false;
    typed.focus();
  }

  deploy.addEventListener('click', () => !deploy.disabled && openSheet('deploy', deploy));
  webOnly.addEventListener('click', () => !webOnly.disabled && openSheet('deploy-web', webOnly));
  rollbackBtn.addEventListener('click', () => !rollbackBtn.disabled && openSheet('rollback', rollbackBtn));

  function itemEl(c: CardView): HTMLButtonElement {
    const b = h(
      'button',
      { type: 'button', class: 'ics-item', 'data-item': c.id },
      h('div', { class: 'ics-item-title' }, c.name),
      h('div', { class: 'ics-item-sub' }, c.sub),
      h('div', { class: 'ics-item-chips' }, chip(c.healthChip.text, c.healthChip.tone, 'health'), chip(c.waitingChip.text, c.waitingChip.tone, 'waiting')),
    );
    b.addEventListener('click', () => {
      selected = c.id;
      render();
    });
    return b;
  }

  function render(): void {
    const v = sitesView(sites, selected);
    selected = v.selected;
    setText(h1, v.title);
    list.hidden = v.cards.length === 0;
    card.hidden = v.current === null;
    empty.hidden = v.current !== null;

    const key = v.cards.map((c) => `${c.id}:${c.healthChip.text}:${c.waitingChip.text}`).join('|');
    if (key !== listKey) {
      listKey = key;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.item : undefined;
      list.replaceChildren(...v.cards.map(itemEl));
      if (focused) (list.querySelector(`[data-item="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.ics-item')) setAttrs(b, { 'aria-pressed': b.dataset.item === v.selected ? 'true' : 'false' });

    const c = v.current;
    setText(readAt, c ? c.readAt : '');
    setText(origin, c?.fixture ?? '');
    if (!c) return;
    setText(name, c.name);
    setText(sub, c.sub);
    chips.replaceChildren(chip(c.healthChip.text, c.healthChip.tone, 'health'), chip(c.waitingChip.text, c.waitingChip.tone, 'waiting'));
    liveRows.replaceChildren(...c.live.map(rowEl));
    setText(versionNote, c.versionNote ?? '');
    versionNote.hidden = c.versionNote === null;
    setText(mainNote, c.main);
    waitingBox.replaceChildren(
      ...c.waiting.map((g) =>
        h(
          'div',
          { class: 'ics-group', 'data-part': g.label },
          h('div', { class: 'ics-group-head' }, h('span', { class: 'ics-row-label' }, g.label), h('span', { 'data-tone': g.tone, class: 'ics-row-value' }, g.count)),
          g.items.length ? h('ul', { class: 'ics-commits' }, ...g.items.map((i) => h('li', {}, h('code', {}, i.sha), h('span', {}, i.title)))) : null,
          g.note ? h('p', { class: 'ics-row-note' }, g.note) : null,
        ),
      ),
    );
    flagRows.replaceChildren(...c.flags.map(rowEl));
    healthRows.replaceChildren(
      ...c.health.map((x) =>
        h(
          'li',
          { class: 'ics-check', 'data-check': x.id },
          h('span', { class: 'ics-dot', 'data-tone': x.tone, 'aria-hidden': 'true' }),
          h('span', { class: 'ics-check-label' }, x.label),
          h('span', { class: 'ics-check-text', 'data-tone': x.tone }, x.text),
          h('span', { class: 'ics-check-where' }, x.where),
        ),
      ),
    );
    stepList.replaceChildren(
      ...c.steps.map((s) => h('li', { value: s.n }, h('span', { class: 'ics-step-title' }, s.title), s.change ? h('span', { class: 'ics-step-change' }, `In Icathos: ${s.change}`) : null)),
    );
    setText(stepsBox.querySelector('summary') as HTMLElement, `How a deploy runs · ${c.steps.length} steps, mapped from the site's deploy script`);

    const s = current();
    if (!s) return;
    const a = actionsView(s, unavailable, busy !== null);
    markUnavailable(deploy, a.deploy, why);
    markUnavailable(webOnly, a.web, why);
    rollbackBtn.hidden = !a.rollback.shown;
    markUnavailable(rollbackBtn, a.rollback.disabled, why);
    setText(why, a.why);
    const said = answers.get(s.id);
    result.hidden = !said;
    if (said) {
      const o = outcomeView(said.action, said.outcome);
      setAttrs(result, { 'data-tone': o.tone, 'data-code': said.outcome.code });
      result.replaceChildren(h('div', { class: 'ics-result-title' }, `${said.action === 'deploy' ? 'Deploy' : 'Roll back'}: ${o.title}`), h('p', { class: 'ics-result-text' }, o.text), h('p', { class: 'ics-result-note' }, o.note));
    }
  }

  render();

  return {
    root,
    update(next) {
      sites = next;
      render();
    },
    get selected() {
      return selected;
    },
    destroy() {
      root.remove();
    },
  };
}
