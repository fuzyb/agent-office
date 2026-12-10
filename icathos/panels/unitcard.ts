// The unit card: the selected unit's state, task, progress, last message and usage, plus Talk,
// Assign, Pause and Send home. Built once and updated in place, so focus survives data changes.
//
// Buttons (Stage 2). A command known to be unavailable is disabled (it can't be clicked or focused),
// with its reason shown as text under the buttons:
// - Talk aims the chat bar at this unit (sending is the chat bar's `worker.talk`).
// - Assign is disabled: the office has no assign command yet (the Task board can't move cards either).
// - Pause and Resume send the v1 `worker.pause` / `worker.resume` through `control` (in a browser,
//   the office's command route; Sky's decision B, fuzyb/ai-operations-hq#26 7331868919; the office's
//   pause is fuzyb/agent-office#47). Pause holds new turns and never interrupts one; Resume lifts the
//   hold and sends nothing. The office's answer, done or refused, is said in the status line. Without
//   a control channel (inside the desktop shell, or with no office) both are disabled with the reason.
//   The office's answer never draws a state: "Paused" (the pill, the look and its note) comes only from
//   the feed reporting the worker `paused` (stage.ts), so the status line says "Pause accepted", not
//   "Paused".
// - Send home sends `worker.send-home` after a second, confirming press; disabled without a
//   command channel (with `commandUnavailable` as the reason when the host gives one: the labelled fixture).
//   Every result, including a refusal, is said in the card's status line. The confirm says the worktree and
//   branch are kept (D4, terminals and hiring PR-E), and that its turn stops when the unit is mid-turn.
// - Open terminal (terminals and hiring PR-F) opens the Terminal view on this unit through `onTerminal`. It is off,
//   with its reason, for a non-owner, outside the desktop app, with no office, and with the labelled fixture
//   (`setTerminal`, from panels.ts). The office checks all of that again when the view opens its stream.
// Usage is labelled as the provider's, shared by all its workers (feed-labels.ts).
import type { Command, CommandResult } from '../api/protocol.js';
import { h, isUnavailable, markUnavailable, setAttrs, setText, uid } from './dom.js';
import { LAST_MESSAGE_AGE } from './feed-labels.js';
import { createMediaStrip } from './media.js';
import type { MediaItemView } from './media-view.js';
import type { UnitView } from './side-view.js';
import { PAUSE_UNAVAILABLE } from './stage.js';
import type { ControlChannel, ControlCommand, ControlOutcome } from './talk-client.js';

export const ASSIGN_UNAVAILABLE = "Assign isn't available yet: the office has no assign command.";
export const NO_CHANNEL = 'Not connected to a backend yet, so commands cannot be sent.';
/** Send home from Icathos keeps the worktree and branch (D4): nothing is deleted. */
export const HOME_KEEPS = 'Its worktree and branch are kept: nothing is deleted.';
export const TURN_STOPS = "It's mid-turn, so its turn stops.";

/** The Send home confirm: what happens, said before the second press. */
export function sendHomeConfirmText(name: string, midTurn: boolean): string {
  return `Press Confirm to send ${name} home. ${HOME_KEEPS}${midTurn ? ` ${TURN_STOPS}` : ''}`;
}

export interface UnitCardOptions {
  /** Sends a command; absent when there is no command channel (the buttons then say so). */
  onCommand?: (c: Command) => Promise<CommandResult>;
  /** Talk: aim the chat bar at this unit and focus it. */
  onTalk(id: string): void;
  /** Open the media viewer on one of this unit's files. */
  onMedia(items: MediaItemView[], index: number, opener: HTMLElement): void;
  /** Where Pause and Resume go, or why they can't; absent: they wait for the office (PAUSE_UNAVAILABLE). */
  control?: ControlChannel;
  /** Why Send home is off when there is no `onCommand` (default: NO_CHANNEL). */
  commandUnavailable?: string;
  /** Open terminal: open the Terminal view on this unit. Absent: the button is off (see `setTerminal`). */
  onTerminal?(unit: { id: string; name: string }): void;
}

