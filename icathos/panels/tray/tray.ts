// The Approvals tray screen (Stage 4, S4-M7), laid out as in the approved mockup's Approvals screen: a header (the
// ICATHOS mark, "Approvals · …", Waiting and Record, Back to map), a list of waiting items, and the selected item's
// card with its plain-language summary, the review verdict, checks and risk, and Approve and merge, Ask for changes
// and Hold (or Release hold).
//
//   const tray = mountTray(host, { onBack, channel });
//   tray.update(snapshot, status);   // the API's ApprovalsSnapshot (live with S4-M5), or null when none was read
//
// The cards come from the contract's Approval records only. The buttons send the contract's approval.* commands
// through `channel` (client.ts): the office's command route from a browser, or nothing from the desktop app until
// its shell sends the desktop proof (S4-M6), with that reason shown. Approve and merge first opens a confirmation
// sheet: the PR number typed exactly (and the owner-only line when the card needs it). Every answer is shown in the
// office's words, and nothing reads as done unless the office says `ok: true`. The Record view lists what this
// window asked and what the office answered.
import type { ApprovalCommand } from '../../api/approvals-protocol.js';
import { checkApprovalCommand, MAX_CHANGES_TEXT, MAX_HOLD_REASON, OWNER_ONLY_CONFIRM } from '../../api/approvals-protocol.js';
import type { ReadonlyApproval, ReadonlyApprovalsSnapshot } from '../../api/approvals.js';
import type { SyncStatus } from '../../api/client.js';
import { buttons, confirmReady, mergeCommand, type ActionId } from './actions.js';
import type { ApprovalChannel, ApprovalOutcome } from './client.js';
import { h, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { BACK_UNAVAILABLE, MEDIA_NOT_IN_FEED, NOT_IN_FEED, NOT_SENT, outcomeTitle, RECORD_SCOPE } from './labels.js';
import { clock, trayView, type ItemView } from './view.js';

/** The API's own sync status (icathos/api/client.ts), not a copy. */
export type { SyncStatus };

export interface TrayOptions {
  /** Back to the command map; without it the button is disabled, with its reason. */
  onBack?(): void;
  /** Where the commands go; without one, the buttons are off with the given reason. */
  channel?: ApprovalChannel;
  reducedMotion?: boolean;
  /** For tests and the preview: the clock the Record view stamps answers with. */
  now?(): number;
  /** A line for the foot, e.g. the preview's "the office's answers are simulated". */
  note?: string;
}

export interface RecordEntry {
  at: number;
  action: string;
  card: string;
  code: string;
  title: string;
  message: string;
  /** "office": the office answered; "here": the contract's rules refused it before anything was sent. */
  where: 'office' | 'here';
}

export interface Tray {
  readonly root: HTMLElement;
  update(snapshot: ReadonlyApprovalsSnapshot | null, status: SyncStatus): void;
  readonly selected: string | null;
  readonly record: readonly RecordEntry[];
  destroy(): void;
}

const SVG = 'http://www.w3.org/2000/svg';
const ACTION_WORDS: Record<ApprovalCommand['type'], string> = {
  'approval.merge': 'Approve and merge',
  'approval.ask-changes': 'Ask for changes',
  'approval.hold': 'Hold',
  'approval.release': 'Release hold',
};

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  setAttrs(svg, { width: 22, height: 26, viewBox: '0 0 22 26', 'aria-hidden': 'true', class: 'ict-mark' });
  const outer = document.createElementNS(SVG, 'path');
  setAttrs(outer, { d: 'M11 1 L20 13 L11 25 L2 13 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  const inner = document.createElementNS(SVG, 'path');
  setAttrs(inner, { d: 'M11 6 L15 13 L11 20 L7 13 Z', fill: 'currentColor' });
  svg.append(outer, inner);
  return svg;
}

export function mountTray(host: HTMLElement, opts: TrayOptions = {}): Tray {
  let snapshot: ReadonlyApprovalsSnapshot | null = null;
  let status: SyncStatus = 'connecting';
  let selected: string | null = null;
  let view: 'waiting' | 'record' = 'waiting';
  let busy = false;
  const now = opts.now ?? Date.now;
  const record: RecordEntry[] = [];
  /** The last answer for each card, shown on its card. */
  const results = new Map<string, RecordEntry>();
  const channel = opts.channel;
  const unavailable = channel && 'unavailable' in channel ? channel.unavailable : channel ? null : 'Nothing to send commands through in this view.';

  // ── Header ──
  const h1 = h('h1', { class: 'ict-h1' });
  const conn = h('span', { class: 'ict-conn', role: 'status' });
  const tabWaiting = h('button', { type: 'button', class: 'ict-view', 'data-view': 'waiting' }, 'Waiting');
  const tabRecord = h('button', { type: 'button', class: 'ict-view', 'data-view': 'record' }, 'Record');
  for (const t of [tabWaiting, tabRecord]) t.addEventListener('click', () => {
    view = t.dataset.view === 'record' ? 'record' : 'waiting';
    render();
  });
  const backNote = h('span', { class: 'ict-sr', id: uid('ict-back-why') });
  const back = h('button', { type: 'button', class: 'ict-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => {
    if (!back.disabled) opts.onBack?.();
  });
  const header = h(
    'header',
    { class: 'ict-head' },
    h('div', { class: 'ict-brand' }, mark(), h('span', { class: 'ict-wordmark' }, 'ICATHOS')),
    h1,
    h('div', { class: 'ict-views', role: 'group', 'aria-label': 'Show' }, tabWaiting, tabRecord),
    h('div', { class: 'ict-spacer' }),
    conn,
    back,
    backNote,
  );

  // ── The list and the card ──
  const list = h('nav', { class: 'ict-list', 'aria-label': 'Waiting items' });
  const kind = h('div', { class: 'ict-kind' });
  const title = h('h2', { class: 'ict-title', id: 'ict-card-title' });
  const summary = h('p', { class: 'ict-summary' });
  const chips = h('div', { class: 'ict-chips' });
  const heldLine = h('div', { class: 'ict-held', hidden: true });
  const risks = h('ul', { class: 'ict-risks', hidden: true });
  const ownerBox = h('div', { class: 'ict-owner-only', hidden: true }, h('div', { class: 'ict-owner-head' }, 'Owner only: a second confirmation is needed'), h('ul', { class: 'ict-owner-reasons' }));
  const media = h(
    'div',
    { class: 'ict-media' },
    h('div', { class: 'ict-shot' }, h('span', {}, 'Before · screenshot'), h('span', { class: 'ict-shot-note' }, MEDIA_NOT_IN_FEED)),
    h('div', { class: 'ict-shot' }, h('span', {}, 'After · screenshot or recording'), h('span', { class: 'ict-shot-note' }, MEDIA_NOT_IN_FEED)),
  );
  const head = h('div', { class: 'ict-detail' });
  const why = h('p', { class: 'ict-why', id: uid('ict-actions-why') });
  const btn: Record<ActionId, HTMLButtonElement> = {
    approve: h('button', { type: 'button', class: 'ict-btn ict-btn-gold', 'data-action': 'approve' }, 'Approve and merge'),
    changes: h('button', { type: 'button', class: 'ict-btn', 'data-action': 'changes' }, 'Ask for changes'),
    hold: h('button', { type: 'button', class: 'ict-btn', 'data-action': 'hold' }, 'Hold'),
  };
  const result = h('div', { class: 'ict-result', role: 'status', 'aria-live': 'polite', hidden: true }, h('div', { class: 'ict-result-title' }), h('p', { class: 'ict-result-text' }), h('p', { class: 'ict-result-note' }));
  const card = h(
    'article',
    { class: 'ict-card', 'aria-labelledby': 'ict-card-title' },
    kind, title, summary, chips, heldLine, risks, ownerBox, media, head,
    h('div', { class: 'ict-actions' }, btn.approve, btn.changes, btn.hold),
    why,
    result,
  );
  const empty = h(
    'section',
    { class: 'ict-empty', hidden: true },
    h('h2', { class: 'ict-title' }, `Approvals are ${NOT_IN_FEED}`),
    h('p', { class: 'ict-summary' }, 'When the office feeds approvals, everything waiting for you appears here: what changed in plain words, the review verdict at its exact head, the checks and the risk, with Approve and merge, Ask for changes and Hold.'),
    h('p', { class: 'ict-why' }, 'Nothing is listed until the office says so: no count is made up from tasks.'),
  );
  const nothing = h('section', { class: 'ict-empty ict-nothing', hidden: true }, h('h2', { class: 'ict-title' }, 'Nothing is waiting for you'), h('p', { class: 'ict-summary' }, 'The office reports no approvals right now.'));
  const body = h('div', { class: 'ict-body' }, list, card, empty, nothing);

  // ── The Record view ──
  const recordRows = h('tbody', {});
  const recordTable = h('table', { class: 'ict-record-table' }, h('thead', {}, h('tr', {}, ...['Time', 'Asked', 'Card', 'Answer', "In the office's words"].map((t) => h('th', { scope: 'col' }, t)))), recordRows);
  const recordEmpty = h('p', { class: 'ict-record-empty' }, 'Nothing has been asked from this window yet.');
  const recordView = h('section', { class: 'ict-record', hidden: true, 'aria-label': 'Record' }, h('h2', { class: 'ict-title' }, 'Record'), h('p', { class: 'ict-why' }, RECORD_SCOPE), recordTable, recordEmpty);

  // ── The sheet (a modal over the tray) ──
  const sheetTitle = h('h2', { class: 'ict-sheet-title', id: uid('ict-sheet-title') });
  const sheetLines = h('dl', { class: 'ict-sheet-lines' });
  const sheetFields = h('div', { class: 'ict-sheet-fields' });
  const sheetNote = h('p', { class: 'ict-sheet-note' });
  const sheetOk = h('button', { type: 'button', class: 'ict-btn ict-btn-gold', 'data-sheet': 'confirm' });
  const sheetCancel = h('button', { type: 'button', class: 'ict-btn', 'data-sheet': 'cancel' }, 'Cancel');
  const sheetWhy = h('p', { class: 'ict-why', id: uid('ict-sheet-why') });
  const sheet = h(
    'div',
    { class: 'ict-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': sheetTitle.id, hidden: true },
    h('div', { class: 'ict-sheet-box' }, sheetTitle, sheetLines, sheetNote, sheetFields, h('div', { class: 'ict-actions' }, sheetOk, sheetCancel), sheetWhy),
  );

  const origin = h('span', { class: 'ict-origin' });
  const foot = h('p', { class: 'ict-foot' }, origin, opts.note ? h('span', { class: 'ict-origin', 'data-role': 'note' }, opts.note) : null, h('span', {}, 'Merges are re-checked by the office at the exact head: the required checks, the review at that commit and the merged tree, before anything lands.'));
  const root = h('section', { class: 'ict-tray', 'aria-label': 'Approvals', 'data-icathos-tray': '' }, header, body, recordView, foot, sheet);
  root.classList.toggle('ict-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  let listKey = '';
  let sheetOpenedBy: HTMLElement | null = null;
  let sheetCheck: () => string | null = () => null;
  let sheetSubmit: () => ApprovalCommand | null = () => null;

  const currentApproval = (): ReadonlyApproval | null => snapshot?.approvals.find((a) => a.id === selected) ?? null;

  function itemEl(i: ItemView): HTMLButtonElement {
    const b = h(
      'button',
      { type: 'button', class: 'ict-item', 'data-item': i.id },
      h('div', { class: 'ict-item-top' }, h('span', { 'data-tone': i.kind.tone, class: 'ict-tone' }, i.kind.text), h('span', { class: 'ict-owner-tag' }, i.held ? 'Held' : i.ownerOnly ? 'Owner only · waiting' : 'Waiting')),
      h('div', { class: 'ict-item-title' }, i.title),
      h('div', { class: 'ict-item-from' }, i.from),
    );
    b.addEventListener('click', () => {
      selected = i.id;
      render();
    });
    return b;
  }

  function line(label: string, value: string): HTMLElement[] {
    return [h('dt', {}, label), h('dd', {}, value)];
  }

  function closeSheet(): void {
    sheet.hidden = true;
    sheetFields.replaceChildren();
    const back = sheetOpenedBy;
    sheetOpenedBy = null;
    back?.focus();
  }

  function refreshSheet(): void {
    const reason = sheetCheck();
    markUnavailable(sheetOk, reason, sheetWhy);
  }

  function openSheet(a: ReadonlyApproval, id: ActionId): void {
    sheetOpenedBy = btn[id];
    sheetLines.replaceChildren(...line('Repository', a.repo ?? 'unknown'), ...line('Pull request', String(a.pr ?? 'unknown')), ...line('Title', a.title));
    sheetFields.replaceChildren();
    if (id === 'approve') {
      setText(sheetTitle, `Approve and merge PR ${a.pr}`);
      sheetLines.append(...line('Exact head', a.headSha ?? 'unknown'), ...line('Method', 'Squash (the only method)'));
      setText(sheetNote, 'The office merges exactly this head, or refuses if it moved. It re-checks the required checks and the review at that commit first.');
      const typed = h('input', { class: 'ict-input', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'data-field': 'confirm', 'aria-label': `Type ${a.pr} to confirm` });
      sheetFields.append(h('label', { class: 'ict-field' }, h('span', {}, `Type the pull request number (${a.pr}) to confirm`), typed));
      let owner: HTMLInputElement | null = null;
      if (a.ownerOnly.length) {
        owner = h('input', { class: 'ict-input', type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-field': 'owner-only', 'aria-label': 'The owner-only line' });
        sheetFields.append(
          h('div', { class: 'ict-owner-only' }, h('div', { class: 'ict-owner-head' }, 'This is an owner-only change'), h('ul', { class: 'ict-owner-reasons' }, ...a.ownerOnly.map((r) => h('li', {}, r)))),
          h('label', { class: 'ict-field' }, h('span', {}, `Type "${OWNER_ONLY_CONFIRM}"`), owner),
        );
      }
      for (const f of [typed, owner]) f?.addEventListener('input', refreshSheet);
      sheetCheck = () => (confirmReady(a, typed.value, owner?.value ?? '') ? null : a.ownerOnly.length ? `Type ${a.pr}, and the owner-only line exactly, to confirm.` : `Type ${a.pr} to confirm.`);
      sheetSubmit = () => mergeCommand(a, typed.value.trim(), a.ownerOnly.length ? (owner?.value.trim() ?? '') : null);
      setText(sheetOk, 'Approve and merge');
    } else if (id === 'changes') {
      setText(sheetTitle, `Ask for changes on PR ${a.pr}`);
      setText(sheetNote, "The author worker gets this as its next message (when the office runs it). It isn't merged, and the card stays in the tray.");
      const text = h('textarea', { class: 'ict-input ict-textarea', rows: 5, maxlength: MAX_CHANGES_TEXT, 'data-field': 'text', 'aria-label': 'What should change' });
      sheetFields.append(h('label', { class: 'ict-field' }, h('span', {}, 'What should change?'), text));
      text.addEventListener('input', refreshSheet);
      sheetCheck = () => (text.value.trim() ? null : 'Write what should change.');
      sheetSubmit = () => ({ type: 'approval.ask-changes', approvalId: a.id, text: text.value.trim() });
      setText(sheetOk, 'Send to the author');
    } else if (a.heldBy) {
      setText(sheetTitle, `Release the hold on PR ${a.pr}`);
      setText(sheetNote, 'The card goes back to waiting. Nothing is merged.');
      sheetCheck = () => null;
      sheetSubmit = () => ({ type: 'approval.release', approvalId: a.id });
      setText(sheetOk, 'Release hold');
    } else {
      setText(sheetTitle, `Hold PR ${a.pr}`);
      setText(sheetNote, 'It stays in the tray under "Held", and the board shows it blocked. Nothing is merged.');
      const reason = h('input', { class: 'ict-input', type: 'text', maxlength: MAX_HOLD_REASON, 'data-field': 'reason', 'aria-label': 'Why (optional)' });
      sheetFields.append(h('label', { class: 'ict-field' }, h('span', {}, 'Why (optional)'), reason));
      sheetCheck = () => null;
      sheetSubmit = () => ({ type: 'approval.hold', approvalId: a.id, reason: reason.value.trim() || null });
      setText(sheetOk, 'Hold');
    }
    sheet.hidden = false;
    refreshSheet();
    ((sheetFields.querySelector('input, textarea') as HTMLElement | null) ?? sheetOk).focus();
  }

  async function submit(): Promise<void> {
    const a = currentApproval();
    const c = sheetSubmit();
    if (!a || !c || sheetCheck() !== null || !channel || 'unavailable' in channel) return;
    closeSheet();
    // The contract's rules first: a refusal they already know isn't sent at all.
    const local = snapshot ? checkApprovalCommand(snapshot, c) : null;
    let outcome: ApprovalOutcome;
    let where: RecordEntry['where'] = 'office';
    if (local) {
      outcome = { kind: 'refused', code: local.code, message: local.message };
      where = 'here';
    } else {
      busy = true;
      render();
      try {
        outcome = await channel.send(c);
      } catch (e) {
        outcome = { kind: 'refused', code: 'network', message: `Couldn't reach the office (${e instanceof Error ? e.message : String(e)}).` };
      }
      busy = false;
    }
    const t = outcomeTitle(outcome.kind === 'done' ? 'done' : outcome.code);
    const entry: RecordEntry = {
      at: now(), action: ACTION_WORDS[c.type], card: a.title, code: outcome.kind === 'done' ? 'done' : outcome.code, title: t.text,
      message: outcome.kind === 'done' ? `The office did it${outcome.seq !== null ? ` (feed position ${outcome.seq})` : ''}.` : outcome.message, where,
    };
    record.unshift(entry);
    results.set(a.id, entry);
    render();
  }

  sheetOk.addEventListener('click', () => void submit());
  sheetCancel.addEventListener('click', closeSheet);
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSheet();
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && !sheetOk.disabled) {
      e.preventDefault();
      void submit();
    }
  });
  for (const id of ['approve', 'changes', 'hold'] as const) {
    btn[id].addEventListener('click', () => {
      const a = currentApproval();
      if (!btn[id].disabled && a) openSheet(a, id);
    });
  }

  function renderRecord(): void {
    recordRows.replaceChildren(
      ...record.map((r) => {
        const t = outcomeTitle(r.code);
        return h(
          'tr',
          { 'data-code': r.code },
          h('td', {}, clock(new Date(r.at).toISOString())),
          h('td', {}, r.action),
          h('td', {}, r.card),
          h('td', { 'data-tone': t.tone }, r.where === 'here' ? `${r.title} (not sent)` : r.title),
          h('td', { class: 'ict-record-words' }, r.message),
        );
      }),
    );
    recordTable.hidden = record.length === 0;
    recordEmpty.hidden = record.length !== 0;
  }

  function render(): void {
    // Fail closed: only exactly `live` drops the badge.
    setText(conn, status === 'live' ? '' : status === 'connecting' ? 'Connecting… · not live' : 'Resyncing · not live');
    root.dataset.status = status === 'live' ? 'live' : status === 'connecting' ? 'connecting' : 'resyncing';
    const v = trayView(snapshot, selected);
    selected = v.selected;
    setText(h1, `Approvals · ${v.waiting}`);
    root.dataset.feed = v.inFeed ? 'yes' : 'no';
    setAttrs(tabWaiting, { 'aria-pressed': view === 'waiting' ? 'true' : 'false' });
    setAttrs(tabRecord, { 'aria-pressed': view === 'record' ? 'true' : 'false' });
    setText(tabRecord, record.length ? `Record · ${record.length}` : 'Record');
    body.hidden = view !== 'waiting';
    recordView.hidden = view !== 'record';
    list.hidden = !v.inFeed || v.items.length === 0;
    card.hidden = v.current === null;
    empty.hidden = v.inFeed;
    nothing.hidden = !v.inFeed || v.items.length > 0;

    const key = v.items.map((i) => `${i.id}:${i.held}`).join('|');
    if (key !== listKey) {
      listKey = key;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.item : undefined;
      list.replaceChildren(...v.items.map(itemEl));
      if (focused) (list.querySelector(`[data-item="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus();
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.ict-item')) setAttrs(b, { 'aria-pressed': b.dataset.item === v.selected ? 'true' : 'false' });

    const c = v.current;
    if (c) {
      setText(kind, `${c.kind.text} · ${c.from}`);
      setAttrs(kind, { 'data-tone': c.kind.tone });
      setText(title, c.title);
      setText(summary, c.summary);
      summary.classList.toggle('ict-faint', !c.hasSummary);
      chips.replaceChildren(...c.chips.map((x) => h('span', { class: 'ict-chip', 'data-tone': x.tone, 'data-role': x.role }, x.text)));
      heldLine.hidden = c.heldLine === null;
      setText(heldLine, c.heldLine ?? '');
      risks.hidden = c.risks.length === 0;
      risks.replaceChildren(...c.risks.map((r) => h('li', {}, r)));
      ownerBox.hidden = c.ownerOnlyReasons.length === 0;
      (ownerBox.querySelector('.ict-owner-reasons') as HTMLElement).replaceChildren(...c.ownerOnlyReasons.map((r) => h('li', {}, r)));
      setText(head, c.head ?? 'No pull request: this card only asks.');
      media.hidden = c.readOnly;
    }
    const a = currentApproval();
    const states = buttons(snapshot, a, unavailable, busy);
    for (const s of states) {
      setText(btn[s.id], busy && s.id === 'approve' ? 'Sending…' : s.label);
      setAttrs(btn[s.id], { 'data-command': s.command });
      markUnavailable(btn[s.id], s.disabled, why);
    }
    // One shared note: the first reason any button is off (they often share it).
    setText(why, states.find((s) => s.disabled)?.disabled ?? '');
    const last = a ? results.get(a.id) : undefined;
    result.hidden = !last;
    if (last) {
      const t = outcomeTitle(last.code);
      const titleEl = result.querySelector('.ict-result-title') as HTMLElement;
      setText(titleEl, `${last.action}: ${t.text}`);
      setAttrs(result, { 'data-tone': t.tone, 'data-code': last.code });
      setText(result.querySelector('.ict-result-text') as HTMLElement, last.message);
      const note = last.code === 'done' ? '' : /Nothing was/.test(last.message) ? '' : last.where === 'here' ? 'Not sent: the contract refuses it for this card.' : NOT_SENT;
      setText(result.querySelector('.ict-result-note') as HTMLElement, note);
    }
    setText(origin, v.fixture ?? '');
    renderRecord();
  }

  render();

  return {
    root,
    update(s, st) {
      snapshot = s;
      status = st;
      render();
    },
    get selected() {
      return selected;
    },
    get record() {
      return record;
    },
    destroy() {
      root.remove();
    },
  };
}
