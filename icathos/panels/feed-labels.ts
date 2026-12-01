// The exact labels both Chiefs agreed for things the feed doesn't carry yet (2026-12-01). Every panel
// uses these words, so nothing on screen claims more than the feed reports. When Backend adds a
// feed, the panel that shows it drops its label here.
import type { Provider } from './contract.js';

/** Approvals count, team channel and rundown: no feed yet. */
export const NOT_IN_FEED = 'not in the feed yet';

/** District bars measure task completion, never "milestone progress". */
export const DISTRICT_BAR_LABEL = 'tasks done / total';

/** The feed has no timestamp on a worker's last message. */
export const LAST_MESSAGE_AGE = 'unknown';

/** Usage on the unit card is the provider's, shared by all its workers, never "this worker's usage". */
export function providerUsageLabel(provider: Provider): string {
  return `provider usage, shared by all ${provider === 'claude' ? 'Claude' : 'Codex'} workers`;
}
