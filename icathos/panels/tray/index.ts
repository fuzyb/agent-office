// The Approvals tray's public entry: the stylesheet plus the mount point. Node tests import the
// modules directly (they don't load CSS).
import './tray.css';

export { mountTray, type Tray, type TrayInput, type TrayOptions } from './tray.js';
export type { ApprovalCard } from './cards.js';
