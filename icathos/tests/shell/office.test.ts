// The shell's office access and sign-in window (shell/office.ts, owner 7329984854, option (a)), one test per rule:
//   1. ICATHOS_OFFICE_URL must be a loopback origin (127.0.0.1 or localhost); anything else is refused;
//   2. only GET /api/observer (with at most `resume`) and GET /api/whoami pass through: no other route or method;
//   3. the office session never reaches the app: no Set-Cookie in what the app gets, only Accept forwarded, and
//      nothing in the preload or IPC that could carry it;
//   4. nothing about the office access is logged, and nothing is written outside Electron's session store;
//   5. the scheme streams (`stream: true`), and the sign-in window is sandboxed, preload-free and held to /login.
import assert from 'node:assert/strict';
import { backendPidLine, redact } from '../../shell/lifecycle.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  OFFICE_ROUTES, appResponseHeaders, forwardedRequestHeaders, readRequestHeaders, officeConfig, officeTarget, signInNavigationAllowed, signInUrl, signInWebPreferences,
} from '../../shell/office.js';
import { APP_ORIGIN, SCHEME_PRIVILEGES } from '../../shell/security.js';

const shell = (f: string) => readFileSync(path.resolve(import.meta.dirname, '../../shell', f), 'utf8');
const OFFICE = 'http://127.0.0.1:4613';

test('1. the office must be on this machine: 127.0.0.1 or localhost, http(s), just an origin', () => {
  assert.deepEqual(officeConfig(undefined), { office: null, refused: null });
  assert.deepEqual(officeConfig(''), { office: null, refused: null });
  for (const [value, origin] of [
    ['http://127.0.0.1:4613', 'http://127.0.0.1:4613'],
    ['http://127.0.0.1:4613/', 'http://127.0.0.1:4613'],
    ['http://localhost:4600', 'http://localhost:4600'],
    ['https://localhost', 'https://localhost'],
  ]) assert.deepEqual(officeConfig(value), { office: origin }, value);
  for (const value of [
    'https://example.com',
    'http://10.0.0.5:4600',
    'http://192.168.1.20:4600',
    'http://127.0.0.2:4600',
    'http://[::1]:4600',
    'http://0.0.0.0:4600',
    'http://localhost.example.com:4600',
    'http://127.0.0.1.nip.io:4600',
    'http://user:pw@127.0.0.1:4600',
    'http://127.0.0.1:4600/office',
    'http://127.0.0.1:4600/?x=1',
    'http://127.0.0.1:4600/#x',
    'ftp://127.0.0.1',
    'file:///C:/office',
    'ws://127.0.0.1:4600',
    'not a url',
  ]) {
    const c = officeConfig(value);
    assert.equal(c.office, null, `refused: ${value}`);
    assert.ok(c.office === null && c.refused, `with a reason: ${value}`);
    assert.ok(c.office === null && !c.refused!.includes(value), 'the reason does not echo the value');
  }
});

test('2. only GET /api/observer (resume only) and GET /api/whoami pass through, from the app only', () => {
  assert.deepEqual(Object.keys(OFFICE_ROUTES).sort(), ['/api/icathos/hiring', '/api/icathos/sites', '/api/icathos/terminal', '/api/observer', '/api/whoami']);
  const t = (url: string, method = 'GET', office: string | null = OFFICE) => officeTarget(office, APP_ORIGIN, url, method);
  assert.equal(t('icathos://app/api/whoami'), `${OFFICE}/api/whoami`);
  assert.equal(t('icathos://app/api/observer'), `${OFFICE}/api/observer`);
  assert.equal(t('icathos://app/api/observer?resume=abc%3A12'), `${OFFICE}/api/observer?resume=abc%3A12`);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get']) {
    assert.equal(t('icathos://app/api/observer', method), null, method);
    assert.equal(t('icathos://app/api/whoami', method), null, method);
  }
  for (const url of [
    'icathos://app/api/login',
    'icathos://app/api/logout',
    'icathos://app/api/observer/',
    'icathos://app/api/observerx',
    'icathos://app/api/whoami/x',
    'icathos://app/api/whoami?next=1',
    'icathos://app/api/observer?resume=a%3A1&floor=x',
    'icathos://app/api/constructor',
    'icathos://app/api/__proto__',
    'icathos://app/ws',
    'icathos://app/hooks/claude',
    'icathos://app/',
    'icathos://evil/api/whoami',
    'icathos://user:pw@app/api/whoami',
    'https://app/api/whoami',
    'http://127.0.0.1:4613/api/whoami',
    'not a url',
  ]) assert.equal(t(url), null, url);
  assert.equal(t('icathos://app/api/whoami', 'GET', null), null, 'no office configured: nothing passes');
});

