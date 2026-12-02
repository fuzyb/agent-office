// The wiring between the map and the Panels desk's HUD on the one app page (app.ts mounts both; this connects
// them). It takes the panels' own interface by type only, so it runs in Node tests with the real feed and the real
// selection seam, and a stand-in for the panels.
//   - data: the panels read the same ClientStore as the map (feed/source.ts). Every change the store reports,
//     snapshots, events and sync status alike, goes to `panels.update(state, status)`, starting with the state
//     at mount. The panels never get a status the store didn't give.
//   - selection: a unit clicked on the map (or its label) fires `icathos:selection` (selection.ts), and that
//     event is what the panels' `select(id)` (the unit card) gets.
//   - time: the panels age readings by the feed's own clock, refreshed when it crosses a second.
//   - reduced motion: the panels follow the scene's setting.
//   - the track stream: the panels read the same Stage 3 stream the map draws (`scene.track`: the team channel,
//     the chat threads, stand-ups), through `panels.updateTrack(state, status)`, at mount and on every track event
//     or feed status change, with the feed's own status. No stream (a live office without one yet, or ?track=none):
//     the panels get null and say "not in the feed yet", as the map shows nothing of it either.
// It returns the disconnect: after it, nothing of the scene reaches those panels again.
import type { Panels } from '../panels/index.js';
import type { SceneHandle } from './mount.js';
import { SELECTION_EVENT, type SelectionDetail } from './selection.js';

/** What the wiring uses of the panels (their own interface, narrowed so a Node test can pass a stand-in). */
export type PanelsSeam = Pick<Panels, 'update' | 'updateTrack' | 'select' | 'refresh' | 'setReducedMotion'>;
/** What the wiring uses of the scene. */
export type SceneSeam = Pick<SceneHandle, 'feed' | 'selection' | 'motion' | 'onFrame' | 'track'>;

/**
 * Wire mounted panels to a mounted scene. `container` is the element both are mounted in. Returns a function that
 * removes every connection it made (the feed, the selection event, the frame hook and the motion listener); it is
 * safe to call more than once.
 */
export function connectPanels(container: EventTarget, scene: SceneSeam, panels: PanelsSeam): () => void {
  // one feed: whatever the map's ClientStore says, the panels hear too
  panels.update(scene.feed.state, scene.feed.status);
  // and one track stream: whatever the map draws from, the panels read too (with the feed's status)
  const track = scene.track;
  const giveTrack = () => panels.updateTrack(track ? track.state : null, scene.feed.status);
  giveTrack();
  const stopFeed = scene.feed.subscribe((state, status) => {
    panels.update(state, status);
    giveTrack();
  });
  const stopTrack = track ? track.subscribe(() => giveTrack()) : () => undefined;

  // the map's selection, through the same DOM event anyone else reads
  panels.select(scene.selection.current);
  const onSelection = (e: Event) => panels.select((e as CustomEvent<SelectionDetail>).detail.unitId);
  container.addEventListener(SELECTION_EVENT, onSelection);

  // the feed's clock: re-render ages and stale marks when it crosses a second (not on every frame)
  let second = Math.floor(scene.feed.now() / 1000);
  const stopFrames = scene.onFrame(() => {
    const s = Math.floor(scene.feed.now() / 1000);
    if (s === second) return;
    second = s;
    panels.refresh();
  });

  panels.setReducedMotion(scene.motion.reduced);
  const stopMotion = scene.motion.onChange((reduced) => panels.setReducedMotion(reduced));

  let connected = true;
  return () => {
    if (!connected) return;
    connected = false;
    stopFeed();
    stopTrack();
    container.removeEventListener(SELECTION_EVENT, onSelection);
    stopFrames();
    stopMotion();
  };
}
