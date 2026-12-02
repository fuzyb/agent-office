// Browser checks for the side panels (rundown, districts, unit card, chat bar, team channel), run by
// shots.ts against the preview build. Each check reads the real DOM. The labels are the ones both
// Chiefs agreed for what the feed doesn't carry yet (panels/feed-labels.ts). Screenshots go through
// shots.ts's `shoot`, which is the recorder guard (capture-guard.ts): the app page only.
import type { Browser, Page } from 'playwright-core';

type Check = (ok: boolean, what: string) => void;
type Open = (page: Page, query?: string) => Promise<void>;
/** Saves a guarded, page-only screenshot named `<name>.png` in the output folder. */
type Shoot = (page: Page, name: string) => Promise<void>;

// String scripts, so no bundler helper names reach the page.
const READ_SIDE = `(() => {
  const q = (s) => document.querySelector(s);
  const t = (s) => (q(s) ? q(s).innerText.replace(/\\s+/g, ' ').trim() : null);
  const btn = (a) => {
    const b = q('.icp-unit [data-action="' + a + '"]');
    const why = b.getAttribute('aria-describedby');
    return { text: b.textContent, disabled: b.disabled, title: b.title, why: why ? document.getElementById(why).textContent : null };
  };
  const card = q('.icp-unit');
  const monospace = [...card.querySelectorAll('*')].some((e) => /mono|consolas|menlo|courier/i.test(getComputedStyle(e).fontFamily));
  return {
    rundown: t('.icp-rundown'),
    districts: [...document.querySelectorAll('.icp-district-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
    districtNotes: [...document.querySelectorAll('.icp-district-row')].map((r) => r.title),
    card: {
      state: card.dataset.state ?? null,
      name: t('.icp-unit-name'),
      sub: t('.icp-unit .icp-sub'),
      pill: t('.icp-pill'),
      pillTitle: q('.icp-pill').title,
      task: t('.icp-task'),
      steps: t('.icp-unit .icp-row-sub'),
      meter: q('.icp-unit-bar').getAttribute('aria-valuenow'),
      lastLabel: t('.icp-last-label'),
      last: t('.icp-last-text'),
      usageLabel: t('.icp-usage-label'),
      usage: t('.icp-unit-usage'),
      blocker: q('.icp-blocker').hidden ? null : t('.icp-blocker'),
      why: t('.icp-unit .icp-why'),
      monospace,
      talk: btn('talk'), assign: btn('assign'), pause: btn('pause'), home: btn('home'),
      status: t('.icp-cmd-status'),
    },
    chat: {
      targets: [...document.querySelectorAll('.icp-target')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? ' [on]' : '') + (b.disabled ? ' [disabled]' : '')),
      placeholder: q('.icp-input').placeholder,
      value: q('.icp-input').value,
      send: q('.icp-send').disabled,
      status: t('.icp-chat-status'),
      why: t('.icp-chat .icp-why'),
    },
    channel: t('.icp-channel'),
    overlayText: q('.icp-overlay').innerText,
  };
})()`;

const RECTS = `(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
  return { top: r('.icp-topbar'), left: r('.icp-left'), unit: r('.icp-unit'), chat: r('.icp-chat'), channel: r('.icp-channel'), vw: innerWidth, vh: innerHeight };
})()`;

interface Btn { text: string; disabled: boolean; title: string; why: string | null }

export interface SideRead {
  rundown: string;
  districts: string[];
  districtNotes: string[];
  card: {
    state: string | null; name: string; sub: string; pill: string; pillTitle: string; task: string; steps: string; meter: string | null;
    lastLabel: string; last: string; usageLabel: string; usage: string; blocker: string | null; why: string; monospace: boolean; status: string | null;
    talk: Btn; assign: Btn; pause: Btn; home: Btn;
  };
  chat: { targets: string[]; placeholder: string; value: string; send: boolean; status: string | null; why: string };
  channel: string;
  overlayText: string;
}

export const readSide = (page: Page) => page.evaluate(READ_SIDE) as Promise<SideRead>;

