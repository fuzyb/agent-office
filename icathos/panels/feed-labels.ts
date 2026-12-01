// The exact labels both Chiefs agreed for things the feed doesn't carry yet (2026-12-01). Every panel
// uses these words, so nothing on screen claims more than the feed reports. When Backend adds a
// feed, the panel that shows it drops its label here.
import type { Provider } from '../api/model.js';

/** Approvals count, team channel and rundown: no feed yet. */
export const NOT_IN_FEED = 'not in the feed yet';

/** District bars measure task completion, never "milestone progress". */
export const DISTRICT_BAR_LABEL = 'tasks done / total';

/** The feed has no timestamp on a worker's last message. */
export const LAST_MESSAGE_AGE = 'unknown';

/** Usage (top bar and unit card) is the provider's, shared by all its workers, never "this worker's usage". */
export function providerUsageLabel(provider: Provider): string {
  return `provider usage, shared by all ${provider === 'claude' ? 'Claude' : 'Codex'} workers`;
}

/**
 * The snapshot has district ids only. The name the panels show is the id in title case; the
 * district's real name and its milestone are not in the feed yet, and every place showing a district
 * name says so (tooltip and accessible name).
 */
export function districtNameNote(id: string): string {
  return `district "${id}": its name and milestone are ${NOT_IN_FEED}, so this is its id`;
}
