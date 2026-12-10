// The Hire sheet (terminals and hiring PR-E), opened over the map from the top bar's Hire button (panels.ts).
//
// Fields (design §2.1): floor, provider (only the ones the map draws, Claude and Codex: a hire of any other provider
// would never appear, so the notes say those are hired from the classic office), model and effort (blank: the office
// default), role, name, the brief (1–4000 characters, the first prompt) and Own worktree; the sheet also shows the free seats, the office's worker limit and
// the Claude sign-in. Hire & start sends `worker.hire` through the channel it was given (only a live feed gets one:
// the fuzyb/agent-office#93 rule) and says *Hiring…*. The office answers with the new worker's id and name, or with a
// refusal, which the sheet keeps on screen word for word. NOTHING IS SHOWN AS HIRED until the feed reports the
// worker: on `ok: true` the sheet says it is waiting for the feed, and panels.ts closes it and selects the unit once
// the feed shows it.
//
// It is a modal: a top-right ✕, and ✕ or Escape (panels.ts) puts focus straight back on the Hire button. Text goes in
// through textContent only (dom.ts). Nothing sensitive is in the hiring read, and nothing here keeps the brief once
// the sheet is reset.
import { h, markUnavailable, setAttrs, setText, uid } from '../dom.js';
import type { HireChannel, HiringAnswer, HiringRead } from '../worker-client.js';
import {
  AGENTS_ONLY, BRIEF_MAX, FIELD_MAX, HIRE_FIXTURE, HIRE_NO_FLOORS, HIRE_WAITING, changeForm, defaultForm, floorOf, hireCommand, mapProviders, notesView, phaseAfter, providerOf,
  resultView, submitView, type HireForm, type HirePhase,
} from './view.js';

export interface HiringPanelOptions {
  /** ✕, Cancel (and Escape, in panels.ts): close the sheet. */
  onClose(): void;
  /** Where Hire & start goes; without one (the fixture, a preview) it is off with the reason. */
  channel?: HireChannel;
  /** The office accepted a hire: panels.ts waits for the feed to show this worker. */
  onAccepted?(worker: { id: string; name: string }): void;
  /** Any answer came back: re-read what hiring offers (seats, the worker count). */
  onAnswered?(): void;
}

export interface HiringPanel {
  readonly root: HTMLElement;
  /** The latest hiring read, and the district selected on the map (the floor a new form starts on). */
  update(read: HiringRead, district: string | null): void;
  /** The feed shows an accepted worker. If the sheet is still waiting for that very worker it starts a fresh form and
   *  answers true (panels.ts then closes it); otherwise (New hire pressed, another hire waiting) it is left alone. */
  arrived(workerId: string): boolean;
  /** Put focus on the first field (or ✕ when there is none). */
  focus(): void;
  destroy(): void;
}

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const option = (value: string, text: string) => h('option', { value }, text);

