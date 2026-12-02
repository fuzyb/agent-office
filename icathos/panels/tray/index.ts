// The Approvals tray's public entry: the stylesheet plus the mount point. Node tests import the
// modules directly (they don't load CSS).
import './tray.css';

export { mountTray, type RecordEntry, type SyncStatus, type Tray, type TrayOptions } from './tray.js';
export { approvalChannel, readApprovalAnswer, sendApproval, type ApprovalChannel, type ApprovalOutcome, type FetchLike } from './client.js';
export { trayView, type TrayView } from './view.js';
