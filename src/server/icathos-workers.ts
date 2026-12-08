// Hiring and sending home from Icathos (terminals and hiring, PR-B; Sky's D1–D6, fuzyb/ai-operations-hq#26 7525944197):
// what `worker.hire` and `worker.send-home` on POST /api/icathos/command do once the route's own checks have passed
// (the named owner, from the desktop app: icathos-owner.ts `ownerGate` and `fromDesktop`).
//
// Hiring follows the office's own HTTP hire (hooks/office-workers.ts, the MCP `hire_worker`) step for step: the same
// request rules (`readHireRequest`), the office picks the desk (`nextFreeSeat`), the worktree starts from what's on
// GitHub now (`fetchBase`), and `spawn` keeps the office's worker limit. On top of that:
//   - an agent only, never a shell (D1);
//   - it runs as the owner's account, so a Claude worker needs the owner's own Claude sign-in (what `withSignIn` asks of
//     a person hiring from a desk), looked at again once before refusing;
//   - one hire in flight per account;
//   - after EVERY wait (the sign-in look, the base fetch) and right before `spawn`, the owner and desktop rule is asked
//     again (`recheck`), and the floor must still be the same open floor with a free seat. Any "no" hires nobody.
// Sending home keeps the worktree and branch (`keep`, D4); nothing is deleted. A shell is the owner's alone
// (shell-access.ts), asked at the effect too.
//
// Nothing here logs the brief. The route logs the command type and its code only.
import type { WorkerInfo } from '../shared/protocol.js';
import type { AgentEffort, AgentProvider } from '../shared/providers.js';
import { nextFreeSeat } from '../shared/layout.js';
import type { OwnerState } from './accounts.js';
import type { OwnerCommand, Refusal } from './http/routes/icathos-owner.js';
import { readHireRequest } from './office-workers.js';
import { shellRefusal } from './office/shell-access.js';
import type { WorktreeCleanup } from '../shared/protocol.js';

/** What a hire or a send home answers: the route sends it as it is. */
export type WorkerAnswer =
  | { ok: true; worker: { id: string; name: string } }
  | { ok: true; delivered: string[]; refused: [] }
  | { ok: false; code: 'unknown-district' | 'unknown-worker' | 'invalid' | 'busy' | 'refused' | 'not-owner' | 'desktop-only'; message: string };

/** The floor, as hiring and sending home use it: no more. */
export interface WorkersFloor {
  id: string;
  project: { agentProviders: AgentProvider[]; branch?: string };
  plan: { wing: number };
  workers: {
    get(id: string): WorkerInfo | undefined;
    deskOccupied(deskId: string): boolean;
    readonly officeDefault: { provider: AgentProvider };
    fetchBase(): Promise<void> | undefined;
    spawn(deskId: string, by: string, prompt?: string, worktree?: boolean, kind?: 'agent' | 'shell', provider?: AgentProvider, model?: string, effort?: AgentEffort, meeting?: undefined, owner?: string, repos?: [], via?: undefined, asked?: { name?: unknown; role?: unknown }): WorkerInfo | string;
  };
  sendHome(workerId: string, cleanup?: WorktreeCleanup): Promise<{ note?: string; error?: string }>;
}

/** What this module reads from the office: no more. */
export interface WorkersOffice<F extends WorkersFloor = WorkersFloor> {
  floors: { get(id: string): F | undefined };
  workerFloor(workerId: string): F | undefined;
  accounts: { readonly owner: OwnerState };
  signins: { claudeReady(id: string): boolean; look(id: string, force?: boolean): Promise<void>; why(which: 'claude'): string };
  toastFloor(floor: F, text: string, level?: 'info' | 'warn'): void;
}

/** Who is asking: the owner's account (the route has checked it is the owner's). */
export interface Asker { id: string; name: string }

/** The route's own rule asked again: null while the owner may still do it from the desktop app. */
export type Recheck = () => Refusal | null;

export const NOBODY_HIRED = 'Nobody was hired.';

/** The accounts with a hire from Icathos under way (one at a time each). */
const hiring = new Set<string>();

const no = (code: Extract<WorkerAnswer, { ok: false }>['code'], message: string): WorkerAnswer => ({ ok: false, code, message });
const stopped = (r: Refusal): WorkerAnswer => no(r.code === 'desktop-only' ? 'desktop-only' : 'not-owner', `${r.message} ${NOBODY_HIRED}`);

