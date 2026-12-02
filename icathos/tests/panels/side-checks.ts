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
      stateNote: q('.icp-state-note').hidden ? null : t('.icp-state-note'),
      ring: getComputedStyle(q('.icp-pill')).color,
      why: t('.icp-unit .icp-why'),
      monospace,
      talk: btn('talk'), assign: btn('assign'), pause: btn('pause'), resume: btn('resume'), home: btn('home'),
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
    lastLabel: string; last: string; usageLabel: string; usage: string; blocker: string | null; stateNote: string | null; ring: string; why: string; monospace: boolean; status: string | null;
    talk: Btn; assign: Btn; pause: Btn; resume: Btn; home: Btn;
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
    // The rundown (Stage 3): the contract's composeRundown on the fixture snapshot and track stream, put
    // into words and nothing added: its counts, what needs you, each task with its progress, what
    // shipped (≈: approximate merge times), the usage left (unknown, never 100%), and its unknowns.
    check(
      s.rundown ===
        'Morning rundown Morning Evening From the feeds · 12:30 PM · since Mon 6:00 PM 2 shipped overnight 5 in progress 0 blocked 1 need you Nothing is blocked. NEEDS YOU Codex Chief: Needs your OK on a package IN PROGRESS Plan Icathos stage 2 desks 40% Claude Chief · 2 of 5 steps · Drafting handoffs World scene: citadel tiles and ruins 60% Builder 2 · 3 of 5 steps · Lighting Package approval 80% Codex Chief · 4 of 5 steps · Waiting on owner Review the scene skeleton PR 33% Reviewer H · 1 of 3 steps · Reading diff Unit card art pass 100% Designer · 4 of 4 steps SHIPPED OVERNIGHT PR #101 (example/fixture): Units walk to their stations · ≈10:10 PM PR #102 (example/fixture): Task board columns from live states · ≈8:40 AM USAGE LEFT Claude session: 66% left · resets 3:10 PM Claude weekly: 84% left · resets Fri 10:00 AM Codex session: unknown Codex weekly: unknown NOT KNOWN Some merge times are approximate (the last update of the pull request). Codex session usage: not reported. Codex weekly usage: not reported.',
      `rundown: ${s.rundown}`,
    );
    const bars = (await page.evaluate("[...document.querySelectorAll('.icp-rd-bar')].map((b) => b.getAttribute('aria-valuenow') + ' ' + b.getAttribute('aria-valuetext'))")) as string[];
    check(JSON.stringify(bars) === JSON.stringify(['40 2 of 5 steps · Drafting handoffs', '60 3 of 5 steps · Lighting', '80 4 of 5 steps · Waiting on owner', '33 1 of 3 steps · Reading diff', '100 4 of 4 steps']), `rundown progress bars: ${JSON.stringify(bars)}`);
    // The team channel, from the track stream's fixture (fuzyb/agent-office#40): who to whom, when, what.
    check(
      s.channel ===
        'TEAM CHANNEL 11:50 AM Builder 2 → Designer: Is the unit art final, or should I wait? 11:52 AM Designer → Builder 2: Final for this stage; it is in review now. · 1 attachment 12:10 PM Reviewer H → Builder 2: Two findings on the scene PR: a missing null check, and a test name.',
      `channel: ${s.channel}`,
    );
    // District bars are "tasks done / total", never milestone progress; below them, the progress items
    // summed over the district's tasks that report progress (live: their definition-of-done checklists).
    // Galexii's one task reports none, so it has no items bar (never an empty 0%).
    check(
      JSON.stringify(s.districts) ===
        JSON.stringify(['Icathos 0 / 5 tasks done / total progress items done / planned 14 / 22 5 of 5 tasks report progress', 'Galexii 0 / 1 tasks done / total']),
      `districts: ${JSON.stringify(s.districts)}`,
    );
    const items = (await page.evaluate("[...document.querySelectorAll('.icp-bar-items')].map((b) => b.getAttribute('aria-valuenow') + ' ' + b.getAttribute('aria-valuetext'))")) as string[];
    check(JSON.stringify(items) === JSON.stringify(['64 14 / 22 (5 of 5 tasks report progress)']), `district items meter: ${JSON.stringify(items)}`);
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
    check(c.assign.disabled === true && c.assign.why === "Assign isn't available yet: the office has no assign command.", `Assign disabled with its reason (${c.assign.why})`);
    // Pause and Resume: in a browser they go to the office's command route (talk-checks.ts covers them),
    // so they're available, with no reason shown.
    check(c.pause.disabled === false && c.pause.why === null && c.pause.text === 'Pause', `Pause available in the browser (${JSON.stringify(c.pause)})`);
    check(c.resume.disabled === false && c.resume.why === null && c.resume.text === 'Resume', `Resume available in the browser (${JSON.stringify(c.resume)})`);
    check(c.why === "Assign isn't available yet: the office has no assign command.", `the reasons are shown as text under the buttons, once each: ${c.why}`);
    check(c.home.disabled === false && c.home.text === 'Send home', 'Send home is available (command channel present)');
    check(JSON.stringify(s.chat.targets) === JSON.stringify(['Chief', 'Builder 2 [on]', 'Icathos']), `chat targets: ${JSON.stringify(s.chat.targets)}`);
    // Live Talk: in a browser, Send and the box are available (talk-checks.ts covers the sends).
    check(!s.chat.send && !s.chat.input && s.chat.why === '', `Send available in the browser, no reason shown: ${JSON.stringify(s.chat.why)}`);
    check(s.chat.threadHead === 'THREAD WITH BUILDER 2' && s.chat.thread === 'No messages with Builder 2 yet.', `thread with the unit: ${s.chat.threadHead} / ${s.chat.thread}`);
    check(s.chat.placeholder === 'Message Builder 2…', `chat placeholder: ${s.chat.placeholder}`);
    // The mockup's Task board tab opens the board (checked in step 8); the board starts closed.
    const tab = (await page.evaluate("(() => { const b = document.querySelector('.icp-board-tab'); return { text: b.textContent, disabled: b.disabled, expanded: b.getAttribute('aria-expanded'), board: document.querySelector('[data-icathos-board]').hidden }; })()")) as { text: string; disabled: boolean; expanded: string; board: boolean };
    check(tab.text === 'Task board' && !tab.disabled && tab.expanded === 'false' && tab.board, `Task board tab available, board closed (${JSON.stringify(tab)})`);
    // No unit the feed reports paused is selected, so nothing says paused (only the Pause button).
    check(!/paus/i.test(s.overlayText.replace(/\bPause\b/g, '')) && c.stateNote === null, 'no "paused" state on the panels while no paused unit is shown');
    check(/FIXTURE: sample data, not live workers/.test(s.overlayText), 'the fixture label is on screen');

    // Nothing overlaps at the small size.
    const r = (await page.evaluate(RECTS)) as Record<string, Rect> & { vw: number; vh: number };
    results.rects1366 = r;
    check(!overlaps(r.left, r.chat) && !overlaps(r.unit, r.chat) && !overlaps(r.unit, r.channel) && !overlaps(r.left, r.unit) && r.left.top >= r.top.bottom && r.unit.top >= r.top.bottom, 'no panels overlap at 1366×768');
    check(r.chat.bottom <= r.vh && r.unit.bottom <= r.vh && r.left.bottom <= r.vh, 'every panel is inside the window at 1366×768');

    // 2. The threads: each target shows the owner's thread with it. The preview has no office behind it,
    //    so a send fails, says so, and keeps the text: nothing shows as sent.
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
    await page.click('.icp-input');
    await page.keyboard.type('Status on the lighting pass?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /^Not sent: /.test((document.querySelector('.icp-chat-status') as HTMLElement).textContent ?? ''));
    const after = await readSide(page);
    const status = (await page.evaluate("document.querySelector('.icp-chat-status').textContent")) as string;
    check(after.chat.value === 'Status on the lighting pass?' && /^Not sent: /.test(status), `no office behind the preview: not sent, said so, text kept (${status})`);
    await page.fill('.icp-input', '');
    await page.click('.icp-target[data-target="unit"]');

    // 3. A disabled command can't be clicked: a forced click on Assign does nothing.
    //    Send home asks to confirm, then shows the refusal.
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

    // 4. Talk aims the chat at the unit (its thread) and moves focus to the message box.
    await page.click('.icp-target[data-target="chief"]');
    await page.click('.icp-unit [data-action="talk"]');
    const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? null);
    const talkAim = await readSide(page);
    check(focused === 'icp-input' && talkAim.chat.targets[1] === 'Builder 2 [on]' && talkAim.chat.threadHead === 'THREAD WITH BUILDER 2', `Talk aims the chat at the unit (${focused})`);
    await page.close();
  }

  // 5. Other units: needs you with its blocker; a Codex unit's usage; a unit the feed reports paused reads
  //    "Paused" (Stage 3), with its look, its note and its last message; an idle one is still "State unavailable".
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'select=fx-codex-chief');
    const s = await readSide(page);
    check(s.card.pill === 'Needs you' && s.card.blocker === 'Needs your OK on a package', `needs-you card: ${s.card.pill} / ${s.card.blocker}`);
    check(s.card.usageLabel === 'PROVIDER USAGE, SHARED BY ALL CODEX WORKERS' && s.card.usage === 'session unknown · weekly unknown · today unknown', `codex usage on the card: ${s.card.usageLabel} / ${s.card.usage}`);
    await shoot(page, 'panels-main-1366x768-needs-you');
    await page.evaluate("window.__icathosPanels.select('fx-paused')");
    const p = await readSide(page);
    check(p.card.pill === 'Paused' && p.card.state === 'paused', `a unit the feed reports paused reads "Paused" (${p.card.pill}, ${p.card.state})`);
    check(p.card.ring === 'rgb(127, 134, 163)', `the paused look: the mockup's paused grey #7f86a3 (${p.card.ring})`);
    check(p.card.stateNote === 'Paused by the owner: it takes no new turn until it is resumed.', `the paused note (${p.card.stateNote})`);
    check(p.card.last === 'Paused, work saved', `its last message is shown (${p.card.last})`);
    check(/^Paused, reported by /.test(p.card.pillTitle), `the pill says who reported it (${p.card.pillTitle})`);
    check(p.card.task === 'No task linked' && p.card.steps === 'No progress reported', 'no task and no progress said plainly');
    const width = await page.evaluate(() => (document.querySelector('.icp-unit-bar .icp-bar-fill') as HTMLElement).getBoundingClientRect().width);
    check(width === 0, `switching units jumps the bar to the new unit's progress, no slide from the last one (${width}px)`);
    await shoot(page, 'panels-main-1366x768-paused');
    // Stage 2 still holds for the other states: the same unit reported idle is "State unavailable", its words hidden.
    await page.evaluate("window.__icathosPanels.setWorkerState('fx-paused', 'idle')");
    const idle = await readSide(page);
    check(idle.card.pill === 'State unavailable' && idle.card.state === 'unavailable' && idle.card.stateNote === null, `an idle unit reads "State unavailable" (${idle.card.pill})`);
    // Review of #26, finding 3: its message is hidden, and the card says so instead of "No message reported yet."
    check(idle.card.last === "Message hidden: its state isn't shown in Stage 2", `hidden message said as hidden (${idle.card.last})`);
    check(!/paus/i.test(idle.overlayText.replace(/\bPause\b/g, '')), 'nothing says paused once the feed no longer does');
    await shoot(page, 'panels-main-1366x768-state-unavailable');
    await page.close();
  }

  // 6. No command channel for the unit card: Send home is disabled, with the reason. (The chat bar's Send
  //    goes to the office's command route instead, so it doesn't depend on that channel.)
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page, 'commands=none');
    const s = await readSide(page);
    const why = 'Not connected to a backend yet, so commands cannot be sent.';
    check(s.card.home.disabled === true && s.card.home.why === why, 'Send home disabled without a channel');
    check(s.chat.send === false, 'the chat bar\'s Send is still available');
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
    check(/ — shipped overnight /.test(none.rundown) && /NOT KNOWN What shipped: the Stage 3 feed is not available from this office\./.test(none.rundown) && !/SHIPPED OVERNIGHT/.test(none.rundown), `no track: what shipped is unknown, never 0 (${none.rundown.slice(0, 120)})`);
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

  // 8. The rundown: the Evening switch shows the evening wrap-up (since midnight); focus stays on the
  //    switch across updates; before the first snapshot it shows no figures.
  {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    await open(page);
    await page.click('.icp-kind[data-kind="evening"]');
    const ev = await readSide(page);
    check(ev.rundown.startsWith('Evening wrap-up Morning Evening From the feeds · 12:30 PM · since Tue 12:00 AM 1 shipped today 5 in progress 0 blocked 1 need you'), `evening wrap-up: ${ev.rundown.slice(0, 160)}`);
    check(/SHIPPED TODAY PR #102 \(example\/fixture\): Task board columns from live states · ≈8:40 AM USAGE LEFT/.test(ev.rundown), `evening shipped: ${ev.rundown}`);
    await shoot(page, 'panels-main-1366x768-evening');
    // On a short window the briefing detail has more below the fold: its bottom edge fades, and the fade
    // clears once it is scrolled to the end (the Scene desk's review, finding 1).
    const cue = (await page.evaluate("(() => { const d = document.querySelector('.icp-rd-detail'); const before = d.classList.contains('icp-more') && d.scrollHeight > d.clientHeight; d.scrollTop = d.scrollHeight; d.dispatchEvent(new Event('scroll')); const after = d.classList.contains('icp-more'); d.scrollTop = 0; d.dispatchEvent(new Event('scroll')); return { before, after, back: d.classList.contains('icp-more') }; })()")) as { before: boolean; after: boolean; back: boolean };
    check(cue.before && !cue.after && cue.back, `the briefing's fade shows while there's more below, and clears at the end (${JSON.stringify(cue)})`);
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
    await open(page, 'status=connecting');
    const s = await readSide(page);
    check(!/\d/.test(s.rundown) && !/shipped|need you/.test(s.rundown.replace(/shipped overnight|need you/g, '')), `connecting: no rundown figures (${s.rundown})`);
    await page.close();
  }

  // 8. The Task board from the map: the tab opens it over the HUD (focus moves in, the HUD behind is hidden);
  //    a click on a card closes it and selects the card's owner unit; Escape and Back to map close it too,
  //    and focus comes back to the tab. The preview has no map, so the panels select the unit themselves.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await open(page, 'select=none');
    const BOARD = `(() => {
      const b = document.querySelector('[data-icathos-board]');
      const tab = document.querySelector('.icp-board-tab');
      const top = document.querySelector('.icp-topbar');
      return {
        open: !b.hidden, expanded: tab.getAttribute('aria-expanded'), hudHidden: getComputedStyle(top).visibility === 'hidden',
        focus: document.activeElement ? (document.activeElement.dataset.tab || document.activeElement.className) : null,
        columns: [...b.querySelectorAll('.icb-col')].map((c) => c.querySelector('.icb-col-name').textContent + ' ' + c.querySelectorAll('.icb-card').length),
        clickable: [...b.querySelectorAll('.icb-hit')].map((x) => x.dataset.show),
        unit: document.querySelector('.icp-unit-name') ? document.querySelector('.icp-unit-name').textContent : null,
        cardShown: !document.querySelector('.icp-unit .icp-unit-body').hidden,
      };
    })()`;
    type BoardRead = { open: boolean; expanded: string; hudHidden: boolean; focus: string | null; columns: string[]; clickable: string[]; unit: string | null; cardShown: boolean };
    await page.click('.icp-board-tab');
    const o = (await page.evaluate(BOARD)) as BoardRead;
    results.boardFromMap = o;
    check(o.open && o.expanded === 'true' && o.hudHidden, `the tab opens the board over the HUD (${JSON.stringify(o)})`);
    check(o.focus === 'icathos', `focus moves to the board's selected district tab (${o.focus})`);
    check(JSON.stringify(o.columns) === JSON.stringify(['To do 0', 'In progress 3', 'In review 2', 'Ready to merge 0', 'Done 0']), `the board's columns from the snapshot: ${JSON.stringify(o.columns)}`);
    check(JSON.stringify(o.clickable) === JSON.stringify(['fx-t1', 'fx-t2', 'fx-t3', 'fx-t4', 'fx-t5']), `every card with an owner is clickable: ${JSON.stringify(o.clickable)}`);
    await shoot(page, 'board-from-map-1440x900');
    // Click Reviewer H's card (anywhere on it: the bottom edge, not the title).
    const box = (await page.evaluate("(() => { const r = document.querySelector('.icb-card[data-task=\"fx-t4\"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 6 }; })()")) as { x: number; y: number };
    await page.mouse.click(box.x, box.y);
    const c = (await page.evaluate(BOARD)) as BoardRead;
    check(!c.open && c.expanded === 'false' && !c.hudHidden, `a card click closes the board (${JSON.stringify(c)})`);
    check(c.cardShown && c.unit === 'Reviewer H', `and selects the card's owner unit (${c.unit})`);
    check(c.focus === 'icp-board-tab', `focus comes back to the Task board tab (${c.focus})`);
    await shoot(page, 'board-card-selected-unit-1440x900');
    // Keyboard: Enter opens it, Escape closes it.
    await page.keyboard.press('Enter');
    const k = (await page.evaluate(BOARD)) as BoardRead;
    await page.keyboard.press('Escape');
    const e = (await page.evaluate(BOARD)) as BoardRead;
    check(k.open && !e.open && e.focus === 'icp-board-tab', `Enter on the tab opens the board, Escape closes it (${k.open}, ${e.open}, ${e.focus})`);
    // Back to map closes it and sends no command.
    await page.click('.icp-board-tab');
    await page.click('.icb-back');
    const b = (await page.evaluate(BOARD)) as BoardRead;
    const sent = (await page.evaluate('window.__icathosPanels.sent()')) as unknown[];
    check(!b.open && sent.length === 0, `Back to map closes the board; the board sent no command (${JSON.stringify(sent)})`);
    await page.close();
  }
}
