// TEMPORARY read-only mirror of icathos/api/rundown.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.
//
// fuzyb/agent-office#40 is at c9478ef1f9832ca2bd247cd4e038d997cbd60cb4 and still UNAPPROVED; its
// icathos/api/README.md ("Stage 3: the track stream", Rundown) is the canonical spec. The panels
// consume icathos/api/ and never redefine it, but `Rundown` isn't on main yet. Until it is, this file
// declares ONLY the fields the rundown panel reads, read-only, with the same names and types as
// fuzyb/agent-office#40 at c9478ef, and nothing else: no logic, no values. The panels never compose a
// rundown themselves: they show what `composeRundown` returns. When fuzyb/agent-office#40 merges, this
// file is deleted, the types come from icathos/api/rundown.js, and the panels call `composeRundown`
// in place of the `rundown` option. Contract requests go through the Claude Chief.
import type { Progress, Provider } from '../api/model.js';
import type { WindowStatus } from '../api/usage.js';

export type RundownKind = 'morning' | 'evening';

export interface RundownWindow {
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
}

export interface RundownShipped {
  readonly title: string;
  readonly repo: string | null;
  readonly number: number | null;
  readonly at: string;
  readonly atApproximate: boolean;
}

export interface RundownTask {
  readonly taskId: string;
  readonly title: string;
  readonly ownerName: string | null;
  readonly progress: Readonly<Progress> | null;
}

export interface RundownBlocked {
  readonly title: string;
  readonly text: string;
}

export interface RundownNeedsYou {
  readonly name: string;
  readonly text: string | null;
}

export interface RundownUsage {
  readonly provider: Provider;
  readonly window: 'session' | 'weekly';
  readonly status: WindowStatus;
  readonly leftPct: number | null;
  readonly resetsAt: string | null;
}

export interface Rundown {
  readonly kind: RundownKind;
  readonly window: RundownWindow;
  readonly generatedAt: string;
  readonly origin: { readonly kind: 'fixture' | 'live'; readonly label: string };
  readonly shipped: readonly RundownShipped[];
  readonly inProgress: readonly RundownTask[];
  readonly blocked: readonly RundownBlocked[];
  readonly needsYou: readonly RundownNeedsYou[];
  readonly usage: readonly RundownUsage[];
  readonly unknowns: readonly string[];
}
