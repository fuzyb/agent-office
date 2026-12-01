// Preview of part 3: hooded units and the Stage 2 status rings on turntables, the ring demo, a 20-unit crowd,
// and the mockup's six units at its positions under its camera.
//   npx vite --config icathos/assets/vite.config.ts     then open /preview-units.html
import { UNITS_CATALOG } from './catalog-units.js';
import { PALETTE } from './palette.js';
import { startPreview } from './preview-kit.js';
import { RING_KEY, RING_STATES, updateStatusRing } from './rings.js';
import { DIM_VISOR, ROLES, ROLE_KEY, UnitCrowd, updateUnit } from './units.js';
import { createUnitsVignette } from './vignette-units.js';

const vignette = createUnitsVignette();

function ringsCell(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cell info';
  const label = { working: 'Working · arcs circle', 'needs-you': 'Needs you · ripple', done: 'Done · steady' } as const;
  el.innerHTML = `<h3>Status rings, Stage 2</h3>${RING_STATES.map((s) => `<div class="sw"><i style="background:${PALETTE[RING_KEY[s]]}"></i>${label[s]}<code>${PALETTE[RING_KEY[s]]}</code></div>`).join('')}
    <div class="sw"><i style="background:${PALETTE[DIM_VISOR]}"></i>Any other state · dim visor, no ring<code>${PALETTE[DIM_VISOR]}</code></div>
    <div>Stage 2 shows no paused cue: every state but these three gets a dim, neutral visor and no ring. A selected unit's ring is doubled, as the mockup thickens it.</div>`;
  return el;
}

function marksCell(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cell info';
  const shape = { chief: 'diamond', builder: 'square', reviewer: 'hexagon', designer: 'triangle' } as const;
  el.innerHTML = `<h3>Cloaks and marks</h3>
    <div class="sw"><i style="background:${PALETTE.claude}"></i>Claude cloak<code>${PALETTE.claude}</code></div>
    <div class="sw"><i style="background:${PALETTE.codex}"></i>Codex cloak<code>${PALETTE.codex}</code></div>
    ${ROLES.map((r) => `<div class="sw"><i style="background:${PALETTE[ROLE_KEY[r]]}"></i>${r} · ${shape[r]} on the chest<code>${PALETTE[ROLE_KEY[r]]}</code></div>`).join('')}
    <div>The crowd draws any number of units in 17 calls (instanced).</div>`;
  return el;
}

startPreview({
  entries: UNITS_CATALOG,
  hero: { el: document.getElementById('hero')!, subject: vignette.group },
  grid: document.getElementById('grid')!,
  extraCells: [ringsCell(), marksCell()],
  stats: document.getElementById('stats')!,
  update: (t, subjects) => {
    vignette.crowd.update(t);
    for (const s of subjects) {
      if (s instanceof UnitCrowd) {
        s.update(t);
        continue;
      }
      s.traverse((c) => {
        if (c.name === 'unit') updateUnit(c, t); // also moves the unit's own ring
        else if (c.name === 'status-ring' && c.parent?.name !== 'unit') updateStatusRing(c, t);
      });
    }
  },
});
