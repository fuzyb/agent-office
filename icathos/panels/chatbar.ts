// The bottom row: the chat bar (the Chief, the selected unit or a district, with the owner's thread
// with that target) and the team channel (worker-to-worker messages).
//
// Stage 3 (icathos/api/track.ts): both read the track stream. The thread shows the owner's chat
// with the current target; the team channel shows who said what to whom, and when. Without the
// track stream (or with its feed off) each says "not in the feed yet", never "no messages".
//
// Sending: live Talk (the contract's `talk.send`) waits for the owner's decision, so Send and the
// message box are disabled, with that reason under the bar. Nothing is ever shown as sent that
// wasn't. The targets still switch, to read each thread.
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import { h, isUnavailable, markUnavailable, setAttrs, setText, uid } from './dom.js';
import type { ReadonlyTrackSnapshot } from '../api/track.js';
import type { TalkTarget } from '../api/track-protocol.js';
import { channelView, threadView, type FeedView, type LineView, type PartyView } from './talk-view.js';

export const TALK_WAITS = "Sending waits for the owner's decision on live Talk, so nothing is sent yet.";
export const MAX_MESSAGE = 4000;

export type ChatTarget = 'chief' | 'unit' | 'district';

export interface ChatModel {
  chief: { id: WorkerId; name: string } | null;
  unit: { id: WorkerId; name: string } | null;
  /** The district in view (the top bar's), for the District target. */
  district: { id: string; name: string } | null;
  /** False before the first snapshot. */
  ready: boolean;
  /** The v1 snapshot, for unit colours; `null` before the first one. */
  snapshot: Snapshot | null;
  /** The track stream (`null`: not connected, so Stage 3 data is not in the feed). */
  track: ReadonlyTrackSnapshot | null;
  /** Exactly the track store's `live`; anything else dims the lines and says "not live". */
  trackLive: boolean;
  timeZone: string;
}

export interface ChatBar {
  el: HTMLElement;
  update(m: ChatModel): void;
  /** Aim at a target (Talk on the unit card) and move focus to its button. */
  aim(target: ChatTarget): void;
}

function partyEl(p: PartyView): HTMLElement {
  return h('span', { class: p.provider === 'claude' ? 'icp-claude' : p.provider === 'codex' ? 'icp-codex' : 'icp-party' }, p.name);
}

/** One message line: "Builder 2 → Designer: text", with its time and attachments. */
function lineEl(l: LineView, withTo: boolean): HTMLElement {
  return h(
    'div',
    { class: 'icp-line', 'data-message': l.id },
    h('time', { class: 'icp-line-time', title: l.when }, l.time),
    ' ',
    partyEl(l.from),
    withTo ? h('span', { class: 'icp-arrow', 'aria-label': 'to' }, ' → ') : null,
    withTo ? partyEl(l.to) : null,
    ': ',
    h('span', { class: 'icp-line-text' }, l.text),
    l.attachments ? h('span', { class: 'icp-line-media' }, ` · ${l.attachments}`) : null,
  );
}

function renderFeed(box: HTMLElement, v: FeedView, withTo: boolean, key: { last: string }): void {
  const k = v.kind === 'lines' ? `L${v.lines.map((l) => `${l.id}@${l.time}`).join('|')}` : `${v.kind}:${v.text}`;
  if (k === key.last) return; // unchanged: keep the scroll position
  key.last = k;
  setAttrs(box, { 'data-feed': v.kind });
  if (v.kind !== 'lines') {
    box.replaceChildren(h('div', { class: v.kind === 'not-in-feed' ? 'icp-not-in-feed' : 'icp-feed-empty' }, v.text));
    return;
  }
  box.replaceChildren(...v.lines.map((l) => lineEl(l, withTo)));
  box.scrollTop = box.scrollHeight; // newest at the bottom, in view
}

