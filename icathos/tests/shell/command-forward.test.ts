// The shell's one write (shell/office.ts, Sky fuzyb/ai-operations-hq#26 7340653569 and 7340781547): POST
// /api/icathos/command, forwarded to the loopback office with the shell's session, the office's Origin and this
// office run's desktop proof. One test per rule:
//   8. the route is decided on the literal URL: only the exact path, POST only, the app's JSON and x-icathos: 1;
//   9. the actual protocol callback: ZERO office requests for every other variant (path, method, headers, body,
//      size, type, no office); exactly one for an allowed command, with exactly the shell's headers and the body's text;
//  10. the answer reaches the app with only the allowlisted headers (never Set-Cookie); an unreachable office is 502;
//  11. where the desktop proof is read from, and what counts as one;
//  12. the cookie and the proof stay in the main process: not in the preload, IPC or the renderer, never logged.
// No session value or real key is used: the office is a stand-in, and the proof is a fixed placeholder string.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createAppHandler, type AppHandlerDeps } from '../../shell/app-protocol.js';
import {
  COMMAND_PATH, COMMAND_TYPES, DESKTOP_PROOF_FILE, DESKTOP_PROOF_HEADER, MAX_COMMAND_BODY, NO_OFFICE_COMMAND, commandBodyProblem, commandRequestHeaders,
  commandRoute, desktopProofFile, parseDesktopProof,
} from '../../shell/office.js';
import { APP_ORIGIN } from '../../shell/security.js';

const OFFICE = 'http://127.0.0.1:4613';
const URL_ = `${APP_ORIGIN}${COMMAND_PATH}`;
/** A placeholder in the proof's shape, not a key any office wrote. */
const PROOF = 'placeholder-proof-not-a-real-key_0123456789';
const PAUSE = JSON.stringify({ type: 'worker.pause', workerId: 'fx-builder' });
const shell = (f: string) => readFileSync(path.resolve(import.meta.dirname, '../../shell', f), 'utf8');

test('8. the route on the literal URL: the exact path, POST, the app\'s JSON and x-icathos: 1, else refused or not the route', () => {
  const r = (url: string, method = 'POST', ct: string | null = 'application/json', x: string | null = '1', office: string | null = OFFICE) => commandRoute(office, APP_ORIGIN, url, method, ct, x);
  assert.equal(COMMAND_PATH, '/api/icathos/command');
  assert.deepEqual(r(URL_), { kind: 'forward', url: `${OFFICE}/api/icathos/command` });
  assert.deepEqual(r(URL_, 'POST', 'application/json; charset=utf-8'), { kind: 'forward', url: `${OFFICE}/api/icathos/command` });
  assert.deepEqual(r(URL_, 'POST', 'application/json', '1', null), { kind: 'no-office' });
  // not the route at all (falls through to the bundle, which has no such file)
  for (const url of [
    `${URL_}?`, `${URL_}?x=1`, `${URL_}#x`, `${URL_}/`, `${APP_ORIGIN}/api/icathos/Command`, `${APP_ORIGIN}/API/icathos/command`,
    `${APP_ORIGIN}/api/icathos/./command`, `${APP_ORIGIN}/api/icathos//command`, `${APP_ORIGIN}//api/icathos/command`, `${APP_ORIGIN}/api/icathos%2Fcommand`,
    `${APP_ORIGIN}/api/icathos/comman%64`, `${APP_ORIGIN}/api/icathos/x/../command`, `${APP_ORIGIN}/api/icathos/commands`, `${APP_ORIGIN}/api/icathos`,
    `${APP_ORIGIN}/api/observer`, `${APP_ORIGIN}/api/whoami`, `${APP_ORIGIN}/api/login`, `${APP_ORIGIN}/api/icathos/media/x`,
    'icathos://APP/api/icathos/command', 'icathos://app:80/api/icathos/command', 'icathos://user@app/api/icathos/command', 'icathos://app.evil/api/icathos/command',
    `${OFFICE}/api/icathos/command`, 'https://app/api/icathos/command', '',
  ]) assert.equal(r(url), null, url);
  // the route, refused here
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'post']) assert.deepEqual(r(URL_, method), { kind: 'refused', status: 405, error: 'POST only' }, method);
  for (const ct of [null, '', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/json-patch+json', 'application/jsonx', 'application/json; charset=latin1', 'text/json']) {
    assert.deepEqual(r(URL_, 'POST', ct), { kind: 'refused', status: 415, error: 'Send JSON' }, String(ct));
  }
  for (const x of [null, '', '0', 'true', '1 ', ' 1', '11', 'yes']) assert.deepEqual(r(URL_, 'POST', 'application/json', x), { kind: 'refused', status: 403, error: 'Forbidden' }, String(x));
  // the headers are checked even without an office (nothing is sent either way)
  assert.deepEqual(r(URL_, 'GET', 'application/json', '1', null), { kind: 'refused', status: 405, error: 'POST only' });
});

