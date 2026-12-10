// The Terminal view (terminals and hiring PR-F; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197), opened over the
// map from the unit card's Open terminal (panels.ts). It shows one worker's screen and lets the owner type into it:
//   - a header: the worker's name, its status pill, a Paused note, Stop turn and a top-right ✕;
//   - the cell grid (grid.ts), drawn from the office's frames with textContent only (design §4.5);
//   - a "typing goes to <name>" focus ring: keys go to the worker only while the grid has focus.
// The stream and the typing are stream.ts; the key and paste encoding is keys.ts. Live only (§3.4): without a channel
// (the labelled fixture, a preview) nothing is opened or sent. Viewport only, no scrollback (D6).
//
// Typing is off, with why, when the stream has ended, before the first `state`, while the worker isn't running, and
// while it is paused and neither mid-turn nor waiting on the owner (D5: an Enter there would start the very turn
// Pause holds). The office checks all of that again on every POST. Stop turn types Escape to an agent and Ctrl-C to a
// shell (D2) through the same input path.
//
// It is a modal: ✕ closes it, and so does Escape anywhere but the grid. In the grid, while typing is on, plain Escape is
// the terminal's (it is how an agent's turn is stopped), so Shift+Escape closes from there; while typing is off (the
// stream ended, before the screen, a paused idle agent, a worker not running) plain Escape closes as everywhere else.
// The focus ring says which. Closing puts focus straight back on Open terminal (panels.ts) and aborts the stream.
import type { TerminalClosed, TerminalState } from '../../api/terminal.js';
import { h, setAttrs, setText, uid } from '../dom.js';
import type { HiringRead } from '../worker-client.js';
import { NOT_OWNER_HIRING } from '../worker-client.js';
import { createGrid } from './grid.js';
import { encodeKey, encodePaste, stopKey } from './keys.js';
import { createTerminalInput, openTerminalStream, type InputFetch, type StreamEnd, type StreamFetch, type TerminalInput, type TerminalStream } from './stream.js';

// ── What the unit card's Open terminal says ─────────────────────────────────────────────────────────────────────

export const TERMINAL_NO_SOURCE = "Open terminal isn't available here: this page has no terminal source. It works in the Icathos desktop app.";
export const TERMINAL_DESKTOP_ONLY = "Terminals open only in the Icathos desktop app on the office's own machine, not in a browser.";
export const TERMINAL_NOT_OWNER = 'Only the owner can open a terminal from Icathos.';
export const TERMINAL_NO_OFFICE = 'Not connected to an office, so there is no terminal to open.';
export const TERMINAL_CHECKING = "Checking that you're the office's owner…";

/** Whether this page is the desktop app's (the shell serves it from icathos://app). The office decides anyway. */
export function inDesktopApp(loc: { protocol: string } | undefined = (globalThis as { location?: { protocol: string } }).location): boolean {
  return loc?.protocol === 'icathos:';
}

/**
 * Why Open terminal is off for the live feed, or null. The owner check is the office's hiring read (owner only,
 * fuzyb/agent-office#114): a 403 there means this account isn't the owner. Only a hint: the stream is gated again.
 */
export function terminalReason(desktop: boolean, owner: HiringRead): string | null {
  if (!desktop) return TERMINAL_DESKTOP_ONLY;
  if (owner.kind === 'waiting') return TERMINAL_CHECKING;
  if (owner.kind === 'unavailable') return owner.reason === NOT_OWNER_HIRING ? TERMINAL_NOT_OWNER : TERMINAL_NO_OFFICE;
  return null;
}

// ── What the view says ──────────────────────────────────────────────────────────────────────────────────────────

const STATUS: Record<TerminalState['status'], string> = {
  starting: 'Starting', idle: 'Idle', working: 'Working', needs_input: 'Needs you', done: 'Done', exited: 'Exited', offline: 'Offline',
};
export const statusLabel = (s: TerminalState['status']): string => STATUS[s];

/** Why the stream stopped, in words, for each of the office's `closed` codes. */
export function closedText(code: TerminalClosed['code'], name: string): string {
  switch (code) {
    case 'gone': return `${name} left the office, so its terminal closed.`;
    case 'not-owner': return 'Only the office\'s owner can watch a terminal, so this one closed.';
    case 'desktop-only': return "Terminals stay open only in the Icathos desktop app on the office's own machine, so this one closed.";
    case 'expired': return "The terminal's time ran out and reconnecting didn't work. Close it and open it again.";
    case 'replaced': return `${name}'s terminal was opened again elsewhere, so this view closed.`;
    case 'offline': return `${name} isn't running, so there is no screen to show.`;
  }
}

export function endText(end: StreamEnd, name: string): string {
  if (end.kind === 'closed') return closedText(end.code, name);
  if (end.kind === 'refused') return `Not opened: ${end.message}`;
  return end.message;
}

