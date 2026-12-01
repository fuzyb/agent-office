// The panels' public entry for the renderer: the stylesheet plus the mount point.
// Node tests import the modules directly (they don't load CSS).
import './panels.css';

export { mountPanels, type Panels, type PanelsOptions } from './panels.js';