test('8b. the body: JSON, an object, and a type the app may send (the panels\', the tray\'s, app.update and the Sites panel\'s two)', () => {
  assert.deepEqual([...COMMAND_TYPES], ['talk.send', 'worker.talk', 'worker.pause', 'worker.resume', 'approval.merge', 'approval.ask-changes', 'approval.hold', 'approval.release', 'app.update', 'site.deploy', 'site.rollback', 'worker.hire', 'worker.send-home']);
  for (const ok of [PAUSE, '{"type":"worker.resume","workerId":"w"}', '{"type":"talk.send","target":{"kind":"worker","workerId":"w"},"text":"hi"}', '{"type":"worker.talk","workerId":"w","text":"hi"}', '{"type":"approval.merge","repo":"o/r","pr":1,"headSha":"abc","method":"squash","confirm":"1"}', '{"type":"approval.hold","approvalId":"a"}', '{"type":"approval.ask-changes","approvalId":"a","text":"t"}', '{"type":"approval.release","approvalId":"a"}', '{"type":"app.update","sha":"0123456789abcdef0123456789abcdef01234567","confirm":"0123456"}', '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}', '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}', '{"type":"worker.hire","floorId":"icathos","brief":"b"}', '{"type":"worker.send-home","workerId":"w"}']) {
    assert.equal(commandBodyProblem(ok), null, ok);
  }
  for (const bad of ['', 'x', 'null', '[]', '"worker.pause"', '1', '{}', '{"type":1}', '{"type":"approval.approve"}', '{"type":"approval.mergex"}', '{"type":"site.deployx"}', '{"type":"Site.Rollback"}', '{"type":"site.rollback "}', '{"type":"site.delete"}', '{"type":"site.*"}', '{"type":"APP.UPDATE"}', '{"type":"app.update "}', '{"type":"app.updatex"}', '{"type":"app.restart"}', '{"type":"worker.spawn","deskId":"d"}', '{"type":"worker.hire "}', '{"type":"Worker.Send-Home"}', '{"type":"worker.assign"}', '{"type":"WORKER.PAUSE"}', '{"type":"worker.pause "}', '[{"type":"worker.pause"}]']) {
    assert.notEqual(commandBodyProblem(bad), null, bad);
  }
});

/** A handler with stand-in office calls that record everything. */
function harness(office: string | null = OFFICE, proof: string | null = PROOF) {
  const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetched: string[] = [];
  let proofReads = 0;
  const deps: AppHandlerDeps = {
    office,
    appOrigin: APP_ORIGIN,
    rendererRoot: path.resolve('/srv/icathos/dist/renderer'),
    csp: "default-src 'self'",
    fetchOffice: async (url) => {
      fetched.push(url);
      return new Response('{}', { status: 200 });
    },
    postOffice: async (url, headers, body) => {
      posted.push({ url, headers, body });
      return new Response('{"ok":true,"delivered":[],"refused":[]}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'placeholder=not-a-session', 'x-office-own': '1' } });
    },
    desktopProof: async () => {
      proofReads++;
      return proof;
    },
    readFile: async () => {
      throw new Error('no such file');
    },
  };
  return { handler: createAppHandler(deps), posted, fetched, proofReads: () => proofReads };
}

const post = (url: string, body: string | Uint8Array | null, headers: Record<string, string> = { 'content-type': 'application/json', 'x-icathos': '1' }, method = 'POST') =>
  new Request(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? null : body });

