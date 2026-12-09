// The Update & restart screen (the one-click launcher's L7), opened from the top bar's Update & restart button.
// It reads the office's update service from the observer feed (icathos/server/live-update.ts) and shows:
//   - the version installed, and when main was last checked;
//   - What's new: the commits main has that this version doesn't, when the office offers main's latest commit;
//     or why it offers nothing (main's checks haven't passed, a rolled-back version, main couldn't be checked);
//   - where an update is: building and testing, waiting for workers to finish their turn (by name), restarting,
//     or failed (in the office's words);
//   - "Update when idle" (the default) and "Update now", each behind a sheet where the short SHA is typed exactly.
//     "Now" names the workers mid-turn on the map, whose turns would be cut short.
//
// The command is the owner route's `app.update {sha, when, confirm}` (src/server/http/routes/icathos-owner.ts), sent
// through the channel it is given, like the Sites panel's: POST /api/icathos/command, same origin, the page's own
// session, `content-type: application/json` and `x-icathos: 1`. In the desktop app the shell forwards it and adds
// this run's proof. The office decides everything: owner only, desktop only, the typed short SHA, only the offered
// commit, one update at a time. NOTHING COUNTS AS STARTED UNTIL IT SAYS `ok: true`, and what happens after that is
// whatever the feed then shows. Only a live feed is given a channel (panels.ts, the fuzyb/agent-office#93 rule).
import type { ObsUpdate, ObsUpdateState } from '../../server/observer-wire.js';
import { h, markUnavailable, setAttrs, setText, uid } from '../dom.js';

// ── The command ─────────────────────────────────────────────────────────────────────────────────────────────────

export const COMMAND_PATH = '/api/icathos/command';

export interface UpdateCommand { type: 'app.update'; sha: string; when: 'idle' | 'now'; confirm: string }

export type UpdateOutcome =
  /** The office accepted it (`ok: true`), in its words. What happens next is the feed's to show. */
  | { kind: 'done'; code: string; message: string }
  /** Refused or failed: the office's code (or ours: http-NNN, rate-limited, network, bad-answer) and its words. */
  | { kind: 'refused'; code: string; message: string };

/** Where Update's command goes, or why it can't (no channel given). */
export type UpdateChannel = { send(command: UpdateCommand): Promise<UpdateOutcome> } | { unavailable: string };