export const PAUSED_IDLE = (name: string) => `${name} is paused and not mid-turn, so typing is off: an Enter would start the turn Pause holds. Resume it from its card first.`;
export const PAUSED_TYPING = (name: string) => `${name} is paused: it takes no new turn. It is mid-turn or waiting on you, so you can still type.`;
export const WAITING_SCREEN = 'Waiting for the screen…';
export const RECONNECTING = "Reconnecting: the terminal's time ran out, so it is opened again…";

/** Why typing is off right now, or null (D5 and the rest; the office checks the same on every POST). */
export function typingBlock(state: TerminalState | null, ended: string | null): string | null {
  if (ended) return ended;
  if (!state) return WAITING_SCREEN;
  if (state.status === 'offline' || state.status === 'exited') return `${state.name} isn't running, so typing is off.`;
  if (state.paused && state.status !== 'working' && state.status !== 'needs_input') return PAUSED_IDLE(state.name);
  return null;
}

/** The focus ring's label: where typing goes, or that it is off (the reason is said in the note under the screen). */
export const ringText = (name: string, focused: boolean, off = false): string =>
  off ? `Typing to ${name} is off · Esc or ✕ closes` : focused ? `Typing goes to ${name} · Esc goes to it too · Shift+Esc or ✕ closes` : `Click the screen to type to ${name}`;

// ── The view ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the view's stream and typing go: the office's two terminal routes (in the desktop app, through its shell). */
export interface TerminalChannel {
  stream: StreamFetch;
  input: InputFetch;
}

type AnyFetch = (url: string, init: never) => Promise<unknown>;
/** The channel for this page's fetch. Given only with the live feed (panels.ts, the fuzyb/agent-office#93 rule). */
export function terminalChannel(f: AnyFetch): TerminalChannel {
  return { stream: f as unknown as StreamFetch, input: f as unknown as InputFetch };
}

export interface TerminalPanelOptions {
  /** ✕, the backdrop and Escape (panels.ts): close the view. */
  onClose(): void;
  /** Without one (the labelled fixture, a preview), nothing is opened or sent. */
  channel?: TerminalChannel;
  /** The clock, for the stream's reconnect guard. */
  now?: () => number;
}

export interface TerminalPanel {
  readonly root: HTMLElement;
  /** Open one worker's terminal (closing any other first). */
  open(worker: { id: string; name: string }): void;
  /** Stop: abort the stream and any typing, and empty the grid. */
  stop(): void;
  /** Focus the grid, so typing goes to the worker. */
  focus(): void;
  readonly workerId: string | null;
  destroy(): void;
}

export const NO_TERMINAL_CHANNEL = 'This is the labelled fixture: nothing is sent.';