test('9. the actual protocol callback: ZERO office requests for every other variant; one for an allowed command', async () => {
  const h = harness();
  const refused: [Request, number][] = [
    // other paths, as a browser would hand them over (canonical): not the route, so the bundle's 404
    [post(`${URL_}?x=1`, PAUSE), 404],
    [post(`${URL_}/`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/icathos/Command`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/icathos/commands`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/icathos`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/observer`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/whoami`, PAUSE), 404],
    [post(`${APP_ORIGIN}/api/login`, '{}'), 404],
    [post(`${APP_ORIGIN}/api/icathos/media/x`, PAUSE), 404],
    // the route with another method
    [post(URL_, null, { 'content-type': 'application/json', 'x-icathos': '1' }, 'GET'), 405],
    [post(URL_, PAUSE, { 'content-type': 'application/json', 'x-icathos': '1' }, 'PUT'), 405],
    [post(URL_, PAUSE, { 'content-type': 'application/json', 'x-icathos': '1' }, 'DELETE'), 405],
    [post(URL_, PAUSE, { 'content-type': 'application/json', 'x-icathos': '1' }, 'PATCH'), 405],
    // the app's headers
    [post(URL_, PAUSE, { 'x-icathos': '1' }), 415],
    [post(URL_, PAUSE, { 'content-type': 'text/plain', 'x-icathos': '1' }), 415],
    [post(URL_, PAUSE, { 'content-type': 'application/x-www-form-urlencoded', 'x-icathos': '1' }), 415],
    [post(URL_, PAUSE, { 'content-type': 'application/json' }), 403],
    [post(URL_, PAUSE, { 'content-type': 'application/json', 'x-icathos': '0' }), 403],
    // the body
    [post(URL_, 'x'.repeat(MAX_COMMAND_BODY + 1)), 413],
    [post(URL_, `{"type":"worker.pause","workerId":"w","pad":"${'x'.repeat(MAX_COMMAND_BODY)}"}`), 413],
    [post(URL_, new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])), 400],
    [post(URL_, ''), 400],
    [post(URL_, 'not json'), 400],
    [post(URL_, '[]'), 400],
    [post(URL_, 'null'), 400],
    [post(URL_, '{"type":"approval.approve","approvalId":"a"}'), 400],
    [post(URL_, '{"type":"site.rollbacks","siteId":"s","confirm":"s"}'), 400],
    [post(URL_, '{"type":"SITE.DEPLOY","siteId":"s","commit":"abcdef1","confirm":"s abcdef1"}'), 400],
    // site.deploy and site.rollback, but not as the route takes them: another method, the app's headers missing, a query, too large
    [post(URL_, '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}', { 'content-type': 'application/json', 'x-icathos': '1' }, 'PUT'), 405],
    [post(URL_, '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}', { 'content-type': 'application/json', 'x-icathos': '1' }, 'DELETE'), 405],
    [post(URL_, '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}', { 'content-type': 'text/plain', 'x-icathos': '1' }), 415],
    [post(URL_, '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}', { 'content-type': 'application/json' }), 403],
    [post(`${URL_}?x=1`, '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}'), 404],
    [post(`${URL_}/`, '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}'), 404],
    [post(URL_, `{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"c","confirm":"x","migrations":{"confirm":"y","password":"${'p'.repeat(MAX_COMMAND_BODY)}"}}`), 413],
    [post(URL_, '{"type":"app.updates","sha":"abcdef1","confirm":"abcdef1"}'), 400],
    [post(URL_, '{"type":"App.Update","sha":"abcdef1","confirm":"abcdef1"}'), 400],
    // app.update, but not as the route takes it: another method, the app's headers missing, too large
    [post(URL_, '{"type":"app.update","sha":"abcdef1","confirm":"abcdef1"}', { 'content-type': 'application/json', 'x-icathos': '1' }, 'PUT'), 405],
    [post(URL_, '{"type":"app.update","sha":"abcdef1","confirm":"abcdef1"}', { 'content-type': 'text/plain', 'x-icathos': '1' }), 415],
    [post(URL_, '{"type":"app.update","sha":"abcdef1","confirm":"abcdef1"}', { 'content-type': 'application/json' }), 403],
    [post(`${URL_}?x=1`, '{"type":"app.update","sha":"abcdef1","confirm":"abcdef1"}'), 404],
    [post(URL_, `{"type":"app.update","sha":"abcdef1","confirm":"abcdef1","pad":"${'x'.repeat(MAX_COMMAND_BODY)}"}`), 413],
    [post(URL_, '{"type":"worker.assign","workerId":"w","taskId":"t"}'), 400],
  ];
  for (const [req, status] of refused) {
    const label = `${req.method} ${req.url} (${req.headers.get('content-type')}, x-icathos ${req.headers.get('x-icathos')})`;
    const res = await h.handler(req);
    assert.equal(res.status, status, label);
    assert.equal(h.posted.length + h.fetched.length, 0, `${label}: no office request`);
  }
  assert.equal(h.proofReads(), 0, 'the desktop proof is read only for a command that will be sent');

  // no office configured: the shell answers in the route's refusal shape, and sends nothing
  const none = harness(null);
  const res = await none.handler(post(URL_, PAUSE));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: false, code: 'not-available', message: NO_OFFICE_COMMAND });
  assert.equal(none.posted.length + none.fetched.length + none.proofReads(), 0);

  // allowed: exactly one POST to exactly the office's route, with exactly the shell's headers and the body's text. The
  // app's own Cookie, Authorization and Origin are never passed on.
  for (const body of [PAUSE, '{"type":"talk.send","target":{"kind":"district","districtId":"icathos"},"text":"Stand-up at 2."}', '{"type":"approval.merge","repo":"fuzyb/agent-office","pr":101,"headSha":"abc1234","method":"squash","confirm":"101"}', '{"type":"app.update","sha":"0123456789abcdef0123456789abcdef01234567","confirm":"0123456"}', '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}', '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}', '{"type":"worker.hire","floorId":"icathos","brief":"b"}', '{"type":"worker.send-home","workerId":"w"}']) {
    const before = h.posted.length;
    const ok = await h.handler(post(URL_, body, { 'content-type': 'application/json; charset=utf-8', 'x-icathos': '1', cookie: 'placeholder=from-the-app', authorization: 'Bearer placeholder', origin: 'icathos://app', 'x-icathos-desktop-proof': 'from-the-app' }));
    assert.equal(ok.status, 200);
    assert.equal(h.posted.length, before + 1);
    assert.deepEqual(h.posted.at(-1), {
      url: `${OFFICE}/api/icathos/command`,
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE, [DESKTOP_PROOF_HEADER]: PROOF },
      body,
    });
  }
  assert.equal(h.fetched.length, 0, 'a command never goes through the read path');
  assert.equal(h.proofReads(), 8, 'the proof is read fresh for each command (the office writes a new one at every start)');

  // the proof can't be read: the command still goes, without the header (the office then refuses desktop-only commands)
  const noProof = harness(OFFICE, null);
  await noProof.handler(post(URL_, PAUSE));
  assert.deepEqual(noProof.posted[0].headers, { accept: 'application/json', 'content-type': 'application/json', 'x-icathos': '1', origin: OFFICE });
  assert.deepEqual(commandRequestHeaders(OFFICE, null), noProof.posted[0].headers);
});

test('10. the answer reaches the app with only the allowlisted headers (never Set-Cookie); an unreachable office is 502', async () => {
  const h = harness();
  const res = await h.handler(post(URL_, PAUSE));
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('x-office-own'), null);
  assert.deepEqual([...res.headers.keys()].sort(), ['cache-control', 'content-type', 'x-content-type-options']);
  assert.deepEqual(await res.json(), { ok: true, delivered: [], refused: [] });
  // the office's refusals reach the app as they are (status and body), for the panels to say in its own words
  const gate = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/x', csp: '', readFile: async () => assert.fail('read'), fetchOffice: async () => assert.fail('fetched'), desktopProof: async () => PROOF,
    postOffice: async () => new Response('{"ok":false,"code":"not-owner","message":"Only the owner can pause or resume workers."}', { status: 403, headers: { 'content-type': 'application/json' } }),
  });
  const refused = await gate(post(URL_, PAUSE));
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { ok: false, code: 'not-owner', message: 'Only the owner can pause or resume workers.' });
  const down = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/x', csp: '', readFile: async () => assert.fail('read'), fetchOffice: async () => assert.fail('fetched'), desktopProof: async () => PROOF,
    postOffice: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  const unreachable = await down(post(URL_, PAUSE));
  assert.equal(unreachable.status, 502);
  assert.equal(await unreachable.text(), 'The office is not reachable', 'no error detail (or proof) is echoed');
});

test('11. where the desktop proof is read from, and what counts as one', () => {
  const join = (...p: string[]) => path.posix.join(...p);
  const abs = (p: string) => path.posix.isAbsolute(p);
  assert.equal(DESKTOP_PROOF_FILE, 'desktop-proof.key');
  assert.equal(DESKTOP_PROOF_HEADER, 'x-icathos-desktop-proof');
  assert.equal(desktopProofFile({ ICATHOS_OFFICE_DATA_DIR: '/srv/office/.agent-office' }, '/home/u', join, abs), '/srv/office/.agent-office/desktop-proof.key');
  assert.equal(desktopProofFile({ ICATHOS_OFFICE_DATA_DIR: 'relative/dir' }, '/home/u', join, abs), null, 'a relative setting is refused');
  assert.equal(desktopProofFile({ AGENT_OFFICE_HOME: '/srv/ao' }, '/home/u', join, abs), '/srv/ao/.agent-office/desktop-proof.key', "the office's own home");
  assert.equal(desktopProofFile({ AGENT_OFFICE_HOME: 'rel' }, '/home/u', join, abs), '/home/u/agent-office/.agent-office/desktop-proof.key');
  assert.equal(desktopProofFile({}, '/home/u', join, abs), '/home/u/agent-office/.agent-office/desktop-proof.key', "the office's default");
  assert.equal(parseDesktopProof(`${PROOF}\n`), PROOF);
  for (const bad of ['', 'short', 'has space in it 0123456789', 'a'.repeat(257), 'line1\nline2-0123456789', 'semi;colon0123456789', 'é'.repeat(20)]) assert.equal(parseDesktopProof(bad), null, JSON.stringify(bad));
});

test('12. the cookie and the proof stay in the main process: not in the preload, IPC or the renderer, never logged', () => {
  const main = shell('main.ts');
  // main reads the proof in one function, hands it only to the protocol handler, and logs nothing about it
  assert.match(main, /async function readDesktopProof\(\): Promise<string \| null>/);
  assert.match(main, /desktopProof: readDesktopProof,/);
  const read = main.slice(main.indexOf('async function readDesktopProof'), main.indexOf('async function readDesktopProof') + 900);
  assert.doesNotMatch(read, /console\.|process\.std/, 'nothing about the proof is logged');
  assert.equal((main.match(/readDesktopProof/g) ?? []).length, 2, 'defined once, used once (by the protocol handler)');
  // the one POST: the session's sign-in, manual redirects, exactly the handler's headers and body
  const fetches = [...main.matchAll(/ses\.fetch\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(fetches, ["url, { credentials: 'include', redirect: 'manual', headers, signal }", "url, { method: 'POST', credentials: 'include', redirect: 'manual', headers, body }"]);
  // the renderer's only door (preload, IPC) carries nothing about the office, its session or the proof
  for (const f of ['preload.cts', 'ipc.ts']) assert.doesNotMatch(shell(f), /cookie|session|office|proof|desktop-proof|icathos\/command/i, f);
  // and no renderer code (scene, panels, the API) knows the proof's header or file
  const roots = ['../../scene', '../../panels', '../../api', '../../board'].map((r) => path.resolve(import.meta.dirname, r));
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      if (n === 'node_modules' || n === 'dist') continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|js|html)$/.test(n)) files.push(p);
    }
  };
  for (const r of roots) walk(r);
  assert.ok(files.length > 50, `walked the renderer code (${files.length} files)`);
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /desktop-proof|desktopProof/i, path.relative(process.cwd(), f));
  // office.ts and app-protocol.ts log nothing
  for (const f of ['office.ts', 'app-protocol.ts']) assert.doesNotMatch(shell(f), /console\.|process\.std(out|err)/, f);
});

test('15. a site.deploy\'s database password travels only in the body: forwarded byte for byte, never echoed, logged or kept', async () => {
  const PASSWORD = 'placeholder-not-a-password';
  const h = harness();
  const body = '{"type":"site.deploy","siteId":"galexii","scope":"all","commit":"0123456789abcdef0123456789abcdef01234567","confirm":"galexii 0123456","migrations":{"confirm":"apply 1 migration","password":"placeholder-not-a-password"}}';
  const ok = await h.handler(post(URL_, body));
  assert.equal(ok.status, 200);
  assert.equal(h.posted.length, 1);
  assert.equal(h.posted[0].body, body, 'the exact text, password included, to the office only');
  assert.ok(!Object.values(h.posted[0].headers).some((v) => v.includes(PASSWORD)), 'never in a header');
  assert.ok(!h.posted[0].url.includes(PASSWORD), 'never in the URL');
  // the shell's own refusals never echo the body
  for (const [req, status] of [
    [post(URL_, body.replace('"site.deploy"', '"site.deployx"')), 400],
    [post(URL_, body, { 'content-type': 'text/plain', 'x-icathos': '1' }), 415],
    [post(URL_, body.replace(PASSWORD, PASSWORD + 'x'.repeat(MAX_COMMAND_BODY))), 413],
  ] as [Request, number][]) {
    const res = await h.handler(req);
    assert.equal(res.status, status);
    assert.ok(!(await res.text()).includes(PASSWORD), `${status}: the answer doesn't echo the password`);
  }
  assert.equal(h.posted.length, 1, 'nothing more was sent');
  // the shell keeps nothing: no console, no storage, no file write in the code that handles the body
  for (const f of ['office.ts', 'app-protocol.ts']) {
    const src = shell(f);
    assert.doesNotMatch(src, /console\.|process\.std(out|err)|localStorage|sessionStorage|writeFile|appendFile|createWriteStream/, f);
  }
});

test('16. until the rollback wiring lands, the office answers site.rollback "not built yet": the shell passes that on as it is', async () => {
  const notBuilt = { ok: false, code: 'not-available', message: 'Roll back is not built yet: the rollback wiring comes in its own change. Nothing was rolled back.' };
  const office = createAppHandler({
    office: OFFICE, appOrigin: APP_ORIGIN, rendererRoot: '/x', csp: '', readFile: async () => assert.fail('read'), fetchOffice: async () => assert.fail('fetched'), desktopProof: async () => PROOF,
    postOffice: async (_url, _headers, body) => {
      assert.equal(body, '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}');
      return new Response(JSON.stringify(notBuilt), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const res = await office(post(URL_, '{"type":"site.rollback","siteId":"galexii","confirm":"galexii"}'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), notBuilt, 'the office\'s own words, unchanged');
});
