// Icathos renderer entry: the one app page, the map with the Panels desk's HUD over it (app.ts). Imports nothing
// from the old office client (src/client): this is a new app.
import './styles.css';
import { mountApp, type AppHandle } from './app.js';

declare global {
  interface Window {
    /** Test hook: the mounted page, and a way to mount it again after `current.dispose()` (teardown tests). */
    __icathosApp?: { readonly current: AppHandle; mount(): AppHandle };
  }
}

const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

let current = mountApp(app, { testHooks: true });
window.__icathosApp = {
  get current() {
    return current;
  },
  mount() {
    current = mountApp(app, { testHooks: true });
    return current;
  },
};
