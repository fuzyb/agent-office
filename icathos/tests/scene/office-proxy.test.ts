// The renderer's dev/preview proxy to an office (scene/office-proxy.ts): loopback offices only, refused at start-up
// otherwise; exactly GET /api/observer (optionally ?resume=) and GET /api/whoami, matched on the raw URL; nothing
// else. The browser test (live-page.test.ts) checks that refused requests never reach the office at all.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfigFromFile } from 'vite';
import { OFFICE_PROXY_ROUTES, officeProxy, officeProxyAllows, officeProxyOrigin } from '../../scene/office-proxy.js';

const CONFIG = resolve(import.meta.dirname, '../../scene/vite.config.ts');

test('the office must be on this machine: 127.0.0.1, localhost or ::1, http(s), just an origin', () => {
  assert.equal(officeProxyOrigin(undefined), null);
  assert.equal(officeProxyOrigin(''), null);
  for (const [value, origin] of [
    ['http://127.0.0.1:4613', 'http://127.0.0.1:4613'],
    ['http://127.0.0.1:4613/', 'http://127.0.0.1:4613'],
    ['http://localhost:4600', 'http://localhost:4600'],
    ['http://[::1]:4600', 'http://[::1]:4600'],
    ['https://localhost', 'https://localhost'],
  ]) assert.equal(officeProxyOrigin(value), origin, value);
  for (const value of [
    'https://example.invalid',
    'http://10.0.0.5:4600',
    'http://192.168.1.20:4600',
    'http://127.0.0.2:4600',
    'http://0.0.0.0:4600',
    'http://localhost.example.com:4600',
    'http://127.0.0.1.nip.io:4600',
    'http://user:pw@127.0.0.1:4600',
    'http://127.0.0.1:4600/office',
    'http://127.0.0.1:4600/?x=1',
    'http://127.0.0.1:4600/#x',
    'ftp://127.0.0.1',
    'ws://127.0.0.1:4600',
    'not a url',
  ]) assert.throws(() => officeProxyOrigin(value), /ICATHOS_OFFICE must/, value);
});

test('exactly GET /api/whoami and GET /api/observer (optionally ?resume=): no prefix, suffix, other query or method', () => {
  for (const url of ['/api/whoami', '/api/observer', '/api/observer?resume=abc%3A12', '/api/observer?resume=stub-epoch:4']) {
    assert.equal(officeProxyAllows('GET', url), true, url);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'get', undefined]) {
    assert.equal(officeProxyAllows(method, '/api/observer'), false, String(method));
    assert.equal(officeProxyAllows(method, '/api/whoami'), false, String(method));
  }
  for (const url of [
    '/api/observer/x',
    '/api/observerx',
    '/api/observer-extra',
    '/api/observer%2fextra',
    '/api/observer%2Fextra',
    '/api/whoami/..',
    '/api/whoami/extra',
    '/api/whoami?x=1',
    '/api/whoami/',
    '/api/observer/',
    '/api/observer?resume=a:1&floor=x',
    '/api/observer?floor=x',
    '/x/api/observer',
    '//api/observer',
    '/API/observer',
    '/api/login',
    '/api/logout',
    '/ws',
    '',
    undefined,
  ]) assert.equal(officeProxyAllows('GET', url), false, String(url));
});

test('the proxy table: the two anchored routes to the office, refusing (404, not forwarded) anything not allowed', () => {
  assert.equal(officeProxy(null), undefined, 'no office: no proxy at all');
  const table = officeProxy('http://127.0.0.1:4613')!;
  assert.deepEqual(Object.keys(table).sort(), [OFFICE_PROXY_ROUTES.observer, OFFICE_PROXY_ROUTES.whoami, OFFICE_PROXY_ROUTES.sites, OFFICE_PROXY_ROUTES.hiring].sort());
  for (const route of Object.values(table)) {
    assert.equal(route.target, 'http://127.0.0.1:4613');
    const bypass = route.bypass as (req: { method?: string; url?: string }) => unknown;
    assert.equal(bypass({ method: 'GET', url: '/api/whoami' }), undefined, 'forwarded');
    assert.equal(bypass({ method: 'POST', url: '/api/whoami' }), false, 'answered here, not forwarded');
    assert.equal(bypass({ method: 'GET', url: '/api/whoami/..' }), false);
  }
});

test('a remote ICATHOS_OFFICE is refused when the dev/preview config loads', async () => {
  const before = process.env.ICATHOS_OFFICE;
  try {
    process.env.ICATHOS_OFFICE = 'https://example.invalid';
    await assert.rejects(loadConfigFromFile({ command: 'serve', mode: 'development' }, CONFIG, undefined, 'silent'), /must be on this machine/);
    process.env.ICATHOS_OFFICE = 'http://127.0.0.1:4613';
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, CONFIG, undefined, 'silent');
    assert.ok(loaded?.config.server?.proxy, 'a loopback office gets the proxy');
    delete process.env.ICATHOS_OFFICE;
    const none = await loadConfigFromFile({ command: 'serve', mode: 'development' }, CONFIG, undefined, 'silent');
    assert.equal(none?.config.server?.proxy, undefined, 'no office: no proxy');
  } finally {
    if (before === undefined) delete process.env.ICATHOS_OFFICE;
    else process.env.ICATHOS_OFFICE = before;
  }
});


test('Sites proxy forwards exactly the approved GET and no selector', () => {
  assert.equal(officeProxyAllows('GET','/api/icathos/sites'),true);
  for(const path of ['/api/icathos/sites?','/api/icathos/sites?path=x','/api/icathos/sites/','/api/icathos/%73ites','/api/icathos/sites/x'])assert.equal(officeProxyAllows('GET',path),false,path);
  for(const method of ['POST','HEAD','OPTIONS','PUT'])assert.equal(officeProxyAllows(method,'/api/icathos/sites'),false);
});
