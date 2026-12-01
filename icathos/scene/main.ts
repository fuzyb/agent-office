// Icathos renderer entry. Imports nothing from the old office client (src/client): this is a new app.
import './styles.css';
import { createClock, motionPreference } from './motion.js';
import { createSky } from './sky.js';
import { createStage } from './stage.js';

declare global {
  interface Window {
    /** Test hooks for deterministic headless screenshots (only meaningful with ?clock=manual). */
    __icathos?: {
      ready: boolean;
      advance(ms: number): void;
      stats(): { drawCalls: number; triangles: number };
    };
  }
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos: #app is missing');

app.appendChild(createSky());
const world = document.createElement('div');
world.className = 'ic-world';
app.appendChild(world);

const motion = motionPreference(location.search, window.matchMedia?.('(prefers-reduced-motion: reduce)'));
document.documentElement.classList.toggle('ic-reduced-motion', motion.reduced);
motion.onChange((r) => document.documentElement.classList.toggle('ic-reduced-motion', r));

const clock = createClock(params.get('clock') === 'manual');
const stage = createStage(world);

const frame = () => stage.render(clock.now(), motion.reduced);

window.__icathos = {
  ready: true,
  advance(ms) {
    // step in small slices so anything that integrates over time (walking) does so the same way as live
    let left = ms;
    while (left > 0) {
      const step = Math.min(50, left);
      clock.advance(step);
      left -= step;
      frame();
    }
    frame();
  },
  stats() {
    const info = stage.renderer.info.render;
    return { drawCalls: info.calls, triangles: info.triangles };
  },
};

if (clock.manual) {
  frame();
} else {
  const loop = () => {
    frame();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