/** `worker.hire`: an agent on the floor, at a desk the office picks, running as the owner. */
export async function hireFromIcathos<F extends WorkersFloor>(office: WorkersOffice<F>, c: Extract<OwnerCommand, { type: 'worker.hire' }>, who: Asker, recheck: Recheck): Promise<WorkerAnswer> {
  const floor = office.floors.get(c.floorId);
  if (!floor) return no('unknown-district', `No district ${c.floorId}. ${NOBODY_HIRED}`);
  // The MCP hire's own rules for everything it asks of the floor: provider, model, effort, worktree, name and role.
  const ask = readHireRequest({ prompt: c.brief, provider: c.provider, model: c.model, effort: c.effort, worktree: c.worktree, name: c.name, role: c.role }, floor.project.agentProviders);
  if (typeof ask === 'string') return no('invalid', `${ask}. ${NOBODY_HIRED}`);
  if (hiring.has(who.id)) return no('busy', `Another hire from Icathos is still starting; wait for it. ${NOBODY_HIRED}`);
  hiring.add(who.id);
  try {
    // Still the same open floor, the owner, from the desktop app: asked after every wait and right before the hire.
    const still = (): WorkerAnswer | null => {
      const r = recheck();
      if (r) return stopped(r);
      if (office.floors.get(floor.id) !== floor) return no('unknown-district', `That district closed. ${NOBODY_HIRED}`);
      return null;
    };
    // A model or effort is the office's default worker's unless it says whose (as the MCP hire).
    const provider = ask.provider ?? (ask.model || ask.effort ? floor.workers.officeDefault.provider : undefined);
    if ((provider ?? floor.workers.officeDefault.provider) === 'claude' && !office.signins.claudeReady(who.id)) {
      await office.signins.look(who.id, true);
      const after = still();
      if (after) return after;
      if (!office.signins.claudeReady(who.id)) {
        return no('refused', `${office.signins.why('claude')}. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins. ${NOBODY_HIRED}`);
      }
    }
    const free = () => nextFreeSeat((id) => floor.workers.deskOccupied(id), floor.plan.wing)?.id;
    if (!free()) return no('busy', `Every desk and bean bag on that floor is taken: send someone home first. ${NOBODY_HIRED}`);
    const worktree = ask.worktree ?? !!floor.project.branch;
    // Its worktree starts from what's on GitHub now, like one hired from a desk.
    if (worktree) {
      await floor.workers.fetchBase();
      const after = still();
      if (after) return after;
    }
    // Right before the effect: the rule once more, nothing awaited between it and `spawn`.
    const last = still();
    if (last) return last;
    const desk = free();
    if (!desk) return no('busy', `Every desk and bean bag on that floor is taken: send someone home first. ${NOBODY_HIRED}`);
    const r = floor.workers.spawn(desk, who.name, ask.prompt, worktree, 'agent', provider, ask.model, ask.effort, undefined, who.id, [], undefined, { name: ask.name, role: ask.role });
    if (typeof r === 'string') return no('refused', `${r}. ${NOBODY_HIRED}`);
    office.toastFloor(floor, `${who.name} hired ${r.name} from Icathos`);
    return { ok: true, worker: { id: r.id, name: r.name } };
  } finally {
    hiring.delete(who.id);
  }
}

/** `worker.send-home`: the worker leaves; its worktree and branch stay (D4). Nothing here waits. */
export function sendHomeFromIcathos<F extends WorkersFloor>(office: WorkersOffice<F>, c: Extract<OwnerCommand, { type: 'worker.send-home' }>, who: Asker): WorkerAnswer {
  const floor = office.workerFloor(c.workerId);
  const w = floor?.workers.get(c.workerId);
  if (!floor || !w) return no('unknown-worker', `No worker ${c.workerId}. Nobody was sent home.`);
  if (w.kind === 'shell') {
    const shell = shellRefusal(office.accounts.owner, who.id);
    if (shell) return no('not-owner', `${shell} Nobody was sent home.`);
  }
  const done = floor.sendHome(w.id, 'keep');
  office.toastFloor(floor, `${who.name} sent ${w.name} home from Icathos (its worktree and branch are kept)`);
  void done.then(({ note, error }) => {
    if (note) office.toastFloor(floor, note);
    if (error) office.toastFloor(floor, error, 'warn');
  }, () => undefined);
  return { ok: true, delivered: [w.id], refused: [] };
}

/** The two executors as the command route takes them (icathos.ts), bound to the office. */
export interface WorkerControl {
  hire(c: Extract<OwnerCommand, { type: 'worker.hire' }>, who: Asker, recheck: Recheck): Promise<WorkerAnswer>;
  home(c: Extract<OwnerCommand, { type: 'worker.send-home' }>, who: Asker): WorkerAnswer;
}

export function workerControl<F extends WorkersFloor>(office: WorkersOffice<F>): WorkerControl {
  return { hire: (c, who, recheck) => hireFromIcathos(office, c, who, recheck), home: (c, who) => sendHomeFromIcathos(office, c, who) };
}

/** Whether a hire from Icathos is under way for this account (for tests). */
export const hireUnderWay = (account: string): boolean => hiring.has(account);