interface Rect { top: number; bottom: number; left: number; right: number }
const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export async function sideChecks(browser: Browser, open: Open, shoot: Shoot, check: Check, results: Record<string, unknown>): Promise<void> {
  // 1. The default view (Builder 2 selected, as in the mockup).
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    const s = await readSide(page);
    results.side = s;
    // The rundown (Stage 3): fuzyb/agent-office#40's composed morning rundown for the fixture, put into
    // words and nothing added: its counts, what needs you, each task with its progress, what shipped
    // (≈: approximate merge times), the usage left (unknown, never 100%), and its unknowns as written.
    check(
      s.rundown ===
        'Morning rundown Morning Evening From the feeds · 12:30 PM · since Mon 6:00 PM 2 shipped overnight 5 in progress 0 blocked 1 need you Nothing is blocked. NEEDS YOU Codex Chief: Needs your OK on a package IN PROGRESS Plan Icathos stage 2 desks 40% Claude Chief · 2 of 5 steps · Drafting handoffs World scene: citadel tiles and ruins 60% Builder 2 · 3 of 5 steps · Lighting Package approval 80% Codex Chief · 4 of 5 steps · Waiting on owner Review the scene skeleton PR 33% Reviewer H · 1 of 3 steps · Reading diff Unit card art pass 100% Designer · 4 of 4 steps SHIPPED OVERNIGHT PR #101 (example/fixture): Units walk to their stations · ≈10:10 PM PR #102 (example/fixture): Task board columns from live states · ≈8:40 AM USAGE LEFT Claude session: 66% left · resets 3:10 PM Claude weekly: 84% left · resets Fri 10:00 AM Codex session: unknown Codex weekly: unknown NOT KNOWN Some merge times are approximate (the last update of the pull request). Codex session usage: not reported. Codex weekly usage: not reported.',
      `rundown: ${s.rundown}`,
    );
    const bars = (await page.evaluate("[...document.querySelectorAll('.icp-rd-bar')].map((b) => b.getAttribute('aria-valuenow') + ' ' + b.getAttribute('aria-valuetext'))")) as string[];
    check(JSON.stringify(bars) === JSON.stringify(['40 2 of 5 steps · Drafting handoffs', '60 3 of 5 steps · Lighting', '80 4 of 5 steps · Waiting on owner', '33 1 of 3 steps · Reading diff', '100 4 of 4 steps']), `rundown progress bars: ${JSON.stringify(bars)}`);
    check(s.channel === 'TEAM CHANNEL Worker-to-worker messages are not in the feed yet.', `channel: ${s.channel}`);
    // District bars are "tasks done / total", never milestone progress.
    check(JSON.stringify(s.districts) === JSON.stringify(['Icathos 0 / 5 tasks done / total', 'Galexii 0 / 1 tasks done / total']), `districts: ${JSON.stringify(s.districts)}`);
    check(!/milestone/i.test(s.overlayText), 'no "milestone" anywhere on screen');
    // The district names are ids: the rows' tooltips say their names and milestones aren't in the feed yet.
    check(
      JSON.stringify(s.districtNotes) ===
        JSON.stringify([
          'district "icathos": its name and milestone are not in the feed yet, so this is its id',
          'district "galexii": its name and milestone are not in the feed yet, so this is its id',
        ]),
      `district rows say their names aren't in the feed: ${JSON.stringify(s.districtNotes)}`,
    );
    const c = s.card;
    check(c.name === 'Builder 2' && c.sub === 'Builder · Claude' && c.pill === 'Working' && c.state === 'working', `card head: ${c.name} / ${c.pill}`);
    check(c.task === 'World scene: citadel tiles and ruins' && c.steps === '3 of 5 steps done · Lighting 60%' && c.meter === '60', `card task: ${c.task} / ${c.steps} / ${c.meter}`);
    // The last message: the worker's words, its age unknown, and no raw log output on the card.
    check(c.lastLabel === 'LAST MESSAGE · age unknown' && c.last === 'Ruins pass done, lighting next', `last message: ${c.lastLabel} / ${c.last}`);
    check(!c.monospace && !/^>/.test(c.last), 'no raw log output on the card (no monospace, no prompt marks)');
    // Usage: the provider's, shared by all its workers; never "this worker's usage".
    check(c.usageLabel === 'PROVIDER USAGE, SHARED BY ALL CLAUDE WORKERS' && c.usage === 'session 34% · weekly 16% · today 5%', `card usage: ${c.usageLabel} / ${c.usage}`);
    check(!/this worker'?s usage/i.test(s.overlayText), 'never "this worker\'s usage"');
    // Commands known to be unavailable are disabled, with their reason shown.
    check(c.talk.disabled === false, 'Talk is available');
    check(c.assign.disabled === true && c.assign.why === 'Assign comes with the Task board.', `Assign disabled with its reason (${c.assign.why})`);
    check(c.pause.disabled === true && c.pause.why === 'Pause comes later' && c.pause.title === 'Pause comes later', `Pause disabled: "Pause comes later" (${c.pause.why})`);
    check(c.why === 'Assign comes with the Task board. Pause comes later', `the reasons are shown as text under the buttons: ${c.why}`);
    check(c.home.disabled === false && c.home.text === 'Send home', 'Send home is available (command channel present)');
    check(JSON.stringify(s.chat.targets) === JSON.stringify(['Chief', 'Builder 2 [on]', 'District [disabled]']), `chat targets: ${JSON.stringify(s.chat.targets)}`);
    check(s.chat.why === "Talking to a whole district isn't in the API yet.", `the chat bar shows why District is disabled: ${s.chat.why}`);
    check(s.chat.placeholder === 'Message Builder 2…', `chat placeholder: ${s.chat.placeholder}`);
    // The mockup's Task board tab is there, disabled with its reason, until the board screen exists.
    const tab = (await page.evaluate("(() => { const b = document.querySelector('.icp-board-tab'); return { text: b.textContent, disabled: b.disabled, title: b.title }; })()")) as { text: string; disabled: boolean; title: string };
    check(tab.text === 'Task board' && tab.disabled && /Task board screen comes in the next panels PR/.test(tab.title), `Task board tab disabled with its reason (${JSON.stringify(tab)})`);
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
    await shoot(page, 'panels-main-1366x768-chat-refused');

    // 3. Disabled commands can't be clicked: forced clicks on Pause, Assign and District do nothing.
    //    Send home asks to confirm, then shows the refusal.
    await page.click('.icp-unit [data-action="pause"]', { force: true });
    await page.click('.icp-unit [data-action="assign"]', { force: true });
    await page.click('.icp-target[data-target="district"]', { force: true });
    const stillUnit = (await readSide(page)).chat.targets[1];
    check(stillUnit === 'Builder 2 [on]', `a forced click on the disabled District target changes nothing (${stillUnit})`);
    await page.click('.icp-unit [data-action="home"]');
    const confirm = await readSide(page);
    check(confirm.card.home.text === 'Confirm' && /Press Confirm to send Builder 2 home/.test(confirm.card.status ?? ''), 'Send home asks to confirm');
    await page.click('.icp-unit [data-action="home"]');
    await page.waitForFunction(() => /Not sent/.test((document.querySelector('.icp-cmd-status') as HTMLElement).textContent ?? ''));
    const homed = await readSide(page);
    const sent2 = (await page.evaluate('window.__icathosPanels.sent()')) as { type: string }[];
    check(sent2.map((c) => c.type).join(',') === 'worker.talk,worker.send-home', `disabled commands sent nothing; send-home sent once (${sent2.map((c) => c.type)})`);
    check(homed.card.home.text === 'Send home', 'Send home resets after the result');

    // 4. Talk aims the chat at the unit and focuses the box.
    await page.click('.icp-target[data-target="chief"]');
    await page.click('.icp-unit [data-action="talk"]');
    const focused = await page.evaluate(() => document.activeElement?.className);
    const talkAim = await readSide(page);
    check(focused === 'icp-input' && talkAim.chat.targets[1] === 'Builder 2 [on]', `Talk focuses the chat on the unit (${focused})`);
    await page.close();
  }

  // 5. Other units: needs you with its blocker; a Codex unit's usage; a paused unit is "State unavailable".
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=fx-codex-chief');
    const s = await readSide(page);
    check(s.card.pill === 'Needs you' && s.card.blocker === 'Needs your OK on a package', `needs-you card: ${s.card.pill} / ${s.card.blocker}`);
    check(s.card.usageLabel === 'PROVIDER USAGE, SHARED BY ALL CODEX WORKERS' && s.card.usage === 'session unknown · weekly unknown · today unknown', `codex usage on the card: ${s.card.usageLabel} / ${s.card.usage}`);
    await shoot(page, 'panels-main-1366x768-needs-you');
    await page.evaluate("window.__icathosPanels.select('fx-paused')");
    const p = await readSide(page);
    check(p.card.pill === 'State unavailable' && p.card.state === 'unavailable', `paused unit reads "State unavailable" (${p.card.pill})`);
    check(!/paus/i.test(p.overlayText.replace(/Pause comes later|\bPause\b/g, '')), `"paused" hidden on a paused unit's card: ${p.card.last}`);
    check(p.card.task === 'No task linked' && p.card.steps === 'No progress reported', 'no task and no progress said plainly');
    // Review of #26, finding 3: its message is hidden, and the card says so instead of "No message reported yet."
    check(p.card.last === "Message hidden: its state isn't shown in Stage 2", `hidden message said as hidden (${p.card.last})`);
    const width = await page.evaluate(() => (document.querySelector('.icp-unit-bar .icp-bar-fill') as HTMLElement).getBoundingClientRect().width);
    check(width === 0, `switching units jumps the bar to the new unit's progress, no slide from the last one (${width}px)`);
    await shoot(page, 'panels-main-1366x768-state-unavailable');
    await page.close();
  }

  // 6. No command channel: Talk still aims the chat, but Send and Send home are disabled, with the reason.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'commands=none');
    const s = await readSide(page);
    const why = 'Not connected to a backend yet, so commands cannot be sent.';
    check(s.card.home.disabled === true && s.card.home.why === why, 'Send home disabled without a channel');
    check(s.chat.send === true && s.chat.why.includes(why), `Send disabled without a channel, reason shown (${s.chat.why})`);
    await page.close();
  }

  // 7. Nothing selected.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=none');
    const empty = await page.evaluate(() => (document.querySelector('.icp-empty') as HTMLElement).hidden);
    const targets = (await readSide(page)).chat.targets;
    check(empty === false, 'the card asks to pick a unit when none is selected');
    check(JSON.stringify(targets) === JSON.stringify(['Chief [on]', 'Unit [disabled]', 'District [disabled]']), `chat falls back to the Chief: ${JSON.stringify(targets)}`);
    await page.close();
  }

  // 8. The rundown: the Evening switch shows the evening wrap-up (since midnight); focus stays on the
  //    switch across updates; without a composed rundown the panel is "not in the feed yet", with
  //    empty tiles and no figures; before the first snapshot it shows nothing.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    await page.click('.icp-kind[data-kind="evening"]');
    const ev = await readSide(page);
    check(ev.rundown.startsWith('Evening wrap-up Morning Evening From the feeds · 12:30 PM · since Tue 12:00 AM 1 shipped today 5 in progress 0 blocked 1 need you'), `evening wrap-up: ${ev.rundown.slice(0, 160)}`);
    check(/SHIPPED TODAY PR #102 \(example\/fixture\): Task board columns from live states · ≈8:40 AM USAGE LEFT/.test(ev.rundown), `evening shipped: ${ev.rundown}`);
    await shoot(page, 'panels-main-1366x768-evening');
    await page.focus('.icp-kind[data-kind="morning"]');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.__icathosPanels!.advance(60_000));
    const kept = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.kind ?? null);
    const back = await readSide(page);
    check(kept === 'morning' && back.rundown.startsWith('Morning rundown'), `Enter switches back, and focus stays on the switch across an update (${kept})`);
    await page.close();
  }
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'rundown=none');
    const s = await readSide(page);
    check(
      s.rundown ===
        'Morning rundown Morning Evening not in the feed yet — shipped overnight — in progress — blocked — need you The morning rundown is not in the feed yet; it appears here when the Stage 3 feed is connected.',
      `no composed rundown: ${s.rundown}`,
    );
    await shoot(page, 'panels-main-1366x768-no-rundown');
    await page.close();
  }
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'status=connecting');
    const s = await readSide(page);
    check(!/\d/.test(s.rundown) && !/shipped|need you/.test(s.rundown.replace(/shipped overnight|need you/g, '')), `connecting: no rundown figures (${s.rundown})`);
    await page.close();
  }
}
