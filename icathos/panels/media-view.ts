// What the panels show of screenshots and recordings (Stage 3 media references, fuzyb/agent-office#40),
// worked out from the references alone. Pure, no DOM, never writes to its input.
//
// Rules (icathos/api/README.md in fuzyb/agent-office#40, Media):
// - `url` is `null` (the office doesn't serve the file yet) or a same-origin `/api/icathos/media/<id>`
//   path. Nothing else is ever loaded: any other value is treated as not served, so a reference can
//   never make the app fetch from elsewhere. (The same rule as the contract's `MEDIA_URL` /
//   `isMediaUrl`, which replace `servedUrl` here when fuzyb/agent-office#40 merges.)
// - With no file, the title, kind and role are shown, and the panel says the file isn't served yet.
import { clockTime } from './format.js';
import type { MediaKind, MediaRef, MediaRole } from './media-shim.js';

const MEDIA_PATH = /^\/api\/icathos\/media\/[A-Za-z0-9_-]{1,64}$/;

/** The file's same-origin path when the reference may be loaded, else `null` (shown as "not served yet"). */
export function servedUrl(url: string | null): string | null {
  return typeof url === 'string' && MEDIA_PATH.test(url) ? url : null;
}

const KIND: Record<MediaKind, string> = { image: 'screenshot', video: 'recording' };
const ROLE: Record<MediaRole, string> = { before: 'Before', after: 'After', evidence: 'Evidence', 'owner-drop': "Owner's file" };

export interface MediaItemView {
  id: string;
  kind: MediaKind;
  title: string;
  /** "After · screenshot · 12:20 PM": the role first, so it survives a narrow tile. */
  caption: string;
  /** The same-origin path to load, or null: "not served yet". */
  url: string | null;
}

/**
 * The media for one unit: references on its current task or made by it, oldest first (so "before"
 * comes ahead of "after"), each once.
 */
export function mediaFor(refs: readonly MediaRef[], workerId: string | null, taskId: string | null, timeZone: string): MediaItemView[] {
  return refs
    .filter((m) => (workerId !== null && m.workerId === workerId) || (taskId !== null && m.taskId === taskId))
    .slice()
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))
    .map((m) => {
      const ms = Date.parse(m.at);
      return {
        id: m.id,
        kind: m.kind,
        title: m.title,
        caption: [ROLE[m.role], KIND[m.kind], Number.isFinite(ms) ? clockTime(ms, timeZone) : 'time unknown'].join(' · '),
        url: servedUrl(m.url),
      };
    });
}

export const NOT_SERVED = "The office doesn't serve this file yet, so only its reference is shown.";

/** The viewer's zoom steps, as a share of the file's own size; "Fit" fits it to the viewer. */
export const ZOOM_STEPS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

/** The next zoom step up or down from `z` (which may be a fit value between steps). */
export function nextZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-6) ?? ZOOM_STEPS[0];
}
