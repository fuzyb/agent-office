// Which feed the app shows: live when an office is reachable and signed in, else the fixture (dev and preview),
// which is always labelled as sample data on screen.
//   ?feed=fixture  the fixture, whatever is reachable (the deterministic screenshots use this)
//   ?feed=live     the office's observer, even if it isn't answering yet (shown as connecting, not live)
//   (default)      GET /api/whoami on this origin: a JSON 200 means an office is here and signed in → live;
//                  anything else (401, no office, the page's own 404 or index page) → the fixture, with the reason
export type FeedChoice = { mode: 'live' } | { mode: 'fixture'; reason: string | null };

/** The whoami probe's outcome: the HTTP status of a JSON answer, or null when nothing (or no JSON) answered. */
export type OfficeProbe = () => Promise<number | null>;

export async function chooseFeed(search: string, probe: OfficeProbe): Promise<FeedChoice> {
  const asked = new URLSearchParams(search).get('feed');
  if (asked === 'fixture') return { mode: 'fixture', reason: null };
  if (asked === 'live') return { mode: 'live' };
  const status = await probe().catch(() => null);
  if (status === 200) return { mode: 'live' };
  if (status === 401) return { mode: 'fixture', reason: 'not signed in to the office at this address' };
  return { mode: 'fixture', reason: 'no office reachable at this address' };
}

/** The browser's probe: this origin's /api/whoami, briefly. */
export const probeOffice: OfficeProbe = async () => {
  const res = await fetch('/api/whoami', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(2500) });
  return (res.headers.get('content-type') ?? '').includes('application/json') ? res.status : null;
};
