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
