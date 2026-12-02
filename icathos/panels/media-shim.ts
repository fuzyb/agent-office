// TEMPORARY read-only mirror of MediaRef in icathos/api/track.ts (fuzyb/agent-office#40) at c9478ef; deleted when it merges.
//
// fuzyb/agent-office#40 is at c9478ef1f9832ca2bd247cd4e038d997cbd60cb4 and still UNAPPROVED; its
// icathos/api/README.md ("Stage 3: the track stream", Media) is the canonical spec. The panels
// consume icathos/api/ and never redefine it, but media references aren't on main yet. Until they
// are, this file declares ONLY the fields the panels read, read-only, with the same names and types
// as fuzyb/agent-office#40 at c9478ef, and nothing else: no logic, no values. When it merges, this
// file is deleted, the types come from icathos/api/track.js, the panels read `track.media`, and the
// URL check in media-view.ts is replaced by the contract's own `isMediaUrl`. Contract requests go
// through the Claude Chief.

export type MediaKind = 'image' | 'video';
export type MediaRole = 'before' | 'after' | 'evidence' | 'owner-drop';

export interface MediaRef {
  readonly id: string;
  readonly kind: MediaKind;
  readonly title: string;
  readonly taskId: string | null;
  readonly workerId: string | null;
  readonly role: MediaRole;
  readonly url: string | null;
  readonly at: string;
}
