// The Hire sheet's pure parts (terminals and hiring PR-E): what the top bar's Hire button and the sheet say, the
// form's checks and the `worker.hire` it builds. The checks mirror the office's (icathos/api/protocol.ts parseHire,
// src/server/office-workers.ts readHireRequest) so an obvious mistake is caught before anything is sent. The office
// still checks everything again, and its refusal is what the sheet shows, word for word.
import type { Provider } from '../../api/model.js';
import type { HireCommand, HireEffort, HireProvider } from '../../api/protocol.js';
import type { HireOutcome, HiringAnswer, HiringFloorView, HiringProviderView, HiringRead } from '../worker-client.js';

/** The fixture feed and any source that isn't the live feed's (§3.4, the fuzyb/agent-office#93 rule). */
export const HIRE_FIXTURE = 'This is the labelled fixture: nothing is sent.';
export const HIRE_NO_SOURCE = "Hire isn't available here: this page has no hiring source. It works in the live app.";
export const HIRE_WAITING = 'Reading what the office offers for hiring…';
export const HIRE_NO_FLOORS = 'The office has no floor to hire into.';
export const BRIEF_MAX = 4000;
export const FIELD_MAX = 200;
/** D1: agents only. */
export const AGENTS_ONLY = 'Hires an agent. The office picks the desk. Shell workers are opened from the classic office.';
export const SIGN_IN_NEEDED = "Your own Claude sign-in isn't ready on the office, so a Claude hire may be refused. Icathos has no sign-ins yet: sign in from the classic office's Your sign-ins.";

/** Why the top bar's Hire button is off (null: it opens the sheet). */
export function hireButtonReason(source: { live?: boolean } | undefined, read: HiringRead | null): string | null {
  if (!source) return HIRE_NO_SOURCE;
  if (source.live !== true) return HIRE_FIXTURE;
  if (!read || read.kind === 'waiting') return HIRE_WAITING;
  if (read.kind === 'unavailable') return read.reason;
  return read.answer.floors.length ? null : HIRE_NO_FLOORS;
}

/** What the sheet's fields hold. Empty strings mean "the office default". */
export interface HireForm {
  floorId: string;
  provider: string;
  model: string;
  effort: string;
  role: string;
  name: string;
  brief: string;
  worktree: boolean;
}

export const floorOf = (a: HiringAnswer, id: string): HiringFloorView | undefined => a.floors.find((f) => f.id === id);
/**
 * The providers Icathos's map draws: the v1 model's Provider (icathos/api/model.ts), which the live adapter keeps
 * (icathos/server/live-adapter.ts putWorker drops every other provider's worker). A hire of any other provider would
 * never appear on the map, so the sheet offers only these and says the rest are hired from the classic office.
 */
const MAP_PROVIDERS: Record<Provider, true> = { claude: true, codex: true };
export const onMap = (id: string): boolean => Object.hasOwn(MAP_PROVIDERS, id);
/** The floor's providers the sheet offers: the ones the map draws, in the office's order. */
export const mapProviders = (f: HiringFloorView | undefined): HiringProviderView[] => (f?.providers ?? []).filter((p) => onMap(p.id));
export const providerOf = (f: HiringFloorView | undefined, id: string): HiringProviderView | undefined => mapProviders(f).find((p) => p.id === id);
const defaultProvider = (f: HiringFloorView | undefined): string => {
  const shown = mapProviders(f);
  return shown.find((p) => p.isDefault)?.id ?? shown[0]?.id ?? '';
};
/** The note naming the floor's providers the map doesn't draw (hired from the classic office), or null. */
export function otherProvidersNote(f: HiringFloorView | undefined): string | null {
  const others = (f?.providers ?? []).filter((p) => !onMap(p.id)).map((p) => p.label);
  if (!others.length) return null;
  return `Icathos's map shows Claude and Codex agents only, so ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} hired from the classic office.`;
}

/** A new form: the selected district's floor (else the first), its default provider, its worktree default. */
export function defaultForm(a: HiringAnswer, district: string | null): HireForm {
  const f = (district ? floorOf(a, district) : undefined) ?? a.floors[0];
  return { floorId: f?.id ?? '', provider: defaultProvider(f), model: '', effort: '', role: '', name: '', brief: '', worktree: f?.worktreeDefault ?? false };
}

/** The form after a field changed: a new floor takes its own default provider and worktree; a new provider clears model and effort. */
export function changeForm(a: HiringAnswer, form: HireForm, field: keyof HireForm, value: string | boolean): HireForm {
  const next = { ...form, [field]: value } as HireForm;
  if (field === 'floorId') {
    const f = floorOf(a, String(value));
    next.provider = providerOf(f, form.provider) ? form.provider : defaultProvider(f);
    next.worktree = f?.worktreeDefault ?? false;
  }
  if (field === 'floorId' || field === 'provider') {
    const p = providerOf(floorOf(a, next.floorId), next.provider);
    if (!p?.efforts.includes(next.effort as HireEffort)) next.effort = '';
    // A model is the provider's own: kept only when the new provider offers that very model.
    if (!p?.models?.some((m) => m.id === next.model)) next.model = '';
  }
  return next;
}

/** The brief as the office cleans it (CRLF to LF, control characters other than tab and LF dropped, trimmed). */
export function cleanBrief(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
}

const CONTROL = /[\x00-\x1f\x7f]/;