export type FetchLike = (url: string, init: { method: string; credentials: 'same-origin'; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 600): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const CODE = /^[a-z][a-z0-9-]{0,39}$/;
const SHA = /^[0-9a-f]{40}$/;
export const short = (sha: string): string => sha.slice(0, 7);

/** What an HTTP answer to `app.update` means. Pure: the tests feed it the route's own answers. */
export function readUpdateAnswer(status: number, body: unknown): UpdateOutcome {
  if (status === 429) return { kind: 'refused', code: 'rate-limited', message: 'Too many commands in the last minute; wait a minute and try again.' };
  if (isObj(body) && body.ok === false) {
    const code = str(body.code, 40);
    return { kind: 'refused', code: code && CODE.test(code) ? code : 'refused', message: str(body.message) ?? `The office refused it (HTTP ${status}).` };
  }
  if (status !== 200) {
    const said = isObj(body) ? str(body.error) : null;
    return { kind: 'refused', code: `http-${status}`, message: `The office refused the request (HTTP ${status}${said ? `: ${said}` : ''}).` };
  }
  if (isObj(body) && body.ok === true) {
    const code = str(body.code, 40);
    return { kind: 'done', code: code && CODE.test(code) ? code : 'done', message: str(body.message) ?? 'Accepted.' };
  }
  return { kind: 'refused', code: 'bad-answer', message: "The office's answer couldn't be read, so this can't say whether an update started. Watch this screen before trying again." };
}

/** The exact body the route takes: its four fields, nothing more. */
export function updateBody(c: UpdateCommand): Record<string, unknown> {
  return { type: 'app.update', sha: c.sha, when: c.when, confirm: c.confirm };
}

/** Send `app.update`. Never throws. */
export async function sendUpdate(c: UpdateCommand, fetchImpl: FetchLike): Promise<UpdateOutcome> {
  let res: { status: number; json(): Promise<unknown> };
  try {
    res = await fetchImpl(COMMAND_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-icathos': '1' }, body: JSON.stringify(updateBody(c)) });
  } catch (e) {
    return { kind: 'refused', code: 'network', message: `Couldn't reach the office (${e instanceof Error ? e.name : 'error'}). Nothing was sent.` };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return readUpdateAnswer(res.status, body);
}

/** The channel for this page: the office's route (in the desktop app, through its shell). */
export function updateChannel(fetchImpl: FetchLike): UpdateChannel {
  return { send: (c) => sendUpdate(c, fetchImpl) };
}

// ── What the screen and the top bar say (pure) ──────────────────────────────────────────────────────────────────

/** What the feed says about the update service: `known` once a snapshot has arrived. */
export interface UpdateFacts { known: boolean; update: ObsUpdate | null }

export const UPDATE_WAITING = "Update & restart is waiting for the office's first snapshot, so whether this app can update itself isn't known yet.";
/** The office has no update service: it wasn't started by the Icathos launcher (design §8, L7: this exact sentence). */
export const UPDATE_HAND_RUN = 'Update & restart works only in Icathos opened from its launcher (after the first staged release). This copy was started by hand.';
export const NO_CHANNEL = 'Update needs the live office: only the live feed is given a command channel.';
export const BACK_UNAVAILABLE = 'There is no map to go back to here.';
const BUSY_STATES: readonly ObsUpdateState[] = ['checking', 'preparing', 'waiting-idle', 'restarting'];

/** Why the top bar's button is off (null: it opens this screen). */
export function buttonReason(f: UpdateFacts): string | null {
  if (!f.known) return UPDATE_WAITING;
  return f.update ? null : UPDATE_HAND_RUN;
}

/** The top bar button's text: a short word on where an update is, or the offered short SHA (design §2.4). */
export function buttonText(u: ObsUpdate | null): string {
  if (!u) return 'Update & restart';
  if (u.state === 'preparing' || u.state === 'waiting-idle' || u.state === 'restarting') return 'Updating…';
  if (u.state === 'failed') return 'Update & restart · failed';
  return u.offer ? `Update & restart · ${short(u.offer.sha)}` : 'Update & restart';
}

export type Tone = 'good' | 'warn' | 'bad' | 'muted';

export interface UpdateView {
  title: string;
  /** Where an update is, in the office's words. */
  status: { state: ObsUpdateState; tone: Tone; label: string; text: string };
  installed: string;
  checked: string;
  waitingOn: string[];
  offer: { sha: string; short: string; commits: { short: string; title: string }[]; more: boolean } | null;
  /** Why nothing is offered (or that this is up to date). */
  noOffer: { tone: Tone; text: string } | null;
  actions: { idle: string | null; now: string | null; why: string };
}

const STATE_LABEL: Record<ObsUpdateState, { label: string; tone: Tone }> = {
  idle: { label: 'Idle', tone: 'muted' },
  checking: { label: 'Checking main', tone: 'muted' },
  preparing: { label: 'Building and testing', tone: 'warn' },
  'waiting-idle': { label: 'Waiting for workers to finish their turn', tone: 'warn' },
  restarting: { label: 'Restarting', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
};

/** A time in the owner's zone, or "not yet". */
export function clock(ms: number | null, timeZone: string): string {
  if (ms === null) return 'not yet';
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return 'unknown';
  }
}

/** The screen's view of the update service. `channel`: why there is none (null: there is one). */
export function updateView(f: UpdateFacts, channel: string | null, busy: boolean, timeZone: string): UpdateView {
  const u = f.update;
  if (!u) {
    const why = buttonReason(f) ?? UPDATE_HAND_RUN;
    return {
      title: f.known ? 'Update & restart · not available' : 'Update & restart · not read yet',
      status: { state: 'idle', tone: 'muted', label: f.known ? 'No update service' : 'Not read yet', text: why },
      installed: 'unknown', checked: 'not yet', waitingOn: [], offer: null, noOffer: null,
      actions: { idle: why, now: why, why },
    };
  }
  const offer = u.offer ? { sha: u.offer.sha, short: short(u.offer.sha), commits: u.offer.commits.map((c) => ({ short: short(c.sha), title: c.title })), more: u.offer.more } : null;
  let noOffer: UpdateView['noOffer'] = null;
  if (!offer) {
    if (u.notOffered) noOffer = { tone: u.notOffered.reason === 'checks-unknown' || u.notOffered.reason === 'error' ? 'muted' : 'warn', text: u.notOffered.message };
    else if (u.checkedAt === null) noOffer = { tone: 'muted', text: "Main hasn't been checked yet. The office checks it shortly after it starts, then every few hours." };
    else noOffer = { tone: 'good', text: "Up to date: this is main's latest commit." };
  }
  // Idle says what that means here: an offer, up to date, or just idle (nothing offered, for the reason shown).
  const s: { label: string; tone: Tone } =
    u.state !== 'idle' ? STATE_LABEL[u.state]
    : offer ? { label: `${offer.short} offered`, tone: 'good' }
    : noOffer?.tone === 'good' ? { label: 'Up to date', tone: 'good' }
    : STATE_LABEL.idle;
  const text = u.message ?? (u.state === 'idle' ? (offer ? `${offer.short} is offered. It is built and tested while Icathos keeps running, then Icathos restarts.` : 'Nothing to do.') : s.label);
  let why = '';
  let off: string | null = null;
  if (channel) off = channel;
  else if (busy) off = "Waiting for the office's answer.";
  else if (BUSY_STATES.includes(u.state)) off = `An update is already under way (${s.label.toLowerCase()}).`;
  else if (!offer || !SHA.test(offer.sha)) off = 'No version is offered now, so there is nothing to install.';
  if (off) why = off;
  else why = `Update when idle waits until no worker is mid-turn. Update now restarts as soon as ${offer!.short} is built and tested, cutting short any turn in progress. Either way the version is built and tested first, and a failed start rolls back.`;
  return {
    title: `Update & restart · ${s.label.toLowerCase()}`,
    status: { state: u.state, tone: s.tone, label: s.label, text },
    installed: u.current ? short(u.current) : 'not recorded',
    checked: clock(u.checkedAt, timeZone),
    waitingOn: [...u.waitingOn],
    offer,
    noOffer,
    actions: { idle: off, now: off, why },
  };
}

/** Whether what was typed confirms `sha`, as the office compares it (trimmed, any case). */
export function typedMatches(typed: string, sha: string): boolean {
  return typed.trim().replace(/\s+/g, ' ').toLowerCase() === short(sha).toLowerCase();
}

/** The confirmation sheet's text for one choice. `midTurn`: the map's workers mid-turn now. */
export function sheetView(sha: string, when: 'idle' | 'now', midTurn: readonly string[]): { title: string; notes: string[]; confirmText: string; button: string } {
  const notes = ['Icathos builds and tests this version in the background first. If it fails, nothing changes. If the new version fails to start, the launcher rolls back to this one.'];
  if (when === 'idle') notes.push('It restarts once no worker is mid-turn. Workers keep working until then.');
  else if (midTurn.length) notes.push(`It restarts as soon as it is ready, even mid-turn. These workers are mid-turn on the map now, and their turns would be cut short: ${midTurn.join(', ')}.`);
  else notes.push('It restarts as soon as it is ready, even if a worker has started a turn by then. No worker is mid-turn on the map now.');
  notes.push("A version that changes packages or Electron isn't installed from here: it stops before anything switches, and goes through the owner-run install script instead.");
  return { title: `${when === 'idle' ? 'Update when idle' : 'Update now'} to ${short(sha)}`, notes, confirmText: short(sha), button: when === 'idle' ? 'Update when idle' : 'Update now' };
}

/** How the office's answer reads on the screen. */
export function outcomeView(o: UpdateOutcome): { tone: Tone; title: string; text: string } {
  if (o.kind === 'done') return { tone: 'good', title: 'Started', text: `${o.message || 'Accepted.'} This screen follows it from here.` };
  if (o.code === 'bad-answer') return { tone: 'warn', title: 'Not known', text: o.message };
  // The office's own refusals already say "Nothing was started." (src/server/icathos-update.ts); ours may not.
  return { tone: 'bad', title: 'Not started', text: /nothing (was|is|new was) started|nothing was sent|nothing restarts/i.test(o.message) ? o.message : `${o.message} Nothing was started.` };
}

// ── The screen ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface UpdatePanelOptions {
  onBack?(): void;
  /** Where the command goes; without one, the buttons are off with the reason. */
  channel?: UpdateChannel;
  /** The map's workers mid-turn now, named in the "Update now" sheet. */
  midTurn?(): readonly string[];
  timeZone?: string;
  reducedMotion?: boolean;
}

export interface UpdatePanel {
  readonly root: HTMLElement;
  update(facts: UpdateFacts): void;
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

const row = (label: string, value: HTMLElement) => h('div', { class: 'ics-row' }, h('span', { class: 'ics-row-label' }, label), value);

/** Mount the screen in `host` (it uses the Sites screen's layout and styles, sites.css, loaded by panels/index.ts). */
export function mountUpdate(host: HTMLElement, opts: UpdatePanelOptions = {}): UpdatePanel {
  const tz = opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const unavailable = !opts.channel ? NO_CHANNEL : 'unavailable' in opts.channel ? opts.channel.unavailable : null;
  let facts: UpdateFacts = { known: false, update: null };
  let busy = false;
  /** The office's last answer. Never holds the command. */
  let answer: UpdateOutcome | null = null;
  /** Where the feed was when that answer came; once it moves on, the answer is shown dimmed, as an earlier one. */
  let answeredIn: string | null = null;
  const feedAt = (f: UpdateFacts): string => (f.update ? `${f.update.state}:${f.update.sha ?? ''}` : f.known ? 'none' : 'unknown');

  const h1 = h('h1', { class: 'ics-h1' });
  const backNote = h('span', { class: 'ics-sr', id: uid('icu-back-why') });
  const back = h('button', { type: 'button', class: 'ics-back' }, 'Back to map');
  markUnavailable(back, opts.onBack ? null : BACK_UNAVAILABLE, backNote);
  back.addEventListener('click', () => !back.disabled && opts.onBack?.());
  const header = h('header', { class: 'ics-head' }, h('div', { class: 'ics-brand' }, mark(), h('span', { class: 'ics-wordmark' }, 'ICATHOS')), h1, h('div', { class: 'ics-spacer' }), back, backNote);

  const stateChip = h('span', { class: 'ics-chip', 'data-role': 'state' });
  const statusText = h('p', { class: 'ics-main', 'data-role': 'status', role: 'status', 'aria-live': 'polite' });
  const waiting = h('ul', { class: 'ics-commits', 'data-role': 'waiting-on' });
  const installed = h('span', { class: 'ics-row-value', 'data-role': 'installed' });
  const checked = h('span', { class: 'ics-row-value', 'data-role': 'checked' });
  const offerHead = h('p', { class: 'ics-main', 'data-role': 'offer' });
  const commits = h('ul', { class: 'ics-commits', 'data-role': 'commits' });
  const more = h('p', { class: 'ics-row-note', 'data-role': 'more' }, 'and more: only the latest 30 are listed.');
  const noOffer = h('p', { class: 'ics-main', 'data-role': 'no-offer' });
  const why = h('p', { class: 'ics-why', id: uid('icu-actions-why') });
  const idle = h('button', { type: 'button', class: 'ics-btn ics-btn-gold', 'data-action': 'idle' }, 'Update when idle');
  const now = h('button', { type: 'button', class: 'ics-btn ics-btn-warn', 'data-action': 'now' }, 'Update now');
  // tabindex -1: focus goes here after a send, so the screen's Escape still works while both buttons are off.
  const result = h('div', { class: 'ics-result', role: 'status', 'aria-live': 'polite', tabindex: '-1', hidden: true });
  const sec = (title: string, ...children: (Node | null)[]) => h('section', { class: 'ics-sec' }, h('h3', { class: 'ics-sec-title' }, title), ...children);

  const card = h(
    'article',
    { class: 'ics-card', 'aria-labelledby': 'icu-card-title' },
    h('div', { class: 'ics-card-head' }, h('div', {}, h('h2', { class: 'ics-title', id: 'icu-card-title' }, 'Icathos'), h('div', { class: 'ics-sub' }, 'The app and its office, as the Icathos launcher installed them')), h('div', { class: 'ics-chips' }, stateChip)),
    h('div', { class: 'ics-grid' }, sec('Now', statusText, waiting), sec('This version', h('div', { class: 'ics-rows' }, row('Installed', installed), row('Main last checked', checked))), sec("What's new", offerHead, commits, more, noOffer)),
    h('div', { class: 'ics-actions' }, idle, now),
    why,
    result,
  );
  const sheet = h('div', { class: 'ics-sheet', hidden: true });
  const foot = h('p', { class: 'ics-foot' }, h('span', {}, 'Read from the office\'s update service. Update goes to the office, which decides: owner only, in the desktop app, with the short SHA typed. Only its answer counts.'));
  const root = h('section', { class: 'ics-sites icu-update', 'aria-label': 'Update & restart', 'data-icathos-update': '' }, header, h('div', { class: 'ics-body', style: 'grid-template-columns: 1fr' }, card), foot, sheet);
  root.classList.toggle('ics-reduced', Boolean(opts.reducedMotion));
  host.append(root);

  /** Focus `el` if it can take it; else the answer box, else Back, so focus never falls out of the screen. */
  function focusWithin(el: HTMLElement | null): void {
    if (el && el.isConnected && !(el as HTMLButtonElement).disabled) el.focus();
    else if (!result.hidden) result.focus();
    else back.focus();
  }

  let opener: HTMLElement | null = null;
  /** Close the sheet (✕, Cancel or Escape) and put focus back where it was. */
  function closeSheet(): void {
    sheet.replaceChildren();
    sheet.hidden = true;
    focusWithin(opener);
    opener = null;
  }

  async function send(command: UpdateCommand): Promise<void> {
    if (!opts.channel || 'unavailable' in opts.channel) return;
    busy = true;
    answer = null;
    answeredIn = null;
    render();
    // Both buttons are off now: focus goes to the answer box (it says it's waiting), not to a button that just went off.
    result.focus();
    answer = await opts.channel.send(command);
    answeredIn = feedAt(facts);
    busy = false;
    render();
  }

  function openSheet(when: 'idle' | 'now', from: HTMLElement): void {
    const v = updateView(facts, unavailable, busy, tz);
    const which = when === 'idle' ? v.actions.idle : v.actions.now;
    if (which || !v.offer) return;
    const sha = v.offer.sha;
    const s = sheetView(sha, when, when === 'now' ? (opts.midTurn?.() ?? []) : []);
    opener = from;
    const typed = h('input', { class: 'ics-input', type: 'text', 'data-field': 'confirm', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', maxlength: '60' }) as HTMLInputElement;
    const confirmBtn = h('button', { type: 'button', class: when === 'idle' ? 'ics-btn ics-btn-gold' : 'ics-btn ics-btn-warn', 'data-sheet': 'confirm', disabled: true }, s.button);
    const cancel = h('button', { type: 'button', class: 'ics-btn', 'data-sheet': 'cancel' }, 'Cancel');
    cancel.addEventListener('click', closeSheet);
    // Every modal has a top-right ✕ (AGENTS.md). Styled inline: the shared sites.css isn't this PR's to change.
    const close = h(
      'button',
      {
        type: 'button', 'data-sheet': 'close', 'aria-label': 'Close', title: 'Close',
        style: 'position: absolute; top: 12px; right: 12px; width: 30px; height: 30px; padding: 0; border-radius: 8px; border: 1px solid #343a55; background: transparent; color: var(--ics-soft, #c9cbe0); font-size: 15px; line-height: 1; cursor: pointer;',
      },
      '✕',
    );
    close.addEventListener('click', closeSheet);
    const ready = () => typedMatches(typed.value, sha);
    const submit = () => {
      const confirm = typed.value;
      sheet.replaceChildren();
      sheet.hidden = true;
      opener = null; // send() puts focus on the answer box: the button that opened the sheet goes off while it waits
      void send({ type: 'app.update', sha, when, confirm });
    };
    const box = h(
      'div',
      { class: 'ics-sheet-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'icu-sheet-title', style: 'position: relative' },
      close,
      h('h2', { class: 'ics-sheet-title', id: 'icu-sheet-title', style: 'padding-right: 40px' }, s.title),
      ...s.notes.map((n) => h('p', { class: 'ics-sheet-note' }, n)),
      h('label', { class: 'ics-field' }, h('span', {}, `Type "${s.confirmText}" to confirm`), typed),
      h('div', { class: 'ics-sheet-actions' }, confirmBtn, cancel),
    );
    typed.addEventListener('input', () => (confirmBtn.disabled = !ready()));
    typed.addEventListener('keydown', (e) => e.key === 'Enter' && ready() && submit());
    confirmBtn.addEventListener('click', () => ready() && submit());
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // the sheet closes, not the screen
      closeSheet();
    });
    sheet.replaceChildren(box);
    sheet.hidden = false;
    typed.focus();
  }
  idle.addEventListener('click', () => !idle.disabled && openSheet('idle', idle));
  now.addEventListener('click', () => !now.disabled && openSheet('now', now));

  function render(): void {
    const v = updateView(facts, unavailable, busy, tz);
    setText(h1, v.title);
    setText(stateChip, v.status.label);
    setAttrs(stateChip, { 'data-tone': v.status.tone });
    setAttrs(root, { 'data-state': facts.update ? v.status.state : facts.known ? 'none' : 'unknown' });
    setText(statusText, v.status.text);
    waiting.hidden = v.waitingOn.length === 0;
    waiting.replaceChildren(...v.waitingOn.map((n) => h('li', {}, h('span', {}, n))));
    setText(installed, v.installed);
    setText(checked, v.checked);
    offerHead.hidden = v.offer === null;
    commits.hidden = v.offer === null;
    more.hidden = !v.offer?.more;
    if (v.offer) {
      setText(offerHead, `${v.offer.short} is offered: ${v.offer.commits.length} new commit${v.offer.commits.length === 1 ? '' : 's'}${v.offer.more ? ' listed' : ''} on main since ${facts.update?.current ? v.installed : 'the installed version'}.`);
      commits.replaceChildren(...v.offer.commits.map((c) => h('li', {}, h('code', {}, c.short), h('span', { title: c.title }, c.title))));
    } else commits.replaceChildren();
    noOffer.hidden = v.noOffer === null;
    setText(noOffer, v.noOffer?.text ?? '');
    setAttrs(noOffer, { 'data-tone': v.noOffer?.tone ?? null });
    markUnavailable(idle, v.actions.idle, why);
    markUnavailable(now, v.actions.now, why);
    setText(why, v.actions.why);
    result.hidden = answer === null && !busy;
    if (answer) {
      const o = outcomeView(answer);
      // Once the feed has moved on from where it was answered, the state above is current: the answer is dimmed.
      const stale = answeredIn !== null && answeredIn !== feedAt(facts);
      setAttrs(result, { 'data-tone': o.tone, 'data-code': answer.code, 'data-stale': stale, style: stale ? 'opacity: 0.55' : null });
      result.replaceChildren(
        h('div', { class: 'ics-result-title' }, `Update: ${o.title}${stale ? ' (an earlier answer)' : ''}`),
        h('p', { class: 'ics-result-text' }, stale ? `${o.text} The office has moved on since: the state above is current.` : o.text),
      );
    } else if (busy) {
      setAttrs(result, { 'data-tone': 'muted', 'data-code': 'sending', 'data-stale': null, style: null });
      result.replaceChildren(h('div', { class: 'ics-result-title' }, 'Update: Sent'), h('p', { class: 'ics-result-text' }, "Waiting for the office's answer."));
    }
  }
  render();

  return {
    root,
    update(next) {
      facts = next;
      render();
    },
    destroy() {
      root.remove();
    },
  };
}
