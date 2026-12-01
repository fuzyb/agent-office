// What the click-a-unit card says: the unit's task, its progress (steps done out of planned), its last
// message, its usage, and the Talk, Assign, Pause and Send home buttons, each enabled only when the
// command really exists, otherwise disabled with the reason. Pure, tested.
import type { CommandKind, Role, Unit } from '../scene/feed/contract.js';
import { PROVIDER_COLOR, PROVIDER_LABEL, STATE_COLOR, STATE_LABEL } from '../scene/palette.js';
import { ago } from './usage.js';

export const ROLE_LABEL: Record<Role, string> = { chief: 'Chief', builder: 'Builder', reviewer: 'Reviewer', designer: 'Designer' };

export interface CardButton {
  kind: CommandKind;
  label: string;
  enabled: boolean;
  reason: string;
}

export interface CardView {
  id: string;
  name: string;
  subtitle: string;
  cloak: string;
  state: string;
  stateColor: string;
  task: string;
  /** "3 of 5 steps done", or why there is no count. */
  steps: string;
  /** 0..100, or null when progress is unknown. */
  pct: number | null;
  log: string[];
  lastMessage: string;
  lastMessageWhen: string;
  usage: string;
  buttons: CardButton[];
}

/** Whether each command can actually be sent, and if not why. Until the backend's command contract lands, none can. */
export type CommandAvailability = (kind: CommandKind) => { enabled: true } | { enabled: false; reason: string };

export const COMMANDS_PENDING = "Commands aren't available yet: the backend's command contract (icathos/api) hasn't landed.";
export const noCommands: CommandAvailability = () => ({ enabled: false, reason: COMMANDS_PENDING });

const BUTTONS: [CommandKind, string][] = [
  ['talk', 'Talk'],
  ['assign', 'Assign'],
  ['pause', 'Pause'],
  ['send-home', 'Send home'],
];

export function progress(u: Unit): { steps: string; pct: number | null } {
  const t = u.task;
  if (!t) return { steps: 'No task', pct: null };
  if (!Number.isFinite(t.stepsPlanned) || t.stepsPlanned <= 0 || !Number.isFinite(t.stepsDone) || t.stepsDone < 0) return { steps: 'Steps not planned yet', pct: null };
  const done = Math.min(t.stepsDone, t.stepsPlanned);
  return { steps: `${done} of ${t.stepsPlanned} steps done`, pct: Math.round((done / t.stepsPlanned) * 100) };
}

export function unitCard(u: Unit, nowMs: number, can: CommandAvailability = noCommands): CardView {
  const p = progress(u);
  const msgMs = u.lastMessage ? Date.parse(u.lastMessage.at) : NaN;
  const share = u.usage?.sessionSharePct;
  return {
    id: u.id,
    name: u.name,
    subtitle: `${ROLE_LABEL[u.role]} · ${PROVIDER_LABEL[u.provider]}`,
    cloak: PROVIDER_COLOR[u.provider],
    state: STATE_LABEL[u.state],
    stateColor: STATE_COLOR[u.state],
    task: u.task?.title ?? 'No task assigned',
    steps: p.steps,
    pct: p.pct,
    log: u.log.slice(-4),
    lastMessage: u.lastMessage?.text ?? 'No message yet',
    lastMessageWhen: Number.isFinite(msgMs) ? ago(Math.max(0, (nowMs - msgMs) / 1000)) : '',
    usage: share === null || share === undefined || !Number.isFinite(share) ? 'unknown' : `${Math.round(share)}% of the ${PROVIDER_LABEL[u.provider]} session`,
    buttons: BUTTONS.map(([kind, label]) => {
      const a = can(kind);
      return { kind, label, enabled: a.enabled, reason: a.enabled ? '' : a.reason };
    }),
  };
}
