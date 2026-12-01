// Icathos renderer entry (the map on its own). Imports nothing from the old office client (src/client): this is
// a new app. The overlay (the Panels desk's HUD) mounts above the scene in the same #app container; see mount.ts.
import './styles.css';
import { mountScene } from './mount.js';

const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

mountScene(app, { testHooks: true });
