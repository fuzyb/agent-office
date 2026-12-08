// Reject before forward (Codex E, #37): the shell decides an office request on the LITERAL url its protocol callback
// sees, before any decoding or normalising, and fetches nothing it refuses.
//   6. raw helper inputs (literal strings, as a handler could see them): only the exact paths, no whoami query, at
//      most one literal `resume` key with a bounded, non-empty, well-formed value;
//   7. the actual protocol callback (app-protocol.ts) with an injected office fetch: ZERO fetches for every refusal
//      (browser-canonical inputs, as a standard Request keeps them), exactly one for each allowed request.
// No session value is used: the office fetch is a stand-in, and its placeholder header carries nothing real.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { createAppHandler } from '../../shell/app-protocol.js';
import { officeTarget } from '../../shell/office.js';
import { APP_ORIGIN } from '../../shell/security.js';

const OFFICE = 'http://127.0.0.1:4613';

test('6. raw helper inputs: only the literal, exact URL passes; every other spelling is refused before any fetch', () => {
  const t = (url: string) => officeTarget(OFFICE, APP_ORIGIN, url, 'GET');
  // allowed, exactly
  assert.equal(t('icathos://app/api/whoami'), `${OFFICE}/api/whoami`);
  assert.equal(t('icathos://app/api/observer'), `${OFFICE}/api/observer`);
  assert.equal(t('icathos://app/api/observer?resume=e:1'), `${OFFICE}/api/observer?resume=e:1`);
  assert.equal(t('icathos://app/api/observer?resume=e%3A1'), `${OFFICE}/api/observer?resume=e%3A1`, 'an ordinarily encoded value still works');
  assert.equal(t('icathos://app/api/observer?resume=stub-epoch%3A42'), `${OFFICE}/api/observer?resume=stub-epoch%3A42`);
  for (const url of [
    // non-canonical path spellings (as a handler could see them, before any normalising)
    'icathos://app/api/ignored/../whoami',
    'icathos://app/api/%2e/whoami',
    'icathos://app/api/ignored/%2e%2e/observer',
    'icathos://app/api/./whoami',
    'icathos://app/api//whoami',
    'icathos://app//api/whoami',
    'icathos://app/API/whoami',
    'icathos://app/api/whoam%69',
    'icathos://app/api/observer%3Fresume=e:1',
    'icathos://app/api/whoami/',
    // whoami takes no query at all
    'icathos://app/api/whoami?',
    'icathos://app/api/whoami?x=1',
    'icathos://app/api/whoami?resume=e:1',
    // observer: one literal resume key, a bounded, non-empty, well-formed value
    'icathos://app/api/observer?',
    'icathos://app/api/observer?resume=',
    'icathos://app/api/observer?resume',
    'icathos://app/api/observer?%72esume=e%3A1',
    'icathos://app/api/observer?RESUME=e:1',
    'icathos://app/api/observer?resume=e:1&resume=e:2',
    'icathos://app/api/observer?resume=e:1&x=1',
    'icathos://app/api/observer?x=1&resume=e:1',
    'icathos://app/api/observer?resume=e%3A1%',
    'icathos://app/api/observer?resume=e%3',
    'icathos://app/api/observer?resume=e%zz1',
    'icathos://app/api/observer?resume=e:',
    'icathos://app/api/observer?resume=:1',
    'icathos://app/api/observer?resume=e:1a',
    'icathos://app/api/observer?resume=e%26x%3D1%3A1',
    `icathos://app/api/observer?resume=${'a'.repeat(65)}:1`,
    `icathos://app/api/observer?resume=e:${'1'.repeat(16)}`,
    'icathos://app/api/observer?resume=e:1#x',
    // other origins or spellings of the app
    'icathos://APP/api/whoami',
    'icathos://app:80/api/whoami',
    'icathos://user@app/api/whoami',
    'icathos://app.evil/api/whoami',
  ]) assert.equal(t(url), null, url);
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'get']) assert.equal(officeTarget(OFFICE, APP_ORIGIN, 'icathos://app/api/whoami', method), null, method);
});

