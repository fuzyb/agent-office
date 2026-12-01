// The one app page: the map (mount.ts) with the Panels desk's HUD over it, in one container, on one feed.
//
//   <div id="app">
//     <div class="ic-scene">…</div>                         ← mountScene: sky, WebGL canvas, unit labels (z-index 0)
//     <div class="icp-overlay" data-icathos-panels>…</div>  ← mountPanels from icathos/panels (z-index 10)
//   </div>
//
// The panels are the Panels desk's: the scene imports their public entry (`../panels/index.js`) and nothing else
// from their folder, and never changes them. The wiring between the two is connect.ts. A unit picked in a panel
// comes back to the map as an `icathos:select-request`, which the map honours only for a unit on the map and not
// leaving. `dispose()` takes the whole page down again, so it can be mounted afresh.
import { mountPanels, type Panels } from '../panels/index.js';
import { connectPanels } from './connect.js';
import { mountScene, type MountOptions, type SceneHandle } from './mount.js';
import { requestSelection } from './selection.js';

export interface AppHandle {
  readonly scene: SceneHandle;
  readonly panels: Panels;
  /**
   * Take the page down: disconnect the panels from the feed, the selection, the frame clock and the motion
   * setting, destroy the panels, and dispose of the scene (its frame loop, listeners, GPU resources and elements).
   * Nothing reaches the old panels afterwards. Safe to call more than once; the container can be mounted again.
   */
  dispose(): void;
  readonly disposed: boolean;
}

/** Mount the whole page in `container`: the map, then the panels over it, wired together. */
export function mountApp(container: HTMLElement, opts: Omit<MountOptions, 'fixtureTag'> = {}): AppHandle {
  // the panels show the feed's origin label under their top bar, so the scene's own copy stays off
  const scene = mountScene(container, { ...opts, fixtureTag: false });
  const panels = mountPanels(container, {
    now: () => scene.feed.now(),
    tickMs: 0, // refreshed by the feed's clock instead (connect.ts)
    onSelectWorker: (id) => requestSelection(container, id),
    reducedMotion: scene.motion.reduced,
  });
  const disconnect = connectPanels(container, scene, panels);
  const hooks = opts.testHooks ? window.__icathos : undefined;
  if (hooks) hooks.panelsSelected = () => panels.selected;

  let disposed = false;
  return {
    scene,
    panels,
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      disconnect();
      panels.destroy();
      scene.dispose();
    },
  };
}
