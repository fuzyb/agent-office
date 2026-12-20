// Keeping the office running in the background when Icathos' window closes. No Electron or renderer access:
// main.ts wires these decisions to the window, the tray and the launcher's lifecycle line.
//
// The office (the backend) is the shell's own child, and on Windows every worker's terminal runs inside it.
// When closing the window quit the app, it also stopped the office, and with it the Chief and every worker,
// until Icathos was opened again. Now closing the window leaves the app running behind its tray icon, and
// only an explicit quit (the tray's Quit, or the launcher's quit-for-update line) stops the office.
import path from 'node:path';

/** What the shell knows when its last window closes. */
export interface AllWindowsClosed {
  /** An explicit quit is under way (the tray's Quit, the launcher's quit-for-update, losing the instance lock). */
  quitting: boolean;
  /** The office is this shell's own child and is still running, so quitting would stop it and its workers. */
  keepsOffice: boolean;
  /** The tray icon is up, so there is a way back to the window and a way to quit. */
  trayShown: boolean;
}

/**
 * What to do when the last window closes: stay running only to keep this shell's own office alive, and only
 * with a tray icon to reopen or quit from. Without an office of its own (attached to one that runs elsewhere,
 * or none) or without a tray, closing the window quits, as it always did.
 */
export function whenAllWindowsClosed(s: AllWindowsClosed): 'quit' | 'stay' {
  return !s.quitting && s.keepsOffice && s.trayShown ? 'stay' : 'quit';
}

/** The tray icon: the office's own Icathos icon, from the release's built client assets. */
export function trayIconFile(appRoot: string, platform: NodeJS.Platform = process.platform): string {
  const dir = path.join(appRoot, '..', 'dist', 'public', 'assets', 'icathos-v1');
  return path.join(dir, platform === 'win32' ? 'favicon.ico' : 'icathos-32.png');
}

export const TRAY_TOOLTIP = 'Icathos: the office keeps running';
export const TRAY_OPEN_LABEL = 'Open Icathos';
export const TRAY_QUIT_LABEL = 'Quit Icathos (stops the office and its workers)';

/** Said once per run, the first time the window closes while the office keeps going. */
export const BACKGROUND_NOTICE = {
  title: 'Icathos is still running',
  text: 'The office and its workers keep working. Open Icathos again from its tray icon, or quit there to stop them.',
} as const;

/** Whether to show BACKGROUND_NOTICE now: once per run. */
export function createBackgroundNotice(): () => boolean {
  let shown = false;
  return () => {
    if (shown) return false;
    shown = true;
    return true;
  };
}

// ---- When the office stops by itself ----------------------------------------------------------------------
// With the window usually closed, an office that crashes would end everything silently: the app quit, the tray
// went, and every worker stayed stopped until Icathos was opened again. Now the app starts a crashed office again
// (a few times, not forever), and when it stops for good, or never starts, it says so in a window.

/** At most this many restarts in RESTART_WINDOW_MS; one more stop in that time and the app stops trying. */
export const RESTART_LIMIT = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;
/** How long to wait before starting it again, so the old office's port is free. */
export const RESTART_DELAY_MS = 3_000;

/** What the shell knows when its office process ends (or fails to start). */
export interface OfficeStopped {
  /** An explicit quit is under way: the shell stopped the office itself. */
  quitting: boolean;
  /** Its exit code: 0 when it closed itself on purpose; null when a signal ended it or it never started. */
  code: number | null;
  /** Whether the process started at all (Node said `spawn`): a missing or refused program never does. */
  started: boolean;
}

/** Why the office is down for good: it never started, it closed itself, or it kept crashing. */
export type StopReason = 'never-started' | 'closed' | 'kept-stopping';

export type OfficeStopAction =
  | { action: 'none' }
  | { action: 'restart'; attempt: number }
  | { action: 'report'; reason: StopReason };

/**
 * Decides what to do each time the office stops. Pure apart from the restart times it keeps: an explicit quit
 * does nothing; an office that never started, or closed itself (exit 0), is reported, since starting it again
 * wouldn't help or would undo a deliberate stop; a crash starts it again, up to RESTART_LIMIT times in
 * RESTART_WINDOW_MS, then is reported.
 */
export function createOfficeWatch(limit = RESTART_LIMIT, windowMs = RESTART_WINDOW_MS): (s: OfficeStopped, now: number) => OfficeStopAction {
  let restarts: number[] = [];
  return (s, now) => {
    if (s.quitting) return { action: 'none' };
    if (!s.started) return { action: 'report', reason: 'never-started' };
    if (s.code === 0) return { action: 'report', reason: 'closed' };
    restarts = restarts.filter((t) => now - t < windowMs);
    if (restarts.length >= limit) return { action: 'report', reason: 'kept-stopping' };
    restarts.push(now);
    return { action: 'restart', attempt: restarts.length };
  };
}

/** The notice while the app starts a crashed office again. */
export function restartNotice(attempt: number, limit = RESTART_LIMIT): { title: string; text: string } {
  return {
    title: 'The office stopped unexpectedly',
    text: `Icathos is starting it again (try ${attempt} of ${limit}). Its workers come back with it; a turn that was under way was cut off.`,
  };
}

/** What the window says when the office is down for good. Closing that window then quits Icathos. */
export function officeDownText(reason: StopReason, limit = RESTART_LIMIT, windowMs = RESTART_WINDOW_MS): string {
  const after = 'The office and its workers are stopped. Close this window to quit, then open Icathos again to start them. The office log is office.log in the Icathos logs folder.';
  if (reason === 'never-started') return `The office couldn't start. ${after}`;
  if (reason === 'closed') return `The office closed. ${after}`;
  return `The office stopped ${limit + 1} times in ${Math.round(windowMs / 60_000)} minutes, so Icathos stopped starting it again. ${after}`;
}

/** The fixed line the office log gets for each of these (never anything from the office itself). */
export function officeLogLine(next: Exclude<OfficeStopAction, { action: 'none' }>, code: number | null): string {
  return next.action === 'restart'
    ? `[icathos] the office stopped (exit ${code}); starting it again (try ${next.attempt})`
    : `[icathos] the office is down (${next.reason}, exit ${code}); not starting it again`;
}
