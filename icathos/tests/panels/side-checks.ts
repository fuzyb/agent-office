// Browser checks for the side panels (rundown, districts, unit card, chat bar, team channel), run by
// shots.ts against the preview build. Each check reads the real DOM.
import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';

type Check = (ok: boolean, what: string) => void;
type Open = (page: Page, query?: string) => Promise<void>;

// String scripts, so no bundler helper names reach the page.
const READ_SIDE = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (s) => (q(s) ? q(s).innerText.replace(/\\s+/g, ' ').trim() : null);
  const btn = (a) => {
    const b = q('.icp-unit [data-action="' + a + '"]');
    const why = b.getAttribute('aria-describedby');
    return { text: b.textContent, disabled: b.getAttribute('aria-disabled'), title: b.title, why: why ? document.getElementById(why).textContent : null };
  };
  const card = q('.icp-unit');
  return {
    rundown: t('.icp-rundown'),
    districts: [...document.querySelectorAll('.icp-district-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
    card: {
      state: card.dataset.state ?? null,
      name: t('.icp-unit-name'),
      sub: t('.icp-unit .icp-sub'),
      pill: t('.icp-pill'),
      pillTitle: q('.icp-pill').title,
      task: t('.icp-task'),
      steps: t('.icp-unit .icp-row-sub'),
      meter: q('.icp-unit-bar').getAttribute('aria-valuenow'),
      term: t('.icp-term'),
      usage: t('.icp-unit-usage'),
      blocker: q('.icp-blocker').hidden ? null : t('.icp-blocker'),
      talk: btn('talk'), assign: btn('assign'), pause: btn('pause'), home: btn('home'),
      status: t('.icp-cmd-status'),
    },
    chat: {
      targets: [...document.querySelectorAll('.icp-target')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '') + (b.getAttribute('aria-disabled') === 'true' ? ' [unavailable]' : '')),
      placeholder: q('.icp-input').placeholder,
      value: q('.icp-input').value,
      send: q('.icp-send').getAttribute('aria-disabled'),
      status: t('.icp-chat-status'),
    },
    channel: t('.icp-channel'),
    overlayText: q('.icp-overlay').innerText,
  };
})()`;

const RECTS = `(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
  return { top: r('.icp-topbar'), left: r('.icp-left'), unit: r('.icp-unit'), chat: r('.icp-chat'), channel: r('.icp-channel'), vw: innerWidth, vh: innerHeight };
})()`;

export interface SideRead {
  rundown: string;
  districts: string[];
  card: Record<string, unknown> & {
    state: string | null; name: string; pill: string; task: string; steps: string; term: string; usage: string; blocker: string | null; status: string | null; meter: string | null;
    talk: { disabled: string | null }; assign: { disabled: string | null; why: string | null }; pause: { disabled: string | null; why: string | null; title: string }; home: { text: string; disabled: string | null; why: string | null };
  };
  chat: { targets: string[]; placeholder: string; value: string; send: string | null; status: string | null };
  channel: string;
  overlayText: string;
}

export const readSide = (page: Page) => page.evaluate(READ_SIDE) as Promise<SideRead>;

interface Rect { top: number; bottom: number; left: number; right: number }
const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export async function sideChecks(browser: Browser, open: Open, out: string, check: Check, results: Record<string, unknown>): Promise<void> {
  // 1. The default view (Builder 2 selected, as in the mockup).
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    const s = await readSide(page);
    results.side = s;
    check(s.rundown === 'Morning rundown As of 12:30 PM · counted from the snapshot 0 shipped today 3 in progress 0 blocked 1 need you Needs you: Needs your OK on a package (Codex Chief).', `rundown: ${s.rundown}`);
    check(JSON.stringify(s.districts) === JSON.stringify(['Icathos 0% 0 of 5 tasks done', 'Galexii 0% 0 of 1 task done']), `districts: ${JSON.stringify(s.districts)}`);
    const c = s.card;
    check(c.name === 'Builder 2' && c.sub === 'Builder · Claude' && c.pill === 'Working' && c.state === 'working', `card head: ${c.name} / ${c.pill}`);
    check(c.task === 'World scene: citadel tiles and ruins' && c.steps === '3 of 5 steps done · Lighting 60%' && c.meter === '60', `card task: ${c.task} / ${c.steps} / ${c.meter}`);
    check(c.term === '> Ruins pass done, lighting next', `card term: ${c.term}`);
    check(c.usage === 'Claude, all workers: session 34% · weekly 16% · today 5%', `card usage: ${c.usage}`);
    check(c.talk.disabled === null, 'Talk is available');
    check(c.assign.disabled === 'true' && c.assign.why === 'Assign comes with the Task board.', `Assign unavailable with its reason (${c.assign.why})`);
    check(c.pause.disabled === 'true' && c.pause.why === 'Pause comes later' && c.pause.title === 'Pause comes later', `Pause disabled: "Pause comes later" (${c.pause.why})`);
    check(c.home.disabled === null && c.home.text === 'Send home', 'Send home is available (command channel present)');
    check(JSON.stringify(s.chat.targets) === JSON.stringify(['Chief', 'Builder 2 [on]', 'District [unavailable]']), `chat targets: ${JSON.stringify(s.chat.targets)}`);
    check(s.chat.placeholder === 'Message Builder 2…', `chat placeholder: ${s.chat.placeholder}`);
    check(/^TEAM CHANNEL Direct messages aren't in the API yet/.test(s.channel) && !/Galexii R1/.test(s.channel), `channel: ${s.channel}`);
    check(!/paus/i.test(s.overlayText.replace(/Pause comes later|\bPause\b/g, '')), 'no "paused" state anywhere on the panels');
    check(/FIXTURE: sample data, not live workers/.test(s.overlayText), 'the fixture label is on screen');

    // Nothing overlaps at the small size.
    const r = (await page.evaluate(RECTS)) as Record<string, Rect> & { vw: number; vh: number };
    results.rects1366 = r;
    check(!overlaps(r.left, r.chat) && !overlaps(r.unit, r.chat) && !overlaps(r.unit, r.channel) && !overlaps(r.left, r.unit) && r.left.top >= r.top.bottom && r.unit.top >= r.top.bottom, 'no panels overlap at 1366×768');
    check(r.chat.bottom <= r.vh && r.unit.bottom <= r.vh && r.left.bottom <= r.vh, 'every panel is inside the window at 1366×768');

    // 2. Chat: type, press Enter, the refusal is shown and the text kept; the command was the contract's talk.
    await page.click('.icp-input');
    await page.keyboard.type('Status on the lighting pass?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (document.querySelector('.icp-chat-status') as HTMLElement).textContent !== '');
    const afterTalk = await readSide(page);
    const sent = (await page.evaluate('window.__icathosPanels.sent()')) as unknown[];
    check(afterTalk.chat.status === 'Not sent: this is the fixture preview, which has no backend; nothing was sent.', `chat refusal shown: ${afterTalk.chat.status}`);
    check(afterTalk.chat.value === 'Status on the lighting pass?', 'a refused message stays in the box');
    check(JSON.stringify(sent) === JSON.stringify([{ type: 'worker.talk', workerId: 'fx-builder', text: 'Status on the lighting pass?' }]), `talk command: ${JSON.stringify(sent)}`);
    await page.screenshot({ path: resolve(out, 'panels-main-1366x768-chat-refused.png') });

    // 3. Pause does nothing; Send home asks to confirm, then shows the refusal.
    await page.click('.icp-unit [data-action="pause"]', { force: true }); // aria-disabled: a real click must do nothing
    await page.click('.icp-unit [data-action="home"]');
    const confirm = await readSide(page);
    check(confirm.card.home.text === 'Confirm' && /Press Confirm to send Builder 2 home/.test(confirm.card.status ?? ''), 'Send home asks to confirm');
    await page.click('.icp-unit [data-action="home"]');
    await page.waitForFunction(() => /Not sent/.test((document.querySelector('.icp-cmd-status') as HTMLElement).textContent ?? ''));
    const homed = await readSide(page);
    const sent2 = (await page.evaluate('window.__icathosPanels.sent()')) as { type: string }[];
    check(sent2.map((c) => c.type).join(',') === 'worker.talk,worker.send-home', `pause sent nothing; send-home sent once (${sent2.map((c) => c.type)})`);
    check(homed.card.home.text === 'Send home', 'Send home resets after the result');

    // 4. Talk aims the chat at the unit and focuses the box.
    await page.click('.icp-target[data-target="chief"]');
    await page.click('.icp-unit [data-action="talk"]');
    const focused = await page.evaluate(() => document.activeElement?.className);
    const talkAim = await readSide(page);
    check(focused === 'icp-input' && talkAim.chat.targets[1] === 'Builder 2 [on]', `Talk focuses the chat on the unit (${focused})`);
    await page.close();
  }

  // 5. Other units: needs you with its blocker; a Codex unit's unknown usage; a paused unit is "State unavailable".
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=fx-codex-chief');
    const s = await readSide(page);
    check(s.card.pill === 'Needs you' && s.card.blocker === 'Needs your OK on a package', `needs-you card: ${s.card.pill} / ${s.card.blocker}`);
    check(s.card.usage === 'Codex, all workers: session unknown · weekly unknown · today unknown', `codex usage on the card: ${s.card.usage}`);
    await page.screenshot({ path: resolve(out, 'panels-main-1366x768-needs-you.png') });
    await page.evaluate("window.__icathosPanels.select('fx-paused')");
    const p = await readSide(page);
    check(p.card.pill === 'State unavailable' && p.card.state === 'unavailable', `paused unit reads "State unavailable" (${p.card.pill})`);
    check(!/paus/i.test(p.overlayText.replace(/Pause comes later|\bPause\b/g, '')), `"paused" hidden on a paused unit's card: ${p.card.term}`);
    check(p.card.task === 'No task linked' && p.card.steps === 'No progress reported', 'no task and no progress said plainly');
    const width = await page.evaluate(() => (document.querySelector('.icp-unit-bar .icp-bar-fill') as HTMLElement).getBoundingClientRect().width);
    check(width === 0, `switching units jumps the bar to the new unit's progress, no slide from the last one (${width}px)`);
    await page.screenshot({ path: resolve(out, 'panels-main-1366x768-state-unavailable.png') });
    await page.close();
  }

  // 6. No command channel: Talk still aims the chat, but Send and Send home say why they can't.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'commands=none');
    const s = await readSide(page);
    const why = 'Not connected to a backend yet, so commands cannot be sent.';
    check(s.card.home.disabled === 'true' && s.card.home.why === why, 'Send home unavailable without a channel');
    check(s.chat.send === 'true', 'Send unavailable without a channel');
    await page.close();
  }

  // 7. Nothing selected.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=none');
    const empty = await page.evaluate(() => (document.querySelector('.icp-empty') as HTMLElement).hidden);
    const targets = (await readSide(page)).chat.targets;
    check(empty === false, 'the card asks to pick a unit when none is selected');
    check(JSON.stringify(targets) === JSON.stringify(['Chief [on]', 'Unit [unavailable]', 'District [unavailable]']), `chat falls back to the Chief: ${JSON.stringify(targets)}`);
    await page.close();
  }
}
