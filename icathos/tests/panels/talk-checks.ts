// Browser checks for live Talk (the chat bar's Send through fuzyb/agent-office#49's
// POST /api/icathos/command), run by shots.ts against the preview build.
//
// The preview has no office behind it, so in each check Playwright answers that one route on this page
// only, with the route's own answer shapes (runIcathosCommand in src/server/http/routes/icathos.ts):
// delivered; refused as busy, with a prompt open, or paused; rate-limited (429); a district partly
// delivered. Every request the page makes to it is captured and checked: POST, same origin, JSON,
// `x-icathos: 1`, exactly the talk.send fields. The unit card's Pause and Resume go the same way
// (the v1 worker.pause / worker.resume; the office's pause is fuzyb/agent-office#47). Inside the
// desktop shell (a page whose preload exposes `window.icathos`), which forwards that one route, Send, Pause
// and Resume are available too, and the shell's and the office's refusals are said in their own words.
// "Paused" is drawn only when the feed reports it (the
// preview's fixture driver stands in for the feed), never after a press.
import type { Browser, Page, Request } from 'playwright-core';
import type { Recorder } from './record.js';

type Check = (ok: boolean, what: string) => void;
type Open = (page: Page, query?: string) => Promise<void>;
type Shoot = (page: Page, name: string) => Promise<void>;

interface Answer {
  status: number;
  body: unknown;
  delayMs?: number;
}

const ROUTE = '**/api/icathos/command';
const MSG = 'Status on the lighting pass?';
const STATUS = "document.querySelector('.icp-chat-status').textContent";

