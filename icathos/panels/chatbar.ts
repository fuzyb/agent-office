// The bottom row: the chat bar (the Chief, the selected unit or a district, with the owner's thread
// with that target) and the team channel (worker-to-worker messages).
//
// Stage 3 (icathos/api/track.ts): both read the track stream. The thread shows the owner's chat
// with the current target; the team channel shows who said what to whom, and when. Without the
// track stream (or with its feed off) each says "not in the feed yet", never "no messages".
//
// Sending (live Talk): Send hands the contract's `talk.send` to the talk channel (talk-client.ts:
// the office's POST /api/icathos/command). Nothing is shown as sent until the server says it was
// delivered; every refusal (busy, paused, an open prompt, rate-limited, an unknown worker, a failed
// request) is said under the bar in the server's own words, and the typed text stays in the box.
// One send at a time. Where Talk isn't available (a talk channel with a reason, e.g. a page that can't
// reach the office), Send and the box are disabled with that reason. The thread itself only ever shows what the feed reports.
import type { ReadonlySnapshot as Snapshot } from '../api/events.js';
import type { WorkerId } from '../api/model.js';
import { h, isUnavailable, markUnavailable, setAttrs, setText, uid } from './dom.js';
import type { ReadonlyTrackSnapshot } from '../api/track.js';
import type { TalkTarget, TrackCommand } from '../api/track-protocol.js';
import type { TalkOutcome } from './talk-client.js';
import { channelView, threadView, type FeedView, type LineView, type PartyView } from './talk-view.js';

export const MAX_MESSAGE = 4000;

/** Where the chat bar's messages go: a channel that sends, or the reason there is none. */
export type TalkChannel = { send(command: Extract<TrackCommand, { type: 'talk.send' }>): Promise<TalkOutcome> } | { unavailable: string };

export type ChatTarget = 'chief' | 'unit' | 'district';

export interface ChatModel {
  chief: { id: WorkerId; name: string } | null;
  unit: { id: WorkerId; name: string } | null;
  /** The district in view (the top bar's), for the District target. */
  district: { id: string; name: string } | null;
  /** False before the first snapshot. */
  ready: boolean;
  /** The v1 snapshot, for unit colours and names; `null` before the first one. */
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
  /** Aim at a target (Talk on the unit card) and move focus to the message box (or the target). */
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

/** The outcome in plain words, with worker names where the snapshot has them. Exported for the tests. */
export function outcomeText(o: TalkOutcome, toName: string, nameOf: (id: string) => string): string {
  const refusals = (rs: { workerId: string; message: string }[]) => rs.map((r) => r.message).join(' ');
  switch (o.kind) {
    case 'sent': {
      const to = o.delivered.length === 1 ? nameOf(o.delivered[0]) : `${o.delivered.length} units (${o.delivered.map(nameOf).join(', ')})`;
      const head = `Sent to ${to}. ${o.delivered.length === 1 ? 'It answers' : 'They answer'} when ${o.delivered.length === 1 ? 'it next takes' : 'each next takes'} a turn.`;
      return o.refused.length ? `${head} Not sent to ${o.refused.map((r) => nameOf(r.workerId)).join(', ')}: ${refusals(o.refused)}` : head;
    }
    case 'refused':
      return o.refused.length ? `Not sent. ${refusals(o.refused)}` : `Not sent: no unit in ${toName} took it.`;
    case 'error':
      return `Not sent: ${o.message}`;
  }
}

export function createChatBar(talk: TalkChannel): ChatBar {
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
  const send = h('button', { type: 'button', class: 'icp-btn icp-btn-primary icp-send' }, 'Send');
  const status = h('div', { class: 'icp-chat-status', role: 'status', id: uid('icp-chat-status') });
  setAttrs(input, { 'aria-describedby': `${notes.send.id} ${status.id}` });

  const threadHead = h('div', { class: 'icp-label icp-thread-h' });
  const thread = h('div', { class: 'icp-thread', role: 'log', tabindex: 0 });
  const chat = h(
    'div',
    { class: 'icp-glass icp-chat icp-interactive' },
    threadHead,
    thread,
    h('div', { class: 'icp-chat-row' }, h('div', { class: 'icp-targets', role: 'group', 'aria-label': 'Talk to' }, targets.chief, targets.unit, targets.district), h('label', { class: 'icp-sr', for: inputId }, 'Message'), input, send),
    status,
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
  let pending = false;
  const threadKey = { last: '' };
  const channelKey = { last: '' };

  function who(): { name: string; t: TalkTarget } | null {
    if (target === 'chief' && model.chief) return { name: model.chief.name, t: { kind: 'worker', workerId: model.chief.id } };
    if (target === 'unit' && model.unit) return { name: model.unit.name, t: { kind: 'worker', workerId: model.unit.id } };
    if (target === 'district' && model.district) return { name: `${model.district.name} district`, t: { kind: 'district', districtId: model.district.id } };
    return null;
  }

  function nameOf(id: string): string {
    return model.snapshot?.workers.find((w) => w.id === id)?.name ?? id;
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

    // Send: unavailable with its reason (no channel), or with no one to send to; otherwise live.
    const why = 'unavailable' in talk ? talk.unavailable : !w ? (model.ready ? 'Choose who to talk to first.' : 'Waiting for the first snapshot.') : null;
    markUnavailable(send, why, notes.send);
    input.disabled = why !== null;
    setAttrs(input, { 'aria-describedby': `${notes.send.id} ${status.id}` });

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

  async function submit(): Promise<void> {
    if ('unavailable' in talk || isUnavailable(send) || pending) return;
    const w = who();
    if (!w) return;
    const text = input.value.trim();
    if (!text) {
      setText(status, 'Type a message first.');
      return;
    }
    pending = true;
    setAttrs(send, { 'aria-busy': 'true' });
    setAttrs(chat, { 'data-sending': 'true' });
    setText(status, `Sending to ${w.name}…`);
    try {
      const outcome = await talk.send({ type: 'talk.send', target: w.t, text });
      setText(status, outcomeText(outcome, w.name, nameOf));
      setAttrs(chat, { 'data-outcome': outcome.kind });
      // Only a message the server delivered leaves the box; anything refused stays, so nothing typed is lost.
      if (outcome.kind === 'sent' && input.value.trim() === text) input.value = '';
    } finally {
      pending = false;
      setAttrs(send, { 'aria-busy': null });
      setAttrs(chat, { 'data-sending': null });
    }
  }

  for (const [k, b] of Object.entries(targets) as [ChatTarget, HTMLButtonElement][]) {
    b.addEventListener('click', () => {
      if (isUnavailable(b)) return;
      if (k !== target) setText(status, '');
      target = k;
      render();
    });
  }
  send.addEventListener('click', () => void submit());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
  });

  render();

  return {
    el,
    update(m) {
      // A newly selected unit becomes the target (without moving focus).
      if (m.unit && m.unit.id !== model.unit?.id) {
        target = 'unit';
        if (!pending) setText(status, '');
      }
      model = m;
      render();
    },
    aim(t) {
      target = t;
      render();
      if (!input.disabled) input.focus();
      else if (!isUnavailable(targets[t])) targets[t].focus();
    },
  };
}
