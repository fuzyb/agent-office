// The bottom row: the chat bar (talk to the Chief or the selected unit) and the team channel.
//
// The chat bar sends the contract's `worker.talk`. Talking to a whole district has no command yet,
// so that target is unavailable with its reason. Every result, including a refusal such as `busy`,
// is said under the bar; nothing is dropped silently. While a send is in flight, no second one starts.
import type { Command, CommandResult, Provider, WorkerId } from './contract.js';
import { h, isUnavailable, markUnavailable, setAttrs, setText, uid } from './dom.js';
import type { ChannelLine } from './side-view.js';
import { NO_CHANNEL, resultText } from './unitcard.js';

export const DISTRICT_TALK_UNAVAILABLE = "Talking to a whole district isn't in the API yet.";
export const MAX_MESSAGE = 4000;

export type ChatTarget = 'chief' | 'unit' | 'district';

export interface ChatModel {
  chief: { id: WorkerId; name: string } | null;
  unit: { id: WorkerId; name: string } | null;
  channel: ChannelLine[];
  /** `null` before the first snapshot. */
  ready: boolean;
}

export interface ChatBar {
  el: HTMLElement;
  update(m: ChatModel): void;
  /** Aim at a target (Talk on the unit card) and focus the message box. */
  aim(target: ChatTarget): void;
}

const CLOAK: Record<Provider, string> = { claude: 'icp-claude', codex: 'icp-codex' };

export function createChatBar(onCommand?: (c: Command) => Promise<CommandResult>): ChatBar {
  const notes = {
    chief: h('span', { class: 'icp-sr', id: uid('icp-chief-why') }),
    unit: h('span', { class: 'icp-sr', id: uid('icp-unit-why') }),
    district: h('span', { class: 'icp-sr', id: uid('icp-district-why') }),
    send: h('span', { class: 'icp-sr', id: uid('icp-send-why') }),
  };
  const targets = {
    chief: h('button', { type: 'button', class: 'icp-target', 'data-target': 'chief' }, 'Chief'),
    unit: h('button', { type: 'button', class: 'icp-target', 'data-target': 'unit' }, 'Unit'),
    district: h('button', { type: 'button', class: 'icp-target', 'data-target': 'district' }, 'District'),
  };
  markUnavailable(targets.district, DISTRICT_TALK_UNAVAILABLE, notes.district);
  const inputId = uid('icp-msg');
  const input = h('input', { id: inputId, type: 'text', class: 'icp-input', maxlength: MAX_MESSAGE, autocomplete: 'off' });
  const send = h('button', { type: 'button', class: 'icp-btn icp-btn-primary icp-send' }, 'Send');
  markUnavailable(send, onCommand ? null : NO_CHANNEL, notes.send);
  const status = h('div', { class: 'icp-chat-status', role: 'status' });

  const chat = h(
    'div',
    { class: 'icp-glass icp-chat icp-interactive' },
    h('div', { class: 'icp-chat-row' }, h('div', { class: 'icp-targets', role: 'group', 'aria-label': 'Talk to' }, targets.chief, targets.unit, targets.district), h('label', { class: 'icp-sr', for: inputId }, 'Message'), input, send),
    status,
    notes.chief,
    notes.unit,
    notes.district,
    notes.send,
  );
  const lines = h('div', { class: 'icp-channel-lines' });
  const channel = h(
    'section',
    { class: 'icp-glass icp-channel icp-interactive', 'aria-labelledby': 'icp-channel-h', tabindex: 0 },
    h('h2', { class: 'icp-label icp-channel-h', id: 'icp-channel-h' }, 'TEAM CHANNEL'),
    lines,
  );
  const el = h('div', { class: 'icp-bottom' }, chat, channel);

  let model: ChatModel = { chief: null, unit: null, channel: [], ready: false };
  let target: ChatTarget = 'unit';
  let pending = false;

  function who(): { id: WorkerId; name: string } | null {
    return target === 'chief' ? model.chief : target === 'unit' ? model.unit : null;
  }

  function render(): void {
    // Fall back to a target that exists.
    if (target === 'unit' && !model.unit) target = 'chief';
    if (target === 'chief' && !model.chief && model.unit) target = 'unit';
    setText(targets.unit, model.unit?.name ?? 'Unit');
    markUnavailable(targets.unit, model.unit ? null : 'Select a unit on the map first.', notes.unit);
    markUnavailable(targets.chief, model.chief ? null : model.ready ? 'No Chief in the snapshot.' : 'Waiting for the first snapshot.', notes.chief);
    for (const [k, b] of Object.entries(targets)) setAttrs(b, { 'aria-pressed': k === target ? 'true' : 'false' });
    const w = who();
    setAttrs(input, { placeholder: w ? `Message ${w.name}…` : 'Choose who to talk to', 'aria-describedby': status.id || null });
    input.disabled = !w;

    lines.replaceChildren(
      h('div', { class: 'icp-channel-note' }, "Direct messages aren't in the API yet · each unit's latest words"),
      ...(model.channel.length
        ? model.channel.map((l) => h('div', { class: 'icp-channel-line', 'data-worker': l.workerId }, h('span', { class: CLOAK[l.provider] }, l.name), `: ${l.text}`))
        : [h('div', { class: 'icp-faint' }, model.ready ? 'No messages reported.' : '…')]),
    );
  }

  for (const [k, b] of Object.entries(targets) as [ChatTarget, HTMLButtonElement][]) {
    b.addEventListener('click', () => {
      if (isUnavailable(b)) return;
      target = k;
      render();
      input.focus();
    });
  }

  async function submit(): Promise<void> {
    if (isUnavailable(send) || !onCommand || pending) return;
    const w = who();
    const text = input.value.trim();
    if (!w) return;
    if (!text) {
      setText(status, 'Type a message first.');
      return;
    }
    const cmd: Command = { type: 'worker.talk', workerId: w.id, text };
    pending = true;
    setAttrs(send, { 'aria-busy': 'true' });
    try {
      const r = await onCommand(cmd);
      setText(status, resultText(cmd, w.name, r));
      if (r.ok) input.value = ''; // a refused message stays in the box, so nothing typed is lost
    } catch (e) {
      setText(status, `Couldn't reach the backend: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      pending = false;
      setAttrs(send, { 'aria-busy': null });
    }
  }
  send.addEventListener('click', () => void submit());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
  });

  status.id = uid('icp-chat-status');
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
      if (!input.disabled) input.focus();
    },
  };
}
