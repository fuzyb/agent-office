// The panels' public entry for the renderer: the stylesheets plus the mount point.
// Node tests import the modules directly (they don't load CSS).
import './panels.css';
import './side.css';
// The Stage 4 screens the overlay opens (panels.ts imports their modules, not their styles, for the Node tests).
import './tray/tray.css';
import './ledger/ledger.css';
import './sites/sites.css';

export { mountPanels, type ApprovalsSource, type LedgerSource, type Panels, type PanelsOptions, type Screen, type SitesSource } from './panels.js';
// What a host needs to give the Stage 4 screens their sources: the tray's command channel and the Ledger's answer type.
export { approvalChannel } from './tray/client.js';
export type { LedgerState } from './ledger/view.js';
