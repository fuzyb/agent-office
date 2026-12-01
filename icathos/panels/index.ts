// The panels' public entry for the renderer: the stylesheets plus the mount point.
// Node tests import the modules directly (they don't load CSS).
import './panels.css';
import './side.css';

export { mountPanels, type Panels, type PanelsOptions } from './panels.js';