export function createChatBar(): ChatBar {
  // Reasons for disabled targets and Send, shown as visible text under the bar (a disabled button takes no focus).
  const notes = {
    chief: h('span', { class: 'icp-why-item', id: uid('icp-chief-why') }),
    unit: h('span', { class: 'icp-why-item', id: uid('icp-unit-why') }),
    district: h('span', { class: 'icp-why-item', id: uid('icp-district-why') }),
    send: h('span', { class: 'icp-why-item', id: uid('icp-send-why') }),
  };
  const targets = {
    chief: h('button', { type: 'button', class: 'icp-target', 'data-target': 'chief' }, 'Chief'),
    unit: h('button', { type: 'button', class: 'icp-target', 'data-target': 'unit' }, 'Unit'),
    district: h('button', { type: 'button', class: 'icp-target', 'data-target': 'district' }, 'District'),
  };
  const inputId = uid('icp-msg');
  const input = h('input', { id: inputId, type: 'text', class: 'icp-input', maxlength: MAX_MESSAGE, autocomplete: 'off' });
  input.disabled = true;
  const send = h('button', { type: 'button', class: 'icp-btn icp-btn-primary icp-send' }, 'Send');
  markUnavailable(send, TALK_WAITS, notes.send);
  setAttrs(input, { 'aria-describedby': notes.send.id });

  const threadHead = h('div', { class: 'icp-label icp-thread-h' });
  const thread = h('div', { class: 'icp-thread', role: 'log', tabindex: 0 });
  const chat = h(
    'div',
    { class: 'icp-glass icp-chat icp-interactive' },
    threadHead,
    thread,
    h('div', { class: 'icp-chat-row' }, h('div', { class: 'icp-targets', role: 'group', 'aria-label': 'Talk to' }, targets.chief, targets.unit, targets.district), h('label', { class: 'icp-sr', for: inputId }, 'Message'), input, send),
    h('div', { class: 'icp-why' }, notes.chief, notes.unit, notes.district, notes.send),
  );
  const lines = h('div', { class: 'icp-channel-lines', role: 'log', 'aria-label': 'Team channel messages', tabindex: 0 });
  const channelState = h('span', { class: 'icp-channel-note' });
  const channel = h(
    'section',
    { class: 'icp-glass icp-channel icp-interactive', 'aria-labelledby': 'icp-channel-h' },
    h('div', { class: 'icp-channel-top' }, h('h2', { class: 'icp-label icp-channel-h', id: 'icp-channel-h' }, 'TEAM CHANNEL'), channelState),
    lines,
  );
  const el = h('div', { class: 'icp-bottom' }, chat, channel);

  let model: ChatModel = { chief: null, unit: null, district: null, ready: false, snapshot: null, track: null, trackLive: false, timeZone: 'UTC' };
  let target: ChatTarget = 'unit';
  const threadKey = { last: '' };
  const channelKey = { last: '' };

  function who(): { name: string; t: TalkTarget } | null {
    if (target === 'chief' && model.chief) return { name: model.chief.name, t: { kind: 'worker', workerId: model.chief.id } };
    if (target === 'unit' && model.unit) return { name: model.unit.name, t: { kind: 'worker', workerId: model.unit.id } };
    if (target === 'district' && model.district) return { name: `${model.district.name} district`, t: { kind: 'district', districtId: model.district.id } };
    return null;
  }

  function render(): void {
    // Fall back to a target that exists.
    if (target === 'unit' && !model.unit) target = 'chief';
    if (target === 'chief' && !model.chief && model.unit) target = 'unit';
    setText(targets.unit, model.unit?.name ?? 'Unit');
    setText(targets.district, model.district?.name ?? 'District');
    markUnavailable(targets.unit, model.unit ? null : 'Select a unit on the map first.', notes.unit);
    markUnavailable(targets.chief, model.chief ? null : model.ready ? 'No Chief in the snapshot.' : 'Waiting for the first snapshot.', notes.chief);
    markUnavailable(targets.district, model.district ? null : model.ready ? 'No district in the snapshot.' : 'Waiting for the first snapshot.', notes.district);
    for (const [k, b] of Object.entries(targets)) setAttrs(b, { 'aria-pressed': k === target ? 'true' : 'false' });
    const w = who();
    setAttrs(input, { placeholder: w ? `Message ${w.name}…` : 'Choose who to talk to' });

    const notLive = model.track !== null && !model.trackLive;
    setText(threadHead, w ? `THREAD WITH ${w.name.toUpperCase()}${notLive ? ' · NOT LIVE' : ''}` : 'THREAD');
    setAttrs(thread, { 'aria-label': w ? `Your messages with ${w.name}` : 'Your messages', 'data-live': notLive ? 'false' : null });
    // Before the first snapshot the panels show no figures at all, and that includes messages.
    const waiting: FeedView = { kind: 'empty', text: 'Waiting for the first snapshot.' };
    renderFeed(thread, model.ready ? threadView(model.track, w?.t ?? null, w?.name ?? null, model.snapshot, model.timeZone) : waiting, false, threadKey);

    setText(channelState, notLive && model.ready ? 'not live' : '');
    setAttrs(lines, { 'data-live': notLive ? 'false' : null });
    renderFeed(lines, model.ready ? channelView(model.track, model.snapshot, model.timeZone) : waiting, true, channelKey);
  }

  for (const [k, b] of Object.entries(targets) as [ChatTarget, HTMLButtonElement][]) {
    b.addEventListener('click', () => {
      if (isUnavailable(b)) return;
      target = k;
      render();
    });
  }

  render();

  return {
    el,
    update(m) {
      // A newly selected unit becomes the target (without moving focus).
      if (m.unit && m.unit.id !== model.unit?.id) target = 'unit';
      model = m;
      render();
    },
    aim(t) {
      target = t;
      render();
      if (!isUnavailable(targets[t])) targets[t].focus();
    },
  };
}
