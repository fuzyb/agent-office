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
      input: q('.icp-input').disabled,
      send: q('.icp-send').disabled,
      why: t('.icp-chat .icp-why'),
      threadHead: t('.icp-thread-h'),
      thread: t('.icp-thread'),
    },
    channel: t('.icp-channel'),
    channelLive: q('.icp-channel-lines').getAttribute('data-live'),
    overlayText: q('.icp-overlay').innerText,
  };
})()`;

const RECTS = `(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
  return { top: r('.icp-topbar'), left: r('.icp-left'), unit: r('.icp-unit'), chat: r('.icp-chat'), channel: r('.icp-channel'), vw: innerWidth, vh: innerHeight };
})()`;

/** A team message the fixture driver posts, as a `message.posted` event would. */
export const NEW_TEAM_MESSAGE = `window.__icathosPanels.post({ id: 'fx-preview-1', at: '2026-12-01T17:29:00.000Z', channel: 'team', from: { kind: 'worker', workerId: 'fx-builder', name: 'Builder 2' }, to: { kind: 'worker', workerId: 'fx-reviewer', name: 'Reviewer H' }, text: 'Both fixed, ready for another look.', media: [] })`;

const LAST_LINE_IN_VIEW = `(() => {
  const box = document.querySelector('.icp-channel-lines');
  const last = box.lastElementChild.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  return last.bottom <= b.bottom + 1 && last.top >= b.top - 1;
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
  chat: { targets: string[]; placeholder: string; value: string; input: boolean; send: boolean; why: string; threadHead: string; thread: string };
  channel: string;
  channelLive: string | null;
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
    // The rundown, the team channel and the Approvals count are "not in the feed yet": no figures.
    check(/^Morning rundown not in the feed yet/.test(s.rundown) && !/\d/.test(s.rundown), `rundown: ${s.rundown}`);
    // The team channel, from the track stream's fixture (fuzyb/agent-office#40): who to whom, when, what.
    check(
      s.channel ===
        'TEAM CHANNEL 11:50 AM Builder 2 → Designer: Is the unit art final, or should I wait? 11:52 AM Designer → Builder 2: Final for this stage; it is in review now. · 1 attachment 12:10 PM Reviewer H → Builder 2: Two findings on the scene PR: a missing null check, and a test name.',
      `channel: ${s.channel}`,
    );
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
    check(JSON.stringify(s.chat.targets) === JSON.stringify(['Chief', 'Builder 2 [on]', 'Icathos']), `chat targets: ${JSON.stringify(s.chat.targets)}`);
    // Live Talk waits for the owner's decision: Send and the box are disabled, with the reason shown.
    check(s.chat.send && s.chat.input && s.chat.why === "Sending waits for the owner's decision on live Talk, so nothing is sent yet.", `Send disabled with its reason: ${s.chat.why}`);
    check(s.chat.threadHead === 'THREAD WITH BUILDER 2' && s.chat.thread === 'No messages with Builder 2 yet.', `thread with the unit: ${s.chat.threadHead} / ${s.chat.thread}`);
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

    // 2. The threads: each target shows the owner's thread with it. Sending stays disabled: a forced
    //    click on Send and typing send nothing and put nothing in the box.
    await page.click('.icp-target[data-target="chief"]');
    const chief = await readSide(page);
    check(
      chief.chat.threadHead === 'THREAD WITH CLAUDE CHIEF' &&
        chief.chat.thread === '11:40 AM You: Morning. What shipped overnight? 11:42 AM Claude Chief: Two PRs merged overnight: units walking, and the board columns. The package approval waits on you.',
      `thread with the Chief: ${chief.chat.threadHead} / ${chief.chat.thread}`,
    );
    check(chief.chat.placeholder === 'Message Claude Chief…', `chief placeholder: ${chief.chat.placeholder}`);
    await shoot(page, 'panels-main-1366x768-chief-thread');
    await page.click('.icp-target[data-target="district"]');
    const dist = await readSide(page);
    check(dist.chat.threadHead === 'THREAD WITH ICATHOS DISTRICT' && dist.chat.thread === 'No messages with Icathos district yet.', `district thread: ${dist.chat.threadHead} / ${dist.chat.thread}`);
    await page.click('.icp-send', { force: true });
    await page.click('.icp-input', { force: true });
    await page.keyboard.type('Status on the lighting pass?');
    await page.keyboard.press('Enter');
    const after = await readSide(page);
    const sent = (await page.evaluate('window.__icathosPanels.sent()')) as unknown[];
    check(after.chat.value === '' && sent.length === 0, `nothing typed or sent while Talk waits (${JSON.stringify(after.chat.value)}, ${JSON.stringify(sent)})`);
    await page.click('.icp-target[data-target="unit"]');

    // 3. Disabled commands can't be clicked: forced clicks on Pause and Assign do nothing.
    //    Send home asks to confirm, then shows the refusal.
    await page.click('.icp-unit [data-action="pause"]', { force: true });
    await page.click('.icp-unit [data-action="assign"]', { force: true });
    await page.click('.icp-unit [data-action="home"]');
    const confirm = await readSide(page);
    check(confirm.card.home.text === 'Confirm' && /Press Confirm to send Builder 2 home/.test(confirm.card.status ?? ''), 'Send home asks to confirm');
    await page.click('.icp-unit [data-action="home"]');
    await page.waitForFunction(() => /Not sent/.test((document.querySelector('.icp-cmd-status') as HTMLElement).textContent ?? ''));
    const homed = await readSide(page);
    const sent2 = (await page.evaluate('window.__icathosPanels.sent()')) as { type: string }[];
    check(sent2.map((c) => c.type).join(',') === 'worker.send-home', `disabled commands sent nothing; send-home sent once (${sent2.map((c) => c.type)})`);
    check(homed.card.home.text === 'Send home', 'Send home resets after the result');

    // 4. Talk aims the chat at the unit (its thread) and moves focus to the unit's target.
    await page.click('.icp-target[data-target="chief"]');
    await page.click('.icp-unit [data-action="talk"]');
    const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.target ?? null);
    const talkAim = await readSide(page);
    check(focused === 'unit' && talkAim.chat.targets[1] === 'Builder 2 [on]' && talkAim.chat.threadHead === 'THREAD WITH BUILDER 2', `Talk aims the chat at the unit (${focused})`);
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
    check(s.chat.send === true && s.chat.why.includes("Sending waits for the owner's decision on live Talk"), `Send disabled, with the live Talk reason (${s.chat.why})`);
    await page.close();
  }

  // 7. Nothing selected.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=none');
    const empty = await page.evaluate(() => (document.querySelector('.icp-empty') as HTMLElement).hidden);
    const targets = (await readSide(page)).chat.targets;
    check(empty === false, 'the card asks to pick a unit when none is selected');
    check(JSON.stringify(targets) === JSON.stringify(['Chief [on]', 'Unit [disabled]', 'Icathos']), `chat falls back to the Chief: ${JSON.stringify(targets)}`);
    await page.close();
  }

  // 8. The track stream (Stage 3): without it, the thread and the team channel are "not in the feed
  //    yet", never "no messages"; while its own store isn't live, they say "not live" and are dimmed;
  //    a new team message arrives at the bottom, in view.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'track=none');
    const none = await readSide(page);
    check(none.channel === 'TEAM CHANNEL Worker-to-worker messages are not in the feed yet.', `no track: ${none.channel}`);
    check(none.chat.thread === 'Your conversations are not in the feed yet.', `no track: thread ${none.chat.thread}`);
    await shoot(page, 'panels-main-1366x768-no-track');
    await page.close();
  }
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'track=resyncing');
    const r = await readSide(page);
    check(r.channel.startsWith('TEAM CHANNEL not live 11:50 AM') && r.channelLive === 'false' && r.chat.threadHead === 'THREAD WITH BUILDER 2 · NOT LIVE', `track not live: ${r.chat.threadHead} / ${r.channel.slice(0, 40)}`);
    await page.evaluate("window.__icathosPanels.setTrackStatus('live')");
    await page.evaluate(NEW_TEAM_MESSAGE);
    const p = await readSide(page);
    const inView = await page.evaluate(LAST_LINE_IN_VIEW);
    check(p.channelLive === null && p.channel.endsWith('12:29 PM Builder 2 → Reviewer H: Both fixed, ready for another look.') && inView === true, `a new team message lands at the bottom, in view (${inView})`);
    await shoot(page, 'panels-main-1366x768-team-message');
    await page.close();
  }
}
