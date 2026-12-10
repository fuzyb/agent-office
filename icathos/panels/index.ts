// The panels' public entry for the renderer: the stylesheets plus the mount point.
// Node tests import the modules directly (they don't load CSS).
import './panels.css';
import './side.css';
// The Stage 4 screens the overlay opens (panels.ts imports their modules, not their styles, for the Node tests).
import './tray/tray.css';
import './ledger/ledger.css';
import './sites/sites.css';
import './hiring/hiring.css';
import './terminal/terminal.css';

export { mountPanels, type ApprovalsSource, type HiringSource, type LedgerSource, type Panels, type PanelsOptions, type Screen, type SitesSource, type TerminalSource } from './panels.js';
// Hiring and Send home (terminals and hiring PR-E): the live feed's hiring read and the unit card's command channel.
export { commandChannel, HIRING_WAITING, readHiring, type HiringRead } from './worker-client.js';
export { HIRE_FIXTURE } from './hiring/view.js';
// The Terminal view (terminals and hiring PR-F): what a host needs to say whether Open terminal may open it.
export { inDesktopApp, terminalReason } from './terminal/terminal.js';
// What a host needs to give the Stage 4 screens their sources: the tray's command channel and the Ledger's answer type.
export { approvalChannel } from './tray/client.js';
export type { LedgerState } from './ledger/view.js';