/** The first thing wrong with the form, or null. Each check mirrors one of the office's. */
export function formProblem(a: HiringAnswer, form: HireForm): string | null {
  const f = floorOf(a, form.floorId);
  if (!f) return 'Pick a floor.';
  if (f.seatsFree === 0) return `Every desk and bean bag on ${f.name} is taken: send someone home first.`;
  if (a.workers.limit !== null && a.workers.active >= a.workers.limit) return `The office is at its worker limit (${a.workers.active} of ${a.workers.limit}): send someone home first.`;
  const p = providerOf(f, form.provider);
  if (!p) {
    const shown = mapProviders(f);
    return shown.length ? `Pick a provider: ${f.name} runs ${shown.map((x) => x.label).join(', ')}.` : `${f.name} has no Claude or Codex provider, so Icathos can't hire there: hire from the classic office.`;
  }
  if (form.effort && !p.efforts.includes(form.effort as HireEffort)) return `${p.label} doesn't take that effort.`;
  if (form.model && p.models && !p.models.some((m) => m.id === form.model)) return `Pick one of ${p.label}'s models.`;
  for (const [what, v] of [['Model', form.model], ['Role', form.role], ['Name', form.name]] as const) {
    if (v.length > FIELD_MAX) return `${what} is over ${FIELD_MAX} characters.`;
    if (v && (!v.trim() || CONTROL.test(v))) return `${what} can't hold control characters or only spaces.`;
  }
  if (form.brief.length > BRIEF_MAX) return `The brief is over ${BRIEF_MAX} characters (${form.brief.length}).`;
  if (!cleanBrief(form.brief)) return 'Write the brief: the new agent starts on it.';
  return null;
}

/** The `worker.hire` the form asks for, or null while it has a problem. Blank optional fields are left out. */
export function hireCommand(a: HiringAnswer, form: HireForm): HireCommand | null {
  if (formProblem(a, form)) return null;
  const f = floorOf(a, form.floorId)!;
  return {
    type: 'worker.hire',
    floorId: f.id,
    brief: cleanBrief(form.brief),
    provider: form.provider as HireProvider,
    ...(form.model.trim() ? { model: form.model.trim() } : {}),
    ...(form.effort ? { effort: form.effort as HireEffort } : {}),
    ...(form.role.trim() ? { role: form.role.trim() } : {}),
    ...(form.name.trim() ? { name: form.name.trim() } : {}),
    // A floor without a branch has no worktree to give: the office's default stands.
    ...(f.worktreeDefault ? { worktree: form.worktree } : {}),
  };
}

/** Where the sheet is: filling in, sent, refused, or accepted and waiting for the feed to show the worker. */
export type HirePhase =
  | { kind: 'editing' }
  | { kind: 'sending' }
  | { kind: 'refused'; code: string; message: string }
  | { kind: 'waiting-feed'; worker: { id: string; name: string } };

export function phaseAfter(o: HireOutcome): HirePhase {
  return o.kind === 'hired' ? { kind: 'waiting-feed', worker: o.worker } : { kind: 'refused', code: o.code, message: o.message };
}

/** The sheet's notes: free seats, the office's worker limit, the floor's worktree, the providers hired elsewhere, the Claude sign-in. */
export function notesView(a: HiringAnswer, form: HireForm): string[] {
  const f = floorOf(a, form.floorId);
  const notes: string[] = [];
  if (f) notes.push(`${f.seatsFree} free seat${f.seatsFree === 1 ? '' : 's'} on ${f.name}.`);
  notes.push(a.workers.limit === null ? `${a.workers.active} worker${a.workers.active === 1 ? '' : 's'} in the office; no worker limit set.` : `${a.workers.active} of ${a.workers.limit} workers in the office.`);
  if (f && !f.worktreeDefault) notes.push(`${f.name} has no branch, so a hire there doesn't get a worktree of its own.`);
  const others = otherProvidersNote(f);
  if (others) notes.push(others);
  const p = providerOf(f, form.provider);
  if (p?.id === 'claude' && a.claudeSignIn === 'needed') notes.push(SIGN_IN_NEEDED);
  return notes;
}

/** Why Hire & start is off (null: it sends), and what it says. */
export function submitView(a: HiringAnswer | null, form: HireForm | null, phase: HirePhase, channel: string | null): { reason: string | null; text: string } {
  if (phase.kind === 'sending') return { reason: "Waiting for the office's answer.", text: 'Hiring…' };
  if (phase.kind === 'waiting-feed') return { reason: `Waiting for the office's feed to show ${phase.worker.name}.`, text: 'Hire & start' };
  if (channel) return { reason: channel, text: 'Hire & start' };
  if (!a || !form) return { reason: HIRE_WAITING, text: 'Hire & start' };
  return { reason: formProblem(a, form), text: 'Hire & start' };
}

/** The result box: a refusal word for word, or the accepted hire, which is NOT hired until the feed shows it. */
export function resultView(phase: HirePhase): { tone: 'bad' | 'muted'; title: string; text: string } | null {
  if (phase.kind === 'refused') return { tone: 'bad', title: 'Not hired', text: phase.message };
  if (phase.kind === 'sending') return { tone: 'muted', title: 'Sent', text: "Waiting for the office's answer." };
  if (phase.kind === 'waiting-feed') {
    return { tone: 'muted', title: `Starting ${phase.worker.name}`, text: `The office accepted the hire. ${phase.worker.name} isn't on the map yet: this closes and selects it once the office's feed shows it.` };
  }
  return null;
}
