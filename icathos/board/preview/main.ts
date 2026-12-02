// The Task board's stand-alone preview, on FIXTURE data: the snapshot the Backend desk's fixture backend
// serves (`createFixtureBackend().snapshot()` from icathos/server/fixtures.ts, the browser use that
// icathos/api/README.md shows). Nothing is copied or edited. Used for development and the deterministic
// screenshots.
//
//   ?motion=reduced    transitions off
//   ?status=connecting show the board before the first snapshot
//   ?status=resyncing  show the last synced snapshot while not live
//   ?tab=<district>    open on another district tab ("all" for every district)
//
// The preview has no map, so "Back to map" is disabled with its reason, and a click on a card only
// records which unit was asked for. Every snapshot handed over is deep-frozen, so a write would throw.
import { mountBoard } from '../index.js';
import type { SyncStatus } from '../../api/client.js';
import type { ReadonlySnapshot } from '../../api/events.js';
import { createFixtureBackend } from '../../server/fixtures.js';

declare global {
  interface Window {
    __icathosBoard?: {
      ready: boolean;
      snapshot(): ReadonlySnapshot;
      setStatus(status: SyncStatus): void;
      /** Replace or add one task, the way a `task.upserted` event would (fixture driver). */
      upsertTask(task: ReadonlySnapshot['tasks'][number]): void;
      /** Deliver the snapshot again at another `seq` with the status "live", as a late reply would. */
      deliverAt(seq: number): void;
      /** Units the board asked the (absent) map to highlight. */
      highlighted(): string[];
    };
  }
}

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
if (!app) throw new Error('icathos board preview: #app is missing');

const highlighted: string[] = [];
const reduced = params.get('motion') === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const board = mountBoard(app, { onSelectWorker: (id) => highlighted.push(id), tab: params.get('tab') ?? undefined, reducedMotion: reduced });

// The backend's own fixture snapshot (already a detached, deep-frozen copy).
let snap: ReadonlySnapshot = createFixtureBackend().snapshot();
const asked = params.get('status');
let status: SyncStatus = asked === 'connecting' || asked === 'resyncing' ? asked : 'live';
board.update(status === 'connecting' ? null : snap, status);

window.__icathosBoard = {
  ready: true,
  snapshot: () => snap,
  setStatus(s) {
    status = s;
    board.update(s === 'connecting' ? null : snap, s);
  },
  upsertTask(task) {
    const tasks = [...snap.tasks.filter((t) => t.id !== task.id), structuredClone(task)].sort((a, b) => (a.id < b.id ? -1 : 1));
    snap = deepFreeze({ ...structuredClone(snap), seq: snap.seq + 1, tasks: structuredClone(tasks) }) as ReadonlySnapshot;
    board.update(snap, status);
  },
  deliverAt(seq) {
    snap = deepFreeze({ ...structuredClone(snap), seq }) as ReadonlySnapshot;
    status = 'live';
    board.update(snap, 'live');
  },
  highlighted: () => highlighted.slice(),
};