export function mountHiring(host: HTMLElement, opts: HiringPanelOptions): HiringPanel {
  const channelWhy = !opts.channel ? HIRE_FIXTURE : 'unavailable' in opts.channel ? opts.channel.unavailable : null;
  let read: HiringRead = { kind: 'waiting' };
  let district: string | null = null;
  let form: HireForm | null = null;
  let phase: HirePhase = { kind: 'editing' };

  const close = h('button', { type: 'button', class: 'ich-close', 'data-action': 'close', 'aria-label': 'Close', title: 'Close' }, '✕');
  close.addEventListener('click', () => opts.onClose());
  const titleId = uid('ich-title');
  const status = h('p', { class: 'ich-read', 'data-role': 'read' });

  const floor = h('select', { class: 'ich-input', 'data-field': 'floorId' });
  const provider = h('select', { class: 'ich-input', 'data-field': 'provider' });
  const modelPick = h('select', { class: 'ich-input', 'data-field': 'model' });
  const modelText = h('input', { class: 'ich-input', type: 'text', 'data-field': 'model', maxlength: String(FIELD_MAX), placeholder: 'office default', autocomplete: 'off', spellcheck: 'false' });
  const effort = h('select', { class: 'ich-input', 'data-field': 'effort' });
  const rolesId = uid('ich-roles');
  const roles = h('datalist', { id: rolesId });
  const role = h('input', { class: 'ich-input', type: 'text', 'data-field': 'role', list: rolesId, maxlength: String(FIELD_MAX), placeholder: 'General Worker', autocomplete: 'off' });
  const name = h('input', { class: 'ich-input', type: 'text', 'data-field': 'name', maxlength: String(FIELD_MAX), placeholder: 'the office picks one', autocomplete: 'off' });
  // maxlength is one over the cap, so an over-long paste is said as such rather than cut silently.
  const brief = h('textarea', { class: 'ich-input ich-brief', 'data-field': 'brief', rows: 4, maxlength: String(BRIEF_MAX + 1), placeholder: 'What the new agent should do first.' });
  const briefCount = h('span', { class: 'ich-count', 'data-role': 'count' });
  const worktree = h('input', { type: 'checkbox', 'data-field': 'worktree' });
  const effortLabel = h('label', { class: 'ich-field' }, h('span', {}, 'Effort'), effort);
  const field = (label: string, ...children: Node[]) => h('label', { class: 'ich-field' }, h('span', {}, label), ...children);

  const notes = h('ul', { class: 'ich-notes', 'data-role': 'notes' });
  const why = h('p', { class: 'ich-why', id: uid('ich-why') });
  const hire = h('button', { type: 'button', class: 'ich-btn ich-btn-gold', 'data-action': 'hire' }, 'Hire & start');
  const cancel = h('button', { type: 'button', class: 'ich-btn', 'data-action': 'cancel' }, 'Cancel');
  cancel.addEventListener('click', () => opts.onClose());
  const again = h('button', { type: 'button', class: 'ich-btn', 'data-action': 'new', hidden: true }, 'New hire');
  // tabindex -1: focus goes here once a hire is sent, so Escape still works while the fields are off.
  const result = h('div', { class: 'ich-result', role: 'status', 'aria-live': 'polite', tabindex: '-1', hidden: true });

  const fields = h(
    'div',
    { class: 'ich-form' },
    field('Floor', floor),
    field('Provider', provider),
    field('Model', modelPick, modelText),
    effortLabel,
    field('Role', role, roles),
    field('Name', name),
    h('label', { class: 'ich-field ich-wide' }, h('span', {}, 'Brief ', briefCount), brief),
    h('label', { class: 'ich-check ich-wide' }, worktree, h('span', {}, 'Own worktree (a branch of its own, started from GitHub)')),
  );
  const box = h(
    'div',
    { class: 'ich-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    close,
    // The content scrolls inside the box; the ✕ stays put in its top-right corner.
    h(
      'div',
      { class: 'ich-scroll' },
      h('h2', { class: 'ich-title', id: titleId }, 'Hire an agent'),
      h('p', { class: 'ich-sub' }, AGENTS_ONLY),
      status,
      fields,
      notes,
      h('div', { class: 'ich-actions' }, hire, cancel, again),
      why,
      result,
    ),
  );
  const root = h('section', { class: 'ich-hiring', 'aria-label': 'Hire an agent', 'data-icathos-hiring': '' }, box);
  host.append(root);
  // A click on the dim backdrop (outside the box) closes the sheet, like ✕.
  root.addEventListener('click', (e) => e.target === root && opts.onClose());

  const answer = (): HiringAnswer | null => (read.kind === 'read' ? read.answer : null);
  const editable = () => phase.kind === 'editing' || phase.kind === 'refused';

  let optionsKey = '';
  /** Rebuild the pickers only when what they offer changes, so focus and typing survive every update. */
  function fillOptions(a: HiringAnswer, f: HireForm): void {
    const fl = floorOf(a, f.floorId);
    const p = providerOf(fl, f.provider);
    const key = JSON.stringify([a.floors.map((x) => [x.id, x.name]), mapProviders(fl).map((x) => [x.id, x.label, x.isDefault]), p?.efforts, p?.models, a.roles]);
    if (key === optionsKey) return;
    optionsKey = key;
    floor.replaceChildren(...a.floors.map((x) => option(x.id, x.name)));
    provider.replaceChildren(...mapProviders(fl).map((x) => option(x.id, x.isDefault ? `${x.label} (office default)` : x.label)));
    effort.replaceChildren(option('', 'office default'), ...(p?.efforts ?? []).map((e) => option(e, e)));
    modelPick.replaceChildren(option('', 'office default'), ...(p?.models ?? []).map((m) => option(m.id, m.name ?? m.id)));
    roles.replaceChildren(...a.roles.map((r) => h('option', { value: r.label })));
  }

  /** Put the form's values into the fields (only where they differ, so the caret stays put). */
  function fillValues(f: HireForm, a: HiringAnswer): void {
    const p = providerOf(floorOf(a, f.floorId), f.provider);
    const set = (el: Field, v: string) => el.value !== v && (el.value = v);
    set(floor, f.floorId);
    set(provider, f.provider);
    set(effort, f.effort);
    set(role, f.role);
    set(name, f.name);
    set(brief, f.brief);
    modelPick.hidden = !p?.models;
    modelText.hidden = Boolean(p?.models);
    set(p?.models ? modelPick : modelText, f.model);
    effortLabel.hidden = !p?.efforts.length;
    worktree.checked = f.worktree;
    worktree.disabled = !floorOf(a, f.floorId)?.worktreeDefault || !editable();
  }

  function render(): void {
    const a = answer();
    if (a && !form) form = defaultForm(a, district);
    const off = !a || !editable();
    fields.hidden = !a || !a.floors.length;
    notes.hidden = !a;
    if (a && form) {
      fillOptions(a, form);
      fillValues(form, a);
      notes.replaceChildren(...notesView(a, form).map((n) => h('li', {}, n)));
      setText(briefCount, `${form.brief.length} / ${BRIEF_MAX}`);
      setAttrs(briefCount, { 'data-over': form.brief.length > BRIEF_MAX ? 'true' : null });
    }
    for (const el of [floor, provider, modelPick, modelText, effort, role, name, brief] as Field[]) el.disabled = off;
    setText(status, read.kind === 'waiting' ? HIRE_WAITING : read.kind === 'unavailable' ? read.reason : !read.answer.floors.length ? HIRE_NO_FLOORS : 'Read from the office just now. The office checks everything again when you hire.');
    setAttrs(status, { 'data-kind': read.kind });
    const s = submitView(a, form, phase, channelWhy);
    setText(hire, s.text);
    markUnavailable(hire, s.reason, why);
    setAttrs(hire, { 'aria-busy': phase.kind === 'sending' ? 'true' : null });
    setText(why, s.reason ?? (form ? `Hires into ${a ? floorOf(a, form.floorId)?.name ?? '' : ''} now. The office answers in its own words.` : ''));
    again.hidden = phase.kind !== 'waiting-feed';
    const r = resultView(phase);
    result.hidden = r === null;
    setAttrs(root, { 'data-phase': phase.kind });
    if (r) {
      setAttrs(result, { 'data-tone': r.tone, 'data-code': phase.kind === 'refused' ? phase.code : phase.kind });
      result.replaceChildren(h('div', { class: 'ich-result-title' }, r.title), h('p', { class: 'ich-result-text' }, r.text));
    }
  }

  const change = (key: keyof HireForm, value: string | boolean) => {
    const a = answer();
    if (!a || !form || !editable()) return;
    form = changeForm(a, form, key, value);
    if (phase.kind === 'refused') phase = { kind: 'editing' }; // the refusal was for what was sent; this is a new try
    render();
  };
  for (const el of [floor, provider, modelPick, modelText, effort, role, name, brief] as Field[]) {
    el.addEventListener(el instanceof HTMLSelectElement ? 'change' : 'input', () => change(el.dataset.field as keyof HireForm, el.value));
  }
  worktree.addEventListener('change', () => change('worktree', worktree.checked));

  hire.addEventListener('click', async () => {
    const a = answer();
    if (hire.disabled || !a || !form || !opts.channel || 'unavailable' in opts.channel || !editable()) return;
    const command = hireCommand(a, form);
    if (!command) return;
    phase = { kind: 'sending' };
    render();
    result.focus();
    phase = phaseAfter(await opts.channel.send(command));
    if (phase.kind === 'waiting-feed') opts.onAccepted?.(phase.worker);
    render();
    // A refusal keeps the form: focus goes back to Hire & start (or the answer box while it is off). Either way the
    // answer is scrolled into view, so the office's words are on screen.
    if (phase.kind === 'refused') (hire.disabled ? result : hire).focus({ preventScroll: true });
    result.scrollIntoView?.({ block: 'nearest' });
    opts.onAnswered?.();
  });

  function reset(): void {
    form = null;
    phase = { kind: 'editing' };
    optionsKey = '';
    render();
  }
  again.addEventListener('click', () => {
    reset();
    floor.focus();
  });

  render();
  return {
    root,
    update(next, d) {
      read = next;
      district = d;
      // A form made from an earlier read keeps its values; a floor or provider that went away falls back to defaults.
      const a = answer();
      if (a && form && !floorOf(a, form.floorId)) form = defaultForm(a, d);
      else if (a && form && !providerOf(floorOf(a, form.floorId), form.provider)) form = changeForm(a, form, 'floorId', form.floorId);
      render();
    },
    arrived(workerId) {
      if (phase.kind !== 'waiting-feed' || phase.worker.id !== workerId) return false;
      reset();
      return true;
    },
    focus() {
      if (!fields.hidden && !floor.disabled) floor.focus();
      else if (!result.hidden) result.focus();
      else close.focus();
    },
    destroy() {
      root.remove();
    },
  };
}
