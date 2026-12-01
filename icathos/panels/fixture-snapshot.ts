// FIXTURE DATA, labelled as such on screen (origin.kind = 'fixture'). Not live workers or readings.
//
// The snapshot the Backend desk's fixture backend serves at its fixed "now":
// `createFixtureBackend().snapshot()` from icathos/server/fixtures.ts, the browser use that
// icathos/api/README.md ("Scene integration") shows. Nothing here is copied or edited; the preview
// and the tests read the backend's own fixture.
import type { ReadonlySnapshot } from '../api/events.js';
import { createFixtureBackend, FIXTURE_NOW, FIXTURE_TIME_ZONE } from '../server/fixtures.js';

export { FIXTURE_NOW, FIXTURE_TIME_ZONE };

export const FIXTURE_SNAPSHOT: ReadonlySnapshot = createFixtureBackend().snapshot();
