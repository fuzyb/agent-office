// The unit card: the selected unit's state, task, progress, last message and usage, plus Talk,
// Assign, Pause and Send home. Built once and updated in place, so focus survives data changes.
//
// Buttons (Stage 2). A command known to be unavailable is disabled (it can't be clicked or focused),
// with its reason shown as text under the buttons:
// - Talk aims the chat bar at this unit (sending is the chat bar's `worker.talk`).
// - Assign is disabled: the office has no assign command yet (the Task board can't move cards either).
// - Pause and Resume are disabled, with their reason, until the office's Pause lands (Backend's
//   Stage 3 work; Sky's decision B, fuzyb/ai-operations-hq#26 7331868919). No paused state is shown.
// - Send home sends `worker.send-home` after a second, confirming press; disabled without a
//   command channel. Every result, including a refusal, is said in the card's status line.
// Usage is labelled as the provider's, shared by all its workers (feed-labels.ts).
import type { Command, CommandResult } from '../api/protocol.js';
import { h, isUnavailable, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { LAST_MESSAGE_AGE } from './feed-labels.js';
import { createMediaStrip } from './media.js';
import type { MediaItemView } from './media-view.js';
import type { UnitView } from './side-view.js';
import { PAUSE_UNAVAILABLE } from './stage.js';

export const ASSIGN_UNAVAILABLE = "Assign isn't available yet: the office has no assign command.";
export const NO_CHANNEL = 'Not connected to a backend yet, so commands cannot be sent.';

export interface UnitCardOptions {
  /** Sends a command; absent when there is no command channel (the buttons then say so). */
  onCommand?: (c: Command) => Promise<CommandResult>;
  /** Talk: aim the chat bar at this unit and focus it. */
  onTalk(id: string): void;
  /** Open the media viewer on one of this unit's files. */
  onMedia(items: MediaItemView[], index: number, opener: HTMLElement): void;
}

export interface UnitCard {
  el: HTMLElement;
  /** `media`: the unit's screenshots and recordings, or `null` when they aren't in the feed. */
  update(u: UnitView | null, media?: MediaItemView[] | null): void;
}

/** Plain words for a command result. Refusals are always shown, never dropped. */
export function resultText(c: Command, name: string, r: CommandResult): string {
  if (r.ok) {
    if (c.type === 'worker.talk') return `Sent to ${name}. It answers when it next takes a turn.`;
    if (c.type === 'worker.send-home') return `${name} is going home.`;
    return 'Done.';
  }
  if (r.code === 'busy') return `${name} is mid-turn, so nothing was sent. Try again when it's free. (${r.message})`;
  return `Not sent: ${r.message}`;
}

export function createUnitCard(opts: UnitCardOptions): UnitCard {
  const avatar = h('div', { class: 'icp-avatar', 'aria-hidden': 'true' });
  const name = h('div', { class: 'icp-unit-name' });
  const subtitle = h('div', { class: 'icp-sub' });
  const pill = h('span', { class: 'icp-pill' });
  const blocker = h('div', { class: 'icp-blocker', hidden: true });
  const taskTitle = h('div', { class: 'icp-task' });
  const stepsText = h('span', {});
  const pctText = h('span', {});
  const fill = h('div', { class: 'icp-bar-fill' });
  const bar = h('div', { class: 'icp-bar icp-unit-bar', role: 'meter', 'aria-label': 'Task progress', 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  // The last message is shown as the worker's words, never as raw log output, and its age is unknown
  // because the feed has no timestamp on it yet.
  const lastText = h('p', { class: 'icp-last-text' });
  const last = h('div', { class: 'icp-last' }, h('div', { class: 'icp-label icp-last-label' }, `LAST MESSAGE · age ${LAST_MESSAGE_AGE}`), lastText);
  const usageLabel = h('div', { class: 'icp-label icp-usage-label' });
  const usage = h('div', { class: 'icp-unit-usage' });
  const media = createMediaStrip((items, i, opener) => opts.onMedia(items, i, opener));
  const status = h('div', { class: 'icp-cmd-status', role: 'status' });

  // Reasons for the disabled buttons, shown as visible text under them (a disabled button takes no focus).
  const notes = { assign: h('span', { class: 'icp-why-item', id: uid('icp-assign-why') }), pause: h('span', { class: 'icp-why-item', id: uid('icp-pause-why') }), home: h('span', { class: 'icp-why-item', id: uid('icp-home-why') }) };

  const talk = h('button', { type: 'button', class: 'icp-btn icp-btn-primary', 'data-action': 'talk' }, 'Talk');
  const assign = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'assign' }, 'Assign');
  const pause = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'pause' }, 'Pause');
  const resume = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'resume' }, 'Resume');
  const home = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'home' }, 'Send home');
  markUnavailable(assign, ASSIGN_UNAVAILABLE, notes.assign);
  markUnavailable(pause, PAUSE_UNAVAILABLE, notes.pause);
  // Pause and Resume share one reason, shown once under the buttons.
  markUnavailable(resume, PAUSE_UNAVAILABLE, notes.pause);
  markUnavailable(home, opts.onCommand ? null : NO_CHANNEL, notes.home);

  const body = h(
    'div',
    { class: 'icp-unit-body' },
    h('div', { class: 'icp-unit-head' }, avatar, h('div', { class: 'icp-unit-id' }, name, subtitle), pill),
    blocker,
    h('div', { class: 'icp-label' }, 'CURRENT TASK'),
    taskTitle,
    h('div', { class: 'icp-row icp-row-sub' }, stepsText, pctText),
    bar,
    last,
    usageLabel,
    usage,
    media.el,
    h('div', { class: 'icp-actions' }, talk, assign, pause, resume, home),
    h('div', { class: 'icp-why' }, notes.assign, notes.pause, notes.home),
    status,
  );
  const empty = h('p', { class: 'icp-empty' }, 'No unit selected. Click a unit on the map to see its card.');
  const el = h('aside', { class: 'icp-glass icp-unit icp-interactive', 'aria-label': 'Selected unit' }, empty, body);

  let current: UnitView | null = null;
  let confirming = false;
  let pending = false;

  function resetHome(): void {
    confirming = false;
    setText(home, 'Send home');
    home.classList.remove('icp-btn-warn');
    setAttrs(home, { 'aria-label': current ? `Send ${current.name} home` : null });
  }

  talk.addEventListener('click', () => {
    if (current) opts.onTalk(current.id);
  });
  home.addEventListener('click', async () => {
    if (isUnavailable(home) || !current || pending || !opts.onCommand) return;
    if (!confirming) {
      confirming = true;
      setText(home, 'Confirm');
      home.classList.add('icp-btn-warn');
      setAttrs(home, { 'aria-label': `Confirm: send ${current.name} home` });
      setText(status, `Press Confirm to send ${current.name} home.`);
      return;
    }
    const target = current;
    const cmd: Command = { type: 'worker.send-home', workerId: target.id };
    pending = true;
    setAttrs(home, { 'aria-busy': 'true' });
    try {
      setText(status, resultText(cmd, target.name, await opts.onCommand(cmd)));
    } catch (e) {
      setText(status, `Couldn't reach the backend: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      pending = false;
      setAttrs(home, { 'aria-busy': null });
      resetHome();
    }
  });

  return {
    el,
    update(u, m = null) {
      const changed = u?.id !== current?.id;
      media.update(u ? m : []);
      current = u;
      if (changed) {
        resetHome();
        setText(status, '');
      }
      empty.hidden = u !== null;
      body.hidden = u === null;
      if (!u) return;
      setAttrs(el, { 'data-state': u.state, 'data-provider': u.provider, 'data-worker': u.id });
      setText(name, u.name);
      setText(subtitle, u.subtitle);
      setText(pill, u.stateLabel);
      setAttrs(pill, { title: u.stateTitle });
      blocker.hidden = !u.blocker;
      setText(blocker, u.blocker ?? '');
      setText(taskTitle, u.task.title);
      taskTitle.classList.toggle('icp-faint', !u.task.linked);
      setText(stepsText, u.task.steps);
      setText(pctText, u.task.pct === null ? '' : `${u.task.pct}%`);
      if (changed) {
        // Another unit: jump to its progress. Only one unit's own progress animates.
        fill.style.transition = 'none';
        fill.style.width = `${u.task.pct ?? 0}%`;
        void fill.offsetWidth;
        fill.style.transition = '';
      } else {
        fill.style.width = `${u.task.pct ?? 0}%`;
      }
      setAttrs(bar, { 'aria-valuenow': u.task.pct, 'aria-valuetext': u.task.steps, 'data-status': u.task.pct === null ? 'unknown' : 'fresh' });
      setText(lastText, u.lastMessage ?? u.lastMessageNote);
      lastText.classList.toggle('icp-faint', !u.lastMessage);
      setText(usageLabel, u.usageLabel.toUpperCase());
      setText(usage, u.usage);
      setAttrs(talk, { 'aria-label': `Talk to ${u.name}` });
      if (!isUnavailable(home)) setAttrs(home, { 'aria-label': confirming ? `Confirm: send ${u.name} home` : `Send ${u.name} home` });
    },
  };
}