export function mountTerminal(host: HTMLElement, opts: TerminalPanelOptions): TerminalPanel {
  const titleId = uid('icx-title');
  const close = h('button', { type: 'button', class: 'icx-close', 'data-action': 'close', 'aria-label': 'Close', title: 'Close' }, '✕');
  close.addEventListener('click', () => opts.onClose());
  const title = h('h2', { class: 'icx-title', id: titleId });
  const pill = h('span', { class: 'icx-pill', 'data-role': 'status' });
  const paused = h('p', { class: 'icx-hold', 'data-role': 'hold', hidden: true });
  const stopBtn = h('button', { type: 'button', class: 'icx-btn icx-stop', 'data-action': 'stop' }, 'Stop turn');
  const ring = h('div', { class: 'icx-ring', 'data-role': 'ring' });
  const grid = createGrid();
  const term = h('div', { class: 'icx-term', tabindex: '0', role: 'application', 'aria-roledescription': 'terminal' }, grid.el);
  const frame = h('div', { class: 'icx-frame' }, ring, term);
  const status = h('p', { class: 'icx-status', role: 'status', 'aria-live': 'polite', 'data-role': 'note' });
  const box = h(
    'div',
    { class: 'icx-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    close,
    h('div', { class: 'icx-head' }, title, pill, stopBtn),
    paused,
    frame,
    status,
    h('p', { class: 'icx-foot' }, 'The screen as the office draws it (no scrollback). Every key goes to the office, which checks it is you, from the desktop app.'),
  );
  const root = h('section', { class: 'icx-terminal', 'aria-label': 'Terminal', 'data-icathos-terminal': '' }, box);
  host.append(root);
  root.addEventListener('click', (e) => e.target === root && opts.onClose());

  let worker: { id: string; name: string } | null = null;
  let state: TerminalState | null = null;
  let ended: string | null = null;
  let stream: TerminalStream | null = null;
  let input: TerminalInput | null = null;
  let focused = false;
  let reconnecting = false;

  const name = () => state?.name ?? worker?.name ?? '';
  const say = (text: string) => setText(status, text);

  function render(): void {
    const n = name();
    setText(title, n);
    setText(pill, ended ? 'Closed' : state ? statusLabel(state.status) : 'Connecting');
    setAttrs(root, { 'data-status': state?.status ?? null, 'data-ended': ended ? '' : null, 'data-focused': focused ? '' : null });
    paused.hidden = !state?.paused;
    setText(paused, state?.paused ? (typingBlock(state, null) ? PAUSED_IDLE(n) : PAUSED_TYPING(n)) : '');
    const block = typingBlock(state, ended);
    stopBtn.disabled = block !== null;
    setAttrs(stopBtn, { title: block, 'aria-label': state ? `Stop ${n}'s turn: types ${state.kind === 'shell' ? 'Ctrl-C' : 'Esc'}` : 'Stop turn' });
    setText(ring, ringText(n, focused, block !== null));
    setAttrs(term, { 'aria-label': `${n}'s terminal`, 'aria-disabled': block ? 'true' : null });
    fit();
  }

  /** Scale the worker's own cols×rows into the frame (no resize is ever sent). */
  function fit(): void {
    const size = grid.size;
    if (!size) return;
    const w = term.clientWidth - 16;
    const hgt = term.clientHeight - 16;
    if (w <= 0 || hgt <= 0) return;
    const px = Math.max(6, Math.min(15, w / (size.cols * 0.61), hgt / (size.rows * 1.2)));
    grid.el.style.setProperty('--icx-font', `${px.toFixed(2)}px`);
  }
  const onResize = () => fit();
  globalThis.addEventListener?.('resize', onResize);

  function stop(): void {
    stream?.close();
    input?.close();
    stream = null;
    input = null;
    worker = null;
    state = null;
    ended = null;
    reconnecting = false;
    grid.clear();
  }

  /** The keys and paste checks shared by every way of typing. */
  function blocked(): boolean {
    const block = typingBlock(state, ended);
    if (block) say(block);
    return block !== null || !input;
  }

  term.addEventListener('focus', () => {
    focused = true;
    render();
  });
  term.addEventListener('blur', () => {
    focused = false;
    render();
  });
  term.addEventListener('keydown', (e) => {
    // Ctrl+C with text selected in the screen copies it (the page's copy), rather than typing Ctrl-C.
    if (e.key.toLowerCase() === 'c' && e.ctrlKey && !e.altKey && !e.shiftKey) {
      const sel = globalThis.getSelection?.();
      if (sel && !sel.isCollapsed && term.contains(sel.anchorNode)) return;
    }
    const data = encodeKey(e, { applicationCursor: state?.modes.applicationCursor ?? false });
    if (data === null) return; // the page's: Shift+Escape closes the view (panels.ts), copy, zoom, devtools…
    // With typing off there is nothing for Escape to stop: it is the modal's again, and panels.ts closes the view.
    if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && typingBlock(state, ended) !== null) return;
    e.preventDefault();
    e.stopPropagation();
    if (blocked()) return;
    input!.type(data);
  });
  term.addEventListener('paste', (e) => {
    e.preventDefault();
    if (blocked()) return;
    const out = encodePaste(e.clipboardData?.getData('text/plain') ?? '', { bracketedPaste: state?.modes.bracketedPaste ?? false }, worker?.id);
    if (!out) return;
    if ('refused' in out) say(out.refused);
    else input!.paste(out.data);
  });
  stopBtn.addEventListener('click', () => {
    if (blocked() || !state) return;
    if (input!.type(stopKey(state.kind))) {
      input!.flush();
      say(`Stop turn: ${state.kind === 'shell' ? 'Ctrl-C' : 'Esc'} typed to ${state.name}.`);
    }
    term.focus();
  });

  return {
    root,
    open(w) {
      stop();
      worker = { id: w.id, name: w.name };
      ended = null;
      say('');
      render();
      const ch = opts.channel;
      if (!ch) {
        ended = NO_TERMINAL_CHANNEL;
        say(NO_TERMINAL_CHANNEL);
        render();
        return;
      }
      const me = worker;
      input = createTerminalInput({ workerId: w.id, fetch: ch.input, onProblem: (m) => worker === me && say(m) });
      stream = openTerminalStream({
        workerId: w.id,
        fetch: ch.stream,
        now: opts.now,
        onEvent(e) {
          if (worker !== me) return;
          if (reconnecting) {
            reconnecting = false;
            say('');
          }
          if (e.type === 'frame') {
            const before = grid.size;
            grid.apply(e.frame);
            if (before?.cols !== grid.size?.cols || before?.rows !== grid.size?.rows) fit();
          } else if (e.type === 'state') {
            state = e.state;
            render();
          }
        },
        onReconnect() {
          if (worker !== me) return;
          reconnecting = true;
          say(RECONNECTING);
        },
        onEnd(end) {
          if (worker !== me) return;
          ended = endText(end, name());
          input?.close();
          say(ended);
          render();
        },
      });
    },
    stop,
    focus() {
      term.focus();
    },
    get workerId() {
      return worker?.id ?? null;
    },
    destroy() {
      stop();
      globalThis.removeEventListener?.('resize', onResize);
      root.remove();
    },
  };
}

/** Why the unit card's Open terminal is off (null: it opens the view). Only a live source can open one (§3.4). */
export function terminalButtonReason(source: { live?: boolean; reason(): string | null } | undefined): string | null {
  if (!source) return TERMINAL_NO_SOURCE;
  if (source.live !== true) return NO_TERMINAL_CHANNEL;
  return source.reason();
}
