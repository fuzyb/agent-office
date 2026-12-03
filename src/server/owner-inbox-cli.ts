import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { officeHome } from './config.js';
import { inOfficeShell } from './accounts.js';
import { gh } from './github.js';
import { inboxApi, inboxLock, initialInboxState, onInboxIssue, readInboxConfig, readInboxState, saveInboxConfig, saveInboxState, validId, type InboxGh } from './owner-inbox.js';

interface CliOptions {
  env?: NodeJS.ProcessEnv; cwd?: string; home?: string; gh?: InboxGh;
  out?: (text: string) => void;
}
const HELP = 'agent-office inbox [--dir <home>] on --after <commentId> --floor <floorId> | off | status | retry <commentId>';
/** Local operator command only. There is deliberately no HTTP or agent-tool equivalent. */
export async function inboxCommand(argv: string[], opts: CliOptions = {}): Promise<number> {
  const env = opts.env ?? process.env;
  const out = opts.out ?? ((text: string) => process.stdout.write(text + '\n'));
  const cwd = opts.cwd ?? process.cwd();
  let home = existsSync(path.join(cwd, '.agent-office', 'config.json')) ? cwd : (opts.home ?? officeHome());
  const args: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { out(HELP); return 0; }
    if (['--dir', '--after', '--floor'].includes(a)) {
      const v = argv[++i];
      if (!v || v.startsWith('-') || flags.has(a)) { out(HELP); return 2; }
      flags.set(a, v);
      if (a === '--dir') home = path.resolve(v);
    } else if (a.startsWith('-')) { out(HELP); return 2; }
    else args.push(a);
  }
  const [command, idText] = args;
  if (!['on', 'off', 'status', 'retry'].includes(command) || args.length !== (command === 'retry' ? 2 : 1) ||
      (command !== 'on' && (flags.has('--after') || flags.has('--floor')))) { out(HELP); return 2; }
  // This is an operator switch, not authority delegated to an agent's terminal.
  if (command !== 'status' && inOfficeShell(env)) { out('Refused: run this operator command outside an office worker terminal.'); return 1; }
  const dir = path.join(home, '.agent-office');
  try {
    if (!statSync(dir).isDirectory()) throw new Error('missing-office');
    if (command === 'status') {
      const c = readInboxConfig(dir);
      const s = c ? readInboxState(dir, c) : null;
      out(JSON.stringify({ enabled: !!c?.enabled && env.AGENT_OFFICE_OWNER_INBOX !== 'off', killSwitch: env.AGENT_OFFICE_OWNER_INBOX === 'off',
        floor: c?.floor ?? null, baseline: c?.after ?? null, chief: s?.chief ?? null, cursor: s?.cursor ?? null,
        lastDelivered: s?.delivered.at(-1) ?? null, pending: s?.pending ?? [], unconfirmed: s?.flight ?? null,
        firstGoodRead: s?.checkedAt ?? null, error: s?.error ?? null, alerts: s?.alerts ?? [] }));
      return 0;
    }
    if (command === 'off') {
      inboxLock(dir, () => { const c = readInboxConfig(dir); if (c) saveInboxConfig(dir, { ...c, enabled: false }); });
      out('Inbox off. Use status before hand-over.'); return 0;
    }
    if (env.AGENT_OFFICE_OWNER_INBOX === 'off') { out('Refused: AGENT_OFFICE_OWNER_INBOX=off wins.'); return 1; }
    if (command === 'retry') {
      if (!/^\d+$/.test(idText) || !validId(Number(idText))) { out(HELP); return 2; }
      inboxLock(dir, () => {
        const c = readInboxConfig(dir);
        if (!c) throw new Error('missing-config');
        const s = readInboxState(dir, c);
        if (s.flight?.id !== Number(idText)) throw new Error('not-unconfirmed');
        s.flight = null; saveInboxState(dir, s);
      });
      out('Unconfirmed part released for explicit retry; it still waits for every delivery check.'); return 0;
    }
    const afterText = flags.get('--after') ?? '';
    const floor = flags.get('--floor') ?? '';
    if (!/^\d+$/.test(afterText) || !validId(Number(afterText)) || !/^[\w-]{1,100}$/.test(floor)) { out(HELP); return 2; }
    const floorExists = () => {
      const floors: unknown = JSON.parse(readFileSync(path.join(dir, 'floors.json'), 'utf8'));
      return Array.isArray(floors) && floors.filter(f => f.id === floor && f.repo?.toLowerCase() === 'fuzyb/agent-office').length === 1;
    };
    if (!floorExists()) throw new Error('wrong-floor');
    const api = inboxApi(opts.gh ?? (args => gh(args, dir)));
    const baseline = await api.comment(Number(afterText));
    if (baseline.id !== Number(afterText) || !onInboxIssue(baseline)) throw new Error('wrong-baseline');
    inboxLock(dir, () => {
      if (!floorExists()) throw new Error('wrong-floor');
      const old = readInboxConfig(dir);
      if (old) {
        const s = readInboxState(dir, old);
        if (old.enabled) throw new Error('existing-inbox');
        // Resuming the same baseline preserves cursor/deduplication; a different baseline is an explicit hand-over.
        if (old.after === baseline.id && old.floor === floor) { saveInboxConfig(dir, { ...old, enabled: true }); return; }
        if (s.pending.length || s.flight) throw new Error('pending-inbox');
      }
      const c = { version: 1 as const, enabled: true, generation: randomUUID(), floor, after: baseline.id, since: baseline.created_at };
      saveInboxState(dir, initialInboxState(c));
      saveInboxConfig(dir, c);
    });
    out('Inbox on. Check status after the first read; hand-over must have stopped the other reader first.'); return 0;
  } catch {
    // Neither raw GitHub output nor arbitrary file content belongs in operator records.
    out('Inbox refused: check the office directory, floor, baseline, saved state and exclusive lock. Existing/pending inboxes must be resolved before a new baseline.');
    return 1;
  }
}
