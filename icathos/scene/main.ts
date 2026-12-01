// Icathos renderer entry: the one app page, the map with the Panels desk's HUD over it (app.ts). Imports nothing
// from the old office client (src/client): this is a new app.
import './styles.css';
import { mountApp } from './app.js';

const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

mountApp(app, { testHooks: true });
