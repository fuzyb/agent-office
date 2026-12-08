// The hiring read through the shell (terminals and hiring PR-D; the office side is PR-B): GET /api/icathos/hiring, at
// its exact literal URL only, with the app's Accept and nothing else (no proof: it is a read; the hire itself is a
// desktop-only command). Every other spelling or method fetches nothing. No session value is used.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAppHandler } from '../../shell/app-protocol.js';
import { officeTarget } from '../../shell/office.js';
import { APP_ORIGIN } from '../../shell/security.js';

const OFFICE = 'http://127.0.0.1:4613';
const URL_ = `${APP_ORIGIN}/api/icathos/hiring`;

function harness() {
  const fetched: { url: string; headers: Record<string, string> }[] = [];
  const handler = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/bundle', csp: "default-src 'none'",
    fetchOffice: async (url, headers) => {
      fetched.push({ url, headers });
      return new Response('{"floors":[]}', { headers: { 'content-type': 'application/json', 'set-cookie': 'placeholder', 'x-private': 'placeholder' } });
    },
    postOffice: async () => { throw new Error('no POST'); },
    desktopProof: async () => { throw new Error('no proof for this read'); },
    readFile: async () => { throw new Error('not found'); },
  });
  return { handler, fetched };
}

test('the exact hiring GET: the office fetch with Accept only, no proof read, no private answer headers', async () => {
  const h = harness();
  const res = await h.handler(new Request(URL_, { headers: { accept: 'application/json', cookie: 'placeholder', authorization: 'placeholder', 'x-icathos': '1' } }));
  assert.deepEqual(h.fetched, [{ url: `${OFFICE}/api/icathos/hiring`, headers: { accept: 'application/json' } }]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('x-private'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { floors: [] });
});

test('every other spelling and every other method fetches nothing', async () => {
  const h = harness();
  for (const suffix of ['?', '?floor=icathos', '/', '#x', '/../hiring', '%2fx']) {
    // A literal request object keeps its spelling, as protocol.handle hands it over.
    const r = await h.handler({ url: URL_ + suffix, method: 'GET', headers: new Headers() } as Request);
    assert.equal(r.status, 404, suffix);
  }
  for (const url of [`${APP_ORIGIN}/api/icathos/%68iring`, `${APP_ORIGIN}/api/icathos/./hiring`, `${APP_ORIGIN}/api/icathos/Hiring`, `${APP_ORIGIN}/api/icathos/hiringx`]) {
    assert.equal((await h.handler({ url, method: 'GET', headers: new Headers() } as Request)).status, 404, url);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) await h.handler({ url: URL_, method, headers: new Headers() } as Request);
  assert.deepEqual(h.fetched, []);
  assert.equal(officeTarget(OFFICE, APP_ORIGIN, URL_, 'get'), null, 'the method is matched exactly');
});
