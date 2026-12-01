// Preview of the tech half of the kit: the obelisk, conduits and workstations on turntables, the three
// shown station states side by side, and the obelisk, desks and conduits at the mockup's positions under its camera.
//   npx vite --config icathos/assets/vite.config.ts     then open /preview-tech.html
import { TECH_CATALOG } from './catalog-tech.js';
import { updateObelisk } from './obelisk.js';
import { PALETTE, STATE_KEY } from './palette.js';
import { startPreview } from './preview-kit.js';
import { createTechVignette } from './vignette-tech.js';
import { type StationState, updateWorkstation } from './workstation.js';

const vignette = createTechVignette();

function statesCell(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cell info';
  const states: [StationState, string, string][] = [
    ['working', 'Working', 'top and screen cyan'],
    ['needs-you', 'Needs you', 'gold, screen pulses'],
    ['done', 'Done', 'green'],
    ['idle', 'Idle', 'dark top, screen off'],
  ];
  el.innerHTML = `<h3>setWorkstationState()</h3>${states
    .map(([s, label, note]) => {
      const c = s === 'idle' ? PALETTE.deskShadow : PALETTE[STATE_KEY[s]];
      return `<div class="sw"><i style="background:${c}"></i>${label} · ${note}<code>${c}</code></div>`;
    })
    .join('')}<div>Any other state: idle look (no paused cue in Stage 2).</div><div>Each look is a swap to one of the kit's shared palette materials and the motion is transforms only, so twenty stations add no materials.</div>`;
  return el;
}

function notesCell(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cell info';
  el.innerHTML = `<h3>The obelisk, by the mockup</h3>
    <div>Tip 190 px, shoulder 160 px, 36 px across at its foot; faces #2bb8d6 / #1b7f9c with the #9ff3ff sheen; a 150 × 75 px cyan ground glow fading from 0.55.</div>
    <div>Unlit, so it glows the same at any time of day. <code>updateObelisk(o, t, energy)</code> hovers the crystal, turns the halos, orbits the shards and sizes the glow with the day's work.</div>`;
  return el;
}

startPreview({
  entries: TECH_CATALOG,
  hero: { el: document.getElementById('hero')!, subject: vignette.group },
  grid: document.getElementById('grid')!,
  extraCells: [statesCell(), notesCell()],
  stats: document.getElementById('stats')!,
  update: (t, subjects) => {
    vignette.update(t);
    for (const s of subjects) {
      if (s.name === 'obelisk') updateObelisk(s, t);
      if (s.name === 'workstation') updateWorkstation(s, t);
    }
  },
});