export interface UnitCard {
  el: HTMLElement;
  /** `media`: the unit's screenshots and recordings, or `null` when they aren't in the feed. */
  update(u: UnitView | null, media?: MediaItemView[] | null): void;
  /** Why Open terminal is off right now, or null when it opens the view (panels.ts keeps it current). */
  setTerminal(reason: string | null): void;
  /** Open terminal (focus goes back to it when the Terminal view closes). */
  readonly terminalButton: HTMLButtonElement;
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

/**
 * Plain words for the office's answer to Pause or Resume. A refusal is always shown, in its own words.
 * An accepted one is said as accepted, never as a state: the card shows "Paused" only when the feed does.
 */
export function controlText(type: ControlCommand['type'], name: string, out: ControlOutcome): string {
  if (out.kind === 'error') return `${type === 'worker.pause' ? 'Not paused' : 'Not resumed'}: ${out.message}`;
  return type === 'worker.pause'
    ? `Pause accepted for ${name}: it takes no new turn until you resume it. A turn already running isn't interrupted.`
    : `Resume accepted for ${name}. Nothing is sent; it takes its next turn when someone talks to it.`;
}

export function createUnitCard(opts: UnitCardOptions): UnitCard {
  const avatar = h('div', { class: 'icp-avatar', 'aria-hidden': 'true' });
  const name = h('div', { class: 'icp-unit-name' });
  const subtitle = h('div', { class: 'icp-sub' });
  const pill = h('span', { class: 'icp-pill' });
  const blocker = h('div', { class: 'icp-blocker', hidden: true });
  // A paused unit's note (from the feed only): what Paused means for it.
  const stateNote = h('div', { class: 'icp-state-note', hidden: true });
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
  const notes = { assign: h('span', { class: 'icp-why-item', id: uid('icp-assign-why') }), pause: h('span', { class: 'icp-why-item', id: uid('icp-pause-why') }), home: h('span', { class: 'icp-why-item', id: uid('icp-home-why') }), terminal: h('span', { class: 'icp-why-item', id: uid('icp-terminal-why') }) };

  const talk = h('button', { type: 'button', class: 'icp-btn icp-btn-primary', 'data-action': 'talk' }, 'Talk');
  const assign = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'assign' }, 'Assign');
  const pause = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'pause' }, 'Pause');
  const resume = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'resume' }, 'Resume');
  const home = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'home' }, 'Send home');
  const terminal = h('button', { type: 'button', class: 'icp-btn', 'data-action': 'terminal', 'aria-haspopup': 'dialog' }, 'Open terminal');
  let terminalWhy: string | null = opts.onTerminal ? null : NO_CHANNEL;
  markUnavailable(terminal, terminalWhy, notes.terminal);
  markUnavailable(assign, ASSIGN_UNAVAILABLE, notes.assign);
  const control = opts.control;
  const controlWhy = !control ? PAUSE_UNAVAILABLE : 'unavailable' in control ? control.unavailable : null;
  markUnavailable(pause, controlWhy, notes.pause);
  // Pause and Resume share one reason, shown once under the buttons.
  markUnavailable(resume, controlWhy, notes.pause);
  markUnavailable(home, opts.onCommand ? null : (opts.commandUnavailable ?? NO_CHANNEL), notes.home);

  const body = h(
    'div',
    { class: 'icp-unit-body' },
    h('div', { class: 'icp-unit-head' }, avatar, h('div', { class: 'icp-unit-id' }, name, subtitle), pill),
    stateNote,
    blocker,
    h('div', { class: 'icp-label' }, 'CURRENT TASK'),
    taskTitle,
    h('div', { class: 'icp-row icp-row-sub' }, stepsText, pctText),
    bar,
    last,
    usageLabel,
    usage,
    media.el,
    h('div', { class: 'icp-actions' }, talk, assign, pause, resume, home, terminal),
    h('div', { class: 'icp-why' }, notes.assign, notes.pause, notes.home, notes.terminal),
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

  // Pause and Resume: one at a time; the status line says what's happening, then the office's answer.
  let controlling = false;
  async function sendControl(type: ControlCommand['type'], btn: HTMLButtonElement): Promise<void> {
    if (isUnavailable(btn) || !current || controlling || !control || !('send' in control)) return;
    const target = current;
    controlling = true;
    setAttrs(btn, { 'aria-busy': 'true' });
    setText(status, `${type === 'worker.pause' ? 'Pausing' : 'Resuming'} ${target.name}…`);
    try {
      setText(status, controlText(type, target.name, await control.send({ type, workerId: target.id })));
    } finally {
      controlling = false;
      setAttrs(btn, { 'aria-busy': null });
    }
  }
  terminal.addEventListener('click', () => {
    if (isUnavailable(terminal) || !current || !opts.onTerminal) return;
    opts.onTerminal({ id: current.id, name: current.name });
  });
  pause.addEventListener('click', () => void sendControl('worker.pause', pause));
  resume.addEventListener('click', () => void sendControl('worker.resume', resume));
  home.addEventListener('click', async () => {
    if (isUnavailable(home) || !current || pending || !opts.onCommand) return;
    if (!confirming) {
      confirming = true;
      setText(home, 'Confirm');
      home.classList.add('icp-btn-warn');
      setAttrs(home, { 'aria-label': `Confirm: send ${current.name} home` });
      setText(status, sendHomeConfirmText(current.name, current.state === 'working' || current.state === 'needs-you'));
      return;
    }
    const target = current;
    const cmd: Command = { type: 'worker.send-home', workerId: target.id };
    pending = true;
    setAttrs(home, { 'aria-busy': 'true' });
    try {
      const r = await opts.onCommand(cmd);
      setText(status, r.ok ? `${resultText(cmd, target.name, r)} ${HOME_KEEPS}` : resultText(cmd, target.name, r));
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
    terminalButton: terminal,
    setTerminal(reason) {
      const why = reason ?? (opts.onTerminal ? null : NO_CHANNEL);
      if (why === terminalWhy) return;
      terminalWhy = why;
      markUnavailable(terminal, why, notes.terminal);
      if (!why && current) setAttrs(terminal, { 'aria-label': `Open ${current.name}'s terminal` });
    },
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
      stateNote.hidden = !u.stateNote;
      setText(stateNote, u.stateNote ?? '');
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
      if (!isUnavailable(pause)) setAttrs(pause, { 'aria-label': `Pause ${u.name}` });
      if (!isUnavailable(resume)) setAttrs(resume, { 'aria-label': `Resume ${u.name}` });
      if (!isUnavailable(terminal)) setAttrs(terminal, { 'aria-label': `Open ${u.name}'s terminal` });
      if (!isUnavailable(home)) setAttrs(home, { 'aria-label': confirming ? `Confirm: send ${u.name} home` : `Send ${u.name} home` });
    },
  };
}
