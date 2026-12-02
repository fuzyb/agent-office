// Icathos renderer entry: the one app page, the map with the Panels desk's HUD over it (app.ts). Imports nothing
// from the old office client (src/client): this is a new app.
//
// The feed: live from the office's read-only observer when an office is reachable and signed in at this origin
// (the Electron shell and the dev/preview proxy serve /api/observer here), else the fixture, labelled as sample
// data. `?feed=fixture` or `?feed=live` decides it outright (feed/choose.ts).
import './styles.css';
import { mountApp, type AppHandle } from './app.js';
import { shellAppReady, watchAppReady } from './app-ready.js';
import { chooseFeed, probeOffice, type FeedChoice } from './feed/choose.js';
import { createLiveFeedSource } from './feed/live.js';
import { createFeedSource } from './feed/source.js';

declare global {
  interface Window {
    /** Test hook: the mounted page, and a way to mount it again after `current.dispose()` (teardown tests). */
    __icathosApp?: { readonly current: AppHandle; readonly feed: FeedChoice; mount(): AppHandle };
  }
}

const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

const feed = await chooseFeed(location.search, probeOffice);
app.dataset.feed = feed.mode;
if (feed.mode === 'fixture' && feed.reason) app.dataset.feedReason = feed.reason;
const createFeed = () => (feed.mode === 'live' ? createLiveFeedSource() : createFeedSource());

let current = mountApp(app, { testHooks: true, createFeed });
// app.ready (app-ready.ts): inside the desktop shell, once the office's first live snapshot is on screen, tell the
// shell, which writes the launcher's ICATHOS_APP_READY line. Once per page; a browser has no such door.
const appReady = shellAppReady(window);
if (appReady) watchAppReady(current.scene.feed, appReady);
window.__icathosApp = {
  get current() {
    return current;
  },
  feed,
  mount() {
    current = mountApp(app, { testHooks: true, createFeed });
    return current;
  },
};
