// The Task board's stand-alone preview, on FIXTURE data: the workers and tasks #21's fixture backend
// serves (see ../fixture.ts). Used for development and the deterministic screenshots.
//
//   ?motion=reduced    transitions off
//   ?status=connecting show the board before the first snapshot
//   ?status=resyncing  show the last synced snapshot while not live
//   ?tab=<district>    open on another district tab ("all" for every district)
//
// The preview has no map, so "Back to map" is disabled with its reason, and "Show on map" only
// records which unit was asked for. Every snapshot handed over is deep-frozen, so a write would throw.
import { mountBoard } from '../index.js';
import type { BoardSnapshot, SyncStatus, Task } from '../contract.js';
import { BOARD_FIXTURE } from '../fixture.js';

declare global {
  interface Window {
    __icathosBoard?: {
      ready: boolean;
      snapshot(): BoardSnapshot;
      setStatus(status: SyncStatus): void;
      /** Replace or add one task, the way a `task.upserted` event would (fixture driver). */
      upsertTask(task: Task): void;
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

let snap: BoardSnapshot = deepFreeze(structuredClone(BOARD_FIXTURE));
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
    snap = deepFreeze({ ...snap, seq: snap.seq + 1, tasks: [...snap.tasks.filter((t) => t.id !== task.id), structuredClone(task)].sort((a, b) => (a.id < b.id ? -1 : 1)) });
    board.update(snap, status);
  },
  deliverAt(seq) {
    snap = deepFreeze({ ...snap, seq });
    status = 'live';
    board.update(snap, 'live');
  },
  highlighted: () => highlighted.slice(),
};