test('3. the office session never reaches the app: no Set-Cookie back, only Accept forward, nothing in preload or IPC', () => {
  const back = appResponseHeaders('text/event-stream; charset=utf-8');
  assert.deepEqual(Object.keys(back).sort(), ['cache-control', 'content-type', 'x-content-type-options']);
  assert.equal(back['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(appResponseHeaders(null)['content-type'], 'application/octet-stream');
  assert.deepEqual(forwardedRequestHeaders('text/event-stream'), { accept: 'text/event-stream' });
  assert.deepEqual(forwardedRequestHeaders(null), { accept: '*/*' });

  const handler = shell('app-protocol.ts');
  const main = shell('main.ts');
  // what the app gets from an office answer is built from appResponseHeaders only, never the answer's own headers
  // (the body is the office's own stream, wrapped only so the app's stopping ends the office read: terminal-forward.test.ts)
  assert.match(handler, /const answerBody = stop && answer\.body \? stopWhenCancelled\(answer\.body, stop\) : answer\.body;/);
  const handed = [...handler.matchAll(/new Response\(answerBody, \{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(handed.length, 1, 'one place hands an office answer to the app');
  assert.match(handed[0], /headers: appResponseHeaders\(answer\.headers\.get\('content-type'\)\)/);
  assert.doesNotMatch(handler, /answer\.headers(?!\.get\('content-type'\))/, 'no other header of the answer is read');
  assert.match(handler, /deps\.fetchOffice\(target, readRequestHeaders\(deps\.office!, target, request\.headers\.get\('accept'\), proof\), reading\.signal\)/, 'only the Accept header is forwarded (and for the terminal stream alone, the proof: terminal-forward.test.ts)');
  for (const target of [`${OFFICE}/api/observer`, `${OFFICE}/api/whoami`, `${OFFICE}/api/icathos/sites`, `${OFFICE}/api/icathos/hiring`]) {
    assert.deepEqual(readRequestHeaders(OFFICE, target, 'text/event-stream', 'placeholder-proof'), { accept: 'text/event-stream' }, target);
  }
  for (const src of [handler, main]) assert.doesNotMatch(src, /set-cookie|\.cookies\b|getCookie|document\.cookie/i, 'the shell never reads or moves a cookie itself');
  // main.ts's two office requests (the reads, and the one command route: command-forward.test.ts) pass on exactly
  // the handler's headers, with the session's own sign-in
  const fetches = [...main.matchAll(/ses\.fetch\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(fetches, ["url, { credentials: 'include', redirect: 'manual', headers, signal }", "url, { method: 'POST', credentials: 'include', redirect: 'manual', headers, body }"]);
  // the app's only door to the main process carries commands, nothing about the office or its session
  for (const f of ['preload.cts', 'ipc.ts']) assert.doesNotMatch(shell(f), /cookie|session|office|whoami|observer/i, f);
  assert.match(shell('preload.cts'), /exposeInMainWorld\('icathos', \{\s*command\(/);
});

test('4. nothing about the office access is logged, and nothing is written outside the session store', () => {
  assert.doesNotMatch(shell('office.ts'), /console\.|process\.std(out|err)/);
  const main = shell('main.ts');
  assertLifecycleOutput(main);
  assert.equal(backendPidLine(321), 'ICATHOS_BACKEND_PID 321');
  assert.equal(redact('password=synthetic-dummy'), 'password=[redacted]');
  assert.doesNotMatch(main, /\b(writeFile|appendFile|createWriteStream|writeFileSync|appendFileSync)\b/, 'main writes no files');
  assert.match(main, /stdio: launcherHome \? \['ignore', 'pipe', 'pipe'\] : \['ignore', 'inherit', 'inherit'\]/, 'launcher backend output never inherits lifecycle stdout');
  assert.match(main, /const officeLog = launcherHome \? createOfficeLog\(launcherHome\) : null/);
  assert.match(main, /for \(const stream of \[backend.stdout, backend.stderr\]\)/);
  assert.match(main, /stream\?\.on\('data', sink.write\)/, 'both backend streams pass through the redacting file sink');

});

test('5. the scheme streams; the sign-in window is sandboxed, has no preload, and stays on the office sign-in page', () => {
  assert.equal(SCHEME_PRIVILEGES.stream, true);
  const w = signInWebPreferences() as Record<string, unknown>;
  assert.equal(w.sandbox, true);
  assert.equal(w.contextIsolation, true);
  assert.equal(w.nodeIntegration, false);
  assert.equal(w.webviewTag, false);
  assert.equal('preload' in w, false, 'no preload: the office page can reach nothing of the shell');
  assert.equal(signInUrl(OFFICE), `${OFFICE}/login`);
  assert.equal(signInNavigationAllowed(OFFICE, `${OFFICE}/login`), true);
  assert.equal(signInNavigationAllowed(OFFICE, `${OFFICE}/login?next=%2F`), true);
  for (const url of [`${OFFICE}/`, `${OFFICE}/lite`, `${OFFICE}/api/login`, 'http://127.0.0.1:4600/login', 'https://example.com/login', 'icathos://app/index.html', `http://u:p@127.0.0.1:4613/login`, 'x']) {
    assert.equal(signInNavigationAllowed(OFFICE, url), false, url);
  }
  assert.equal(signInNavigationAllowed(null, `${OFFICE}/login`), false);
  // main.ts holds every window to these rules: the sign-in window to signInNavigationAllowed, the rest to the app
  assert.match(shell('main.ts'), /contents\.id === signInContentsId \? signInNavigationAllowed\(office, url\) : isAppUrl\(url\)/);
});

/** Remove exactly the permitted expressions, then reject every remaining stream/console access.
 * Replacing each expression only once makes even a duplicate lifecycle write fail. */
function assertLifecycleOutput(main: string): void {
  let remainder = main;
  const onlyOnce = (expression: string) => {
    assert.ok(remainder.includes(expression), `missing approved output expression: ${expression}`);
    remainder = remainder.replace(expression, '/* approved output */');
  };
  onlyOnce('process.stdout.write(`${pidLine}\\n`)');
  onlyOnce('process.stdout.write(`${line}\\n`)');
  // These diagnostics contain only a validated refusal/plan reason, fixed text, or an exit code.
  onlyOnce('console.error(`[icathos] office refused (${officeSetting.refused}), showing the fixture`)');
  onlyOnce('console.error(`[icathos] backend: ${plan.reason}`)');
  onlyOnce("console.error('[icathos] backend could not start')");
  onlyOnce('console.error(`[icathos] backend exited (${code})`)');
  // The backend's two streams are allowed only in the array feeding the redacting file sink.
  onlyOnce('for (const stream of [backend.stdout, backend.stderr])');
  assert.doesNotMatch(remainder, /\.\s*std(?:out|err)\b|\[\s*['"]std(?:out|err)['"]\s*\]|\bprocess\s*\[/, 'no other stdout/stderr access, including aliases or bracket access');
  assert.doesNotMatch(remainder, /\bconsole\b/, 'no other console access, including aliases and optional calls; diagnostics stay on stderr');
  assert.match(main, /const pidLine = backendPidLine\(backend\.pid\);\s*if \(pidLine\) process\.stdout\.write\(`\$\{pidLine\}\\n`\);/, 'ICATHOS_BACKEND_PID <pid> comes only from the validated formatter');
  assert.match(main, /const appReady = createAppReady\(\(line\) => void process\.stdout\.write\(`\$\{line\}\\n`\)\);/, 'ICATHOS_APP_READY comes only from the validated once-only handler');
}


test('the output guard rejects additional lifecycle writes, unsafe diagnostics and stream aliases', () => {
  const main = shell('main.ts');
  for (const extra of [
    "process.stdout.write('unexpected');",
    "process.stdout.write('ICATHOS_BACKEND_PID 321\\n');",
    "process.stderr.write('cookie=synthetic-dummy');",
    "process['stdout'].write('unexpected');",
    "const out = process.stdout; out.write('unexpected');",
    "console.log('unexpected');",
    "console?.log('unexpected');",
    "const logger = console; logger.log('unexpected');",
    "console.error('cookie=synthetic-dummy');",
  ]) assert.throws(() => assertLifecycleOutput(main + '\n' + extra), assert.AssertionError, extra);
  const pidWrite = main.match(/if \(pidLine\) (process\.stdout\.write[^\n]+)/)![1];
  assert.throws(() => assertLifecycleOutput(main + '\n' + pidWrite), assert.AssertionError, 'even an exact duplicate PID write is refused');
  assert.throws(() => assertLifecycleOutput(main.replace('console.error', 'console.log')), assert.AssertionError);
  assert.throws(() => assertLifecycleOutput(main.replace('backendPidLine(backend.pid)', "'cookie=synthetic-dummy'")), assert.AssertionError);
});