test('7. the actual protocol callback: every refused request makes ZERO office fetches (browser-canonical inputs)', async () => {
  const fetched: { url: string; headers: Record<string, string> }[] = [];
  const handler = createAppHandler({
    office: OFFICE,
    appOrigin: APP_ORIGIN,
    rendererRoot: path.resolve('/srv/icathos/dist/renderer'),
    csp: "default-src 'self'",
    fetchOffice: async (url, headers) => {
      fetched.push({ url, headers });
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'placeholder=not-a-session' } });
    },
    postOffice: async () => assert.fail('posted: the reads never go through the command path'),
    desktopProof: async () => assert.fail('the proof is never read for a read'),
    readFile: async () => {
      throw new Error('no such file');
    },
  });
  const ask = (url: string, method = 'GET') => handler(new Request(url, { method, headers: { accept: 'text/event-stream' } }));
  // what a standard Request (a browser's canonical form) keeps: the literal query survives as written
  const refused: [string, string][] = [
    ['GET', 'icathos://app/api/observer?%72esume=e%3A1'],
    ['GET', 'icathos://app/api/observer?resume=e:1&resume=e:2'],
    ['GET', 'icathos://app/api/observer?resume='],
    ['GET', 'icathos://app/api/observer?resume'],
    ['GET', 'icathos://app/api/observer?resume=e%3A1&floor=x'],
    ['GET', 'icathos://app/api/whoami?'],
    ['GET', 'icathos://app/api/whoami?x=1'],
    ['GET', 'icathos://app/api/observerx'],
    ['GET', 'icathos://app/api/observer/x'],
    ['GET', 'icathos://app/api/login'],
    ['POST', 'icathos://app/api/observer'],
    ['PUT', 'icathos://app/api/whoami'],
    ['DELETE', 'icathos://app/api/observer?resume=e%3A1'],
  ];
  for (const [method, url] of refused) {
    const before = fetched.length;
    const res = await ask(url, method);
    assert.equal(fetched.length, before, `${method} ${url}: no office fetch`);
    assert.equal(res.status, 404, `${method} ${url}: answered locally`);
  }
  assert.equal(fetched.length, 0, 'zero office fetches for every refusal');
  // a browser normalises dot segments before the handler sees them: the handler then sees the exact path, and only that
  assert.equal(new Request('icathos://app/api/ignored/../whoami').url, 'icathos://app/api/whoami');
  // the two allowed requests: exactly one fetch each, to exactly that office URL, with only Accept
  const a = await ask('icathos://app/api/observer?resume=e%3A1');
  const b = await ask('icathos://app/api/whoami');
  assert.deepEqual(fetched, [
    { url: `${OFFICE}/api/observer?resume=e%3A1`, headers: { accept: 'text/event-stream' } },
    { url: `${OFFICE}/api/whoami`, headers: { accept: 'text/event-stream' } },
  ]);
  for (const res of [a, b]) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null, 'the office answer reaches the app without Set-Cookie');
    assert.deepEqual([...res.headers.keys()].sort(), ['cache-control', 'content-type', 'x-content-type-options']);
  }
  // no office configured: nothing is ever fetched
  const none = createAppHandler({
    office: null,
    appOrigin: APP_ORIGIN,
    rendererRoot: '/x',
    csp: '',
    fetchOffice: async () => assert.fail('fetched'),
    postOffice: async () => assert.fail('posted'),
    desktopProof: async () => assert.fail('proof read'),
    readFile: async () => assert.fail('read'),
  });
  assert.equal((await none(new Request('icathos://app/api/whoami'))).status, 404);
});


test('Sites GET is literal, query-free and method-specific', () => {
  const url = APP_ORIGIN + '/api/icathos/sites';
  assert.equal(officeTarget(OFFICE, APP_ORIGIN, url, 'GET'), OFFICE + '/api/icathos/sites');
  for (const value of [url+'?',url+'?site=x',url+'/',url+'#x',APP_ORIGIN+'/api/icathos/%73ites',APP_ORIGIN+'/api/icathos/./sites',APP_ORIGIN+'/api/icathos/x/../sites']) assert.equal(officeTarget(OFFICE, APP_ORIGIN, value, 'GET'), null, value);
  for (const method of ['POST','HEAD','OPTIONS','PUT','get']) assert.equal(officeTarget(OFFICE, APP_ORIGIN, url, method), null);
});

// Terminals and hiring PR-D: the hiring read takes no query, like Sites; the terminal stream exactly one literal worker key
// (its full matrix and the callback: terminal-forward.test.ts and hiring-forward.test.ts).
test('the hiring GET is literal and query-free; the terminal stream takes exactly one literal worker key', () => {
  const hiring = APP_ORIGIN + '/api/icathos/hiring';
  assert.equal(officeTarget(OFFICE, APP_ORIGIN, hiring, 'GET'), OFFICE + '/api/icathos/hiring');
  for (const value of [hiring + '?', hiring + '?floor=x', hiring + '/', hiring + '#x', APP_ORIGIN + '/api/icathos/%68iring', APP_ORIGIN + '/api/icathos/./hiring']) {
    assert.equal(officeTarget(OFFICE, APP_ORIGIN, value, 'GET'), null, value);
  }
  const terminal = APP_ORIGIN + '/api/icathos/terminal';
  assert.equal(officeTarget(OFFICE, APP_ORIGIN, terminal + '?worker=w1', 'GET'), OFFICE + '/api/icathos/terminal?worker=w1');
  for (const value of [terminal, terminal + '?', terminal + '?worker=', terminal + '?worker=%77', terminal + '?worker=w1&x=1', terminal + '?x=1&worker=w1', terminal + '?worker=w1#x', APP_ORIGIN + '/api/icathos/%74erminal?worker=w1']) {
    assert.equal(officeTarget(OFFICE, APP_ORIGIN, value, 'GET'), null, value);
  }
  for (const method of ['POST', 'HEAD', 'get']) {
    assert.equal(officeTarget(OFFICE, APP_ORIGIN, hiring, method), null, method);
    assert.equal(officeTarget(OFFICE, APP_ORIGIN, terminal + '?worker=w1', method), null, method);
  }
});