/** Answer the command route on this page only, and record every request to it. */
async function answer(page: Page, answers: Answer[]): Promise<Request[]> {
  const seen: Request[] = [];
  let i = 0;
  await page.route(ROUTE, async (route) => {
    seen.push(route.request());
    const a = answers[Math.min(i++, answers.length - 1)];
    if (a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs));
    await route.fulfill({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
  });
  return seen;
}

async function say(page: Page, text: string): Promise<void> {
  await page.fill('.icp-input', text);
  await page.press('.icp-input', 'Enter');
}

async function settled(page: Page): Promise<string> {
  // Function predicates only: the page's CSP has no 'unsafe-eval', so string predicates can't be polled.
  await page.waitForFunction(() => !document.querySelector('.icp-chat')!.hasAttribute('data-sending') && (document.querySelector('.icp-chat-status')!.textContent ?? '') !== '');
  return (await page.evaluate(STATUS)) as string;
}

const value = (page: Page) => page.evaluate("document.querySelector('.icp-input').value") as Promise<string>;

/** The unit card's state as drawn: the pill, `data-state` and the paused note. */
const cardState = (page: Page) =>
  page.evaluate("(() => { const n = document.querySelector('.icp-state-note'); return { pill: document.querySelector('.icp-pill').textContent, state: document.querySelector('.icp-unit').dataset.state, note: n.hidden ? null : n.textContent, last: document.querySelector('.icp-last-text').textContent }; })()") as Promise<{ pill: string; state: string; note: string | null; last: string }>;

/** The feed reports a worker's state, as a `worker.updated` event would (the preview's fixture driver). */
const feedReports = (page: Page, id: string, state: string, source: string) => page.evaluate(`window.__icathosPanels.setWorkerState(${JSON.stringify(id)}, ${JSON.stringify(state)}, ${JSON.stringify(source)})`);

export async function talkChecks(browser: Browser, open: Open, shoot: Shoot, record: (page: Page) => Recorder, out: (name: string) => string, check: Check, results: Record<string, unknown>): Promise<void> {
  // 1. Delivered: "Sending…" while the office answers (a second Enter sends nothing more), then
  //    "Sent to Builder 2", and the box clears. The request is exactly what the route accepts.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    const origin = new URL(page.url()).origin;
    const seen = await answer(page, [{ status: 200, body: { ok: true, delivered: ['fx-builder'], refused: [] }, delayMs: 700 }]);
    await say(page, MSG);
    await page.waitForFunction(() => document.querySelector('.icp-chat-status')!.textContent === 'Sending to Builder 2…');
    await page.press('.icp-input', 'Enter'); // while one is in flight: nothing more is sent
    await shoot(page, 'talk-sending-1366x768');
    const status = await settled(page);
    const r = seen[0];
    const headers = r ? await r.allHeaders() : {};
    results.talkRequest = { method: r?.method(), headers: { 'content-type': headers['content-type'], 'x-icathos': headers['x-icathos'], origin: headers.origin }, body: r?.postData() };
    check(seen.length === 1, `one request for one message, even with a second Enter while sending (${seen.length})`);
    check(r?.method() === 'POST' && new URL(r.url()).pathname === '/api/icathos/command' && new URL(r.url()).origin === origin, `POST to this origin's /api/icathos/command (${r?.url()})`);
    check(headers['content-type'] === 'application/json' && headers['x-icathos'] === '1' && headers.origin === origin, `JSON, x-icathos: 1, and this page's own Origin (${JSON.stringify(results.talkRequest)})`);
    check(r?.postData() === JSON.stringify({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: MSG }), `exactly the talk.send fields (${r?.postData()})`);
    check(status === 'Sent to Builder 2. It answers when it next takes a turn.' && (await value(page)) === '', `delivered: said so, box cleared (${status})`);
    await shoot(page, 'talk-sent-1366x768');
    await page.close();
  }

  // 2. Refused by the server: busy (mid-turn), a prompt open in its terminal, paused. Each is said in the
  //    server's own words, and the text stays in the box.
  const refusals: [string, { workerId: string; code: string; message: string }][] = [
    ['busy', { workerId: 'fx-builder', code: 'busy', message: 'Builder 2 is mid-turn; the message was not sent.' }],
    ['prompt', { workerId: 'fx-builder', code: 'busy', message: 'Builder 2 is waiting on an answer in its terminal; answer there first. The message was not sent.' }],
    ['paused', { workerId: 'fx-builder', code: 'invalid-transition', message: 'Builder 2 is paused; resume it first.' }],
  ];
  for (const [name, refusal] of refusals) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    await answer(page, [{ status: 200, body: { ok: true, delivered: [], refused: [refusal] } }]);
    await say(page, MSG);
    const status = await settled(page);
    check(status === `Not sent. ${refusal.message}` && (await value(page)) === MSG, `${name}: not sent, the server's reason, text kept (${status})`);
    if (name === 'busy') await shoot(page, 'talk-refused-busy-1366x768');
    await page.close();
  }

  // 3. Rate-limited (429), and the whole command refused (an unknown worker): not sent, said so, text kept.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    await answer(page, [
      { status: 429, body: { error: 'Too many commands; wait a minute' } },
      { status: 200, body: { ok: false, code: 'unknown-worker', message: 'No worker fx-builder.' } },
    ]);
    await say(page, MSG);
    const limited = await settled(page);
    check(limited === 'Not sent: Too many messages in the last minute; wait a minute and try again.' && (await value(page)) === MSG, `rate-limited: said so, text kept (${limited})`);
    await page.evaluate("document.querySelector('.icp-chat-status').textContent = ''");
    await page.press('.icp-input', 'Enter');
    const unknown = await settled(page);
    check(unknown === 'Not sent: No worker fx-builder.' && (await value(page)) === MSG, `the command refused: said so, text kept (${unknown})`);
    await page.close();
  }

  // 4. A district: delivered to two units, refused by one; the request names the district.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    const seen = await answer(page, [{ status: 200, body: { ok: true, delivered: ['fx-builder', 'fx-designer'], refused: [{ workerId: 'fx-reviewer', code: 'busy', message: 'Reviewer H is mid-turn; the message was not sent.' }] } }]);
    await page.click('.icp-target[data-target="district"]');
    await say(page, 'Stand-up at 2.');
    const status = await settled(page);
    check(seen[0]?.postData() === JSON.stringify({ type: 'talk.send', target: { kind: 'district', districtId: 'icathos' }, text: 'Stand-up at 2.' }), `the district request (${seen[0]?.postData()})`);
    check(status === 'Sent to 2 units (Builder 2, Designer). They answer when each next takes a turn. Not sent to Reviewer H: Reviewer H is mid-turn; the message was not sent.', `district: who got it and who didn't (${status})`);
    await shoot(page, 'talk-district-1366x768');
    await page.close();
  }

  // 5. Inside the desktop shell (its preload exposes window.icathos): the shell forwards the command route
  //    (icathos/shell/office.ts), so Send, Pause and Resume are available with no desktop-app reason, the request
  //    is exactly the browser's, and the answers are said in their own words: the shell's own "not connected to an
  //    office" (when it has none), and the office's owner gate (403, fuzyb/agent-office#63).
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await page.addInitScript("window.icathos = { command: () => Promise.resolve({ ok: false }) };");
    await open(page);
    const origin = new URL(page.url()).origin;
    const noOffice = "This desktop app isn't connected to an office (ICATHOS_OFFICE_URL isn't set), so nothing was sent.";
    const seen = await answer(page, [
      { status: 200, body: { ok: false, code: 'not-available', message: noOffice } },
      { status: 403, body: { ok: false, code: 'not-owner', message: 'Only the owner can pause or resume workers.' } },
    ]);
    const s = (await page.evaluate("(() => { const b = document.querySelector('.icp-send'); return { send: b.disabled, input: document.querySelector('.icp-input').disabled, title: b.title, why: document.querySelector('.icp-chat .icp-why').innerText.trim() }; })()")) as { send: boolean; input: boolean; title: string; why: string };
    const p = (await page.evaluate("(() => { const q = (a) => document.querySelector('.icp-unit [data-action=\"' + a + '\"]'); return { pause: q('pause').disabled, resume: q('resume').disabled, title: q('pause').title, why: document.querySelector('.icp-unit .icp-why').innerText.trim() }; })()")) as { pause: boolean; resume: boolean; title: string; why: string };
    check(!s.send && !s.input && s.title === '' && !/desktop app/i.test(s.why), `in the desktop app: Send and the box available, no desktop-app reason (${JSON.stringify(s)})`);
    check(!p.pause && !p.resume && p.title === '' && !/desktop app/i.test(p.why), `in the desktop app: Pause and Resume available, no desktop-app reason (${JSON.stringify(p)})`);
    await say(page, MSG);
    const talked = await settled(page);
    check(seen.length === 1 && seen[0].method() === 'POST' && new URL(seen[0].url()).origin === origin && new URL(seen[0].url()).pathname === '/api/icathos/command', `in the desktop app: one POST to this page's own /api/icathos/command (${seen.length})`);
    check(seen[0]?.postData() === JSON.stringify({ type: 'talk.send', target: { kind: 'worker', workerId: 'fx-builder' }, text: MSG }), `in the desktop app: exactly the talk.send fields (${seen[0]?.postData()})`);
    check(talked === `Not sent: ${noOffice}` && (await value(page)) === MSG, `the shell's "not connected" said as such, text kept (${talked})`);
    await shoot(page, 'talk-desktop-app-1366x768');
    await page.click('.icp-unit [data-action="pause"]');
    await page.waitForFunction(() => !document.querySelector('.icp-unit [aria-busy]') && /^Not paused/.test(document.querySelector('.icp-cmd-status')!.textContent ?? ''));
    const refused = await cardState(page);
    const cmdStatus = (await page.evaluate("document.querySelector('.icp-cmd-status').textContent")) as string;
    check(seen[1]?.postData() === JSON.stringify({ type: 'worker.pause', workerId: 'fx-builder' }), `in the desktop app: exactly worker.pause (${seen[1]?.postData()})`);
    check(cmdStatus === 'Not paused: Only the owner can pause or resume workers.' && refused.pill === 'Working', `the office's owner gate said in its own words, nothing drawn (${cmdStatus})`);
    await shoot(page, 'pause-desktop-app-refused-1366x768');
    await page.close();
  }

  // 5b. Pause and Resume in a browser: the request is exactly the route's; "Pausing…" while the office
  //     answers (another press sends nothing more); done, refused (already paused, not paused) and the
  //     rate limit, each said in the card's status line.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    const origin = new URL(page.url()).origin;
    const seen = await answer(page, [
      { status: 200, body: { ok: true, delivered: [], refused: [] }, delayMs: 700 },
      { status: 200, body: { ok: true, delivered: [], refused: [] } },
      { status: 200, body: { ok: false, code: 'invalid-transition', message: 'Builder 2 is not paused' } },
      { status: 200, body: { ok: false, code: 'invalid-transition', message: 'Builder 2 is already paused' } },
      { status: 429, body: { error: 'Too many commands; wait a minute' } },
    ]);
    const cmd = () => page.evaluate("document.querySelector('.icp-cmd-status').textContent") as Promise<string>;
    const settle = () => page.waitForFunction(() => !document.querySelector('.icp-unit [aria-busy]') && !/…$/.test(document.querySelector('.icp-cmd-status')!.textContent ?? ''));
    await page.click('.icp-unit [data-action="pause"]');
    await page.waitForFunction(() => document.querySelector('.icp-cmd-status')!.textContent === 'Pausing Builder 2…');
    await page.click('.icp-unit [data-action="pause"]');
    await page.click('.icp-unit [data-action="resume"]');
    await shoot(page, 'pause-pausing-1366x768');
    await settle();
    const paused = await cmd();
    const r = seen[0];
    const headers = r ? await r.allHeaders() : {};
    check(seen.length === 1, `one request for one Pause, even with more presses while it's out (${seen.length})`);
    check(r?.method() === 'POST' && new URL(r.url()).origin === origin && new URL(r.url()).pathname === '/api/icathos/command' && headers['content-type'] === 'application/json' && headers['x-icathos'] === '1', `Pause: POST, this origin, JSON, x-icathos: 1 (${r?.url()})`);
    check(r?.postData() === JSON.stringify({ type: 'worker.pause', workerId: 'fx-builder' }), `Pause: exactly worker.pause (${r?.postData()})`);
    check(paused === "Pause accepted for Builder 2: it takes no new turn until you resume it. A turn already running isn't interrupted.", `Pause accepted, said so (${paused})`);
    // "Paused" only from the feed: the press draws no paused look; Builder 2 is still mid-turn, as the feed says.
    const afterPress = await cardState(page);
    check(afterPress.pill === 'Working' && afterPress.state === 'working' && afterPress.note === null, `after the press, no "Paused" until the feed says so (${JSON.stringify(afterPress)})`);
    await shoot(page, 'pause-done-1366x768');
    // Its turn ends and the feed reports it paused (the live adapter: source `command`): now the card says so.
    await feedReports(page, 'fx-builder', 'paused', 'command');
    const fromFeed = await cardState(page);
    check(fromFeed.pill === 'Paused' && fromFeed.state === 'paused' && fromFeed.note === 'Paused by the owner: it takes no new turn until it is resumed.' && fromFeed.last === 'Ruins pass done, lighting next', `the feed's paused: the paused look, its note and its last message (${JSON.stringify(fromFeed)})`);
    await shoot(page, 'pause-from-feed-1366x768');
    await page.click('.icp-unit [data-action="resume"]');
    await settle();
    const resumed = await cmd();
    check(seen[1]?.postData() === JSON.stringify({ type: 'worker.resume', workerId: 'fx-builder' }), `Resume: exactly worker.resume (${seen[1]?.postData()})`);
    check(resumed === 'Resume accepted for Builder 2. Nothing is sent; it takes its next turn when someone talks to it.', `Resume accepted, said so (${resumed})`);
    // Resume's press doesn't clear it either: the card stays Paused until the feed reports otherwise.
    const stillPaused = await cardState(page);
    check(stillPaused.pill === 'Paused' && stillPaused.state === 'paused', `after Resume's press, still Paused until the feed says otherwise (${JSON.stringify(stillPaused)})`);
    await feedReports(page, 'fx-builder', 'done', 'hook');
    const back = await cardState(page);
    check(back.pill === 'Done' && back.state === 'done' && back.note === null, `the feed reports it done: the paused look is gone (${JSON.stringify(back)})`);
    await page.click('.icp-unit [data-action="resume"]');
    await settle();
    const notPaused = await cmd();
    check(notPaused === 'Not resumed: Builder 2 is not paused', `Resume refused, in the office's words (${notPaused})`);
    await page.click('.icp-unit [data-action="pause"]');
    await settle();
    const already = await cmd();
    check(already === 'Not paused: Builder 2 is already paused', `Pause refused, in the office's words (${already})`);
    await shoot(page, 'pause-refused-1366x768');
    await page.click('.icp-unit [data-action="pause"]');
    await settle();
    const limited = await cmd();
    check(limited === 'Not paused: Too many commands in the last minute; wait a minute and try again.', `Pause rate-limited, said so (${limited})`);
    await page.close();
  }

  // 6. A short recording (page frames only, through the guard): a message to Builder 2 is refused as
  //    mid-turn and stays in the box; sent again once the office takes it; then the district; then
  //    Builder 2 is paused and resumed from its card.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    await answer(page, [
      { status: 200, body: { ok: true, delivered: [], refused: [refusals[0][1]] }, delayMs: 500 },
      { status: 200, body: { ok: true, delivered: ['fx-builder'], refused: [] }, delayMs: 500 },
      { status: 200, body: { ok: true, delivered: ['fx-builder', 'fx-designer'], refused: [{ workerId: 'fx-reviewer', code: 'busy', message: 'Reviewer H is mid-turn; the message was not sent.' }] }, delayMs: 500 },
      { status: 200, body: { ok: true, delivered: [], refused: [] }, delayMs: 500 },
      { status: 200, body: { ok: true, delivered: [], refused: [] }, delayMs: 500 },
    ]);
    const rec = record(page);
    await rec.hold(800);
    await page.click('.icp-input');
    await page.keyboard.type(MSG, { delay: 20 });
    await rec.hold(300);
    await page.keyboard.press('Enter');
    await rec.hold(1800);
    await page.keyboard.press('Enter');
    await rec.hold(1800);
    await page.click('.icp-target[data-target="district"]');
    await rec.hold(600);
    await page.click('.icp-input');
    await page.keyboard.type('Stand-up at 2.', { delay: 20 });
    await rec.hold(300);
    await page.keyboard.press('Enter');
    await rec.hold(2400);
    const end = (await page.evaluate("document.querySelector('.icp-chat-status').textContent")) as string;
    check(end.startsWith('Sent to 2 units (Builder 2, Designer).'), `the recording shows the district send (${end})`);
    // Pause: accepted, but the card stays Working until the feed reports Builder 2 paused; then the paused
    // look. Resume: accepted, Paused until the feed reports it done.
    await page.click('.icp-unit [data-action="pause"]');
    await rec.hold(1800);
    await feedReports(page, 'fx-builder', 'paused', 'command');
    await rec.hold(1800);
    await page.click('.icp-unit [data-action="resume"]');
    await rec.hold(1800);
    await feedReports(page, 'fx-builder', 'done', 'hook');
    await rec.hold(1200);
    const last = (await page.evaluate("document.querySelector('.icp-cmd-status').textContent")) as string;
    check(last.startsWith('Resume accepted for Builder 2.') && (await cardState(page)).pill === 'Done', `the recording ends on Resume, then the feed's done (${last})`);
    results.talkRecordingFrames = await rec.save(browser, out('talk-recording.webm'));
    await page.close();
  }
}
