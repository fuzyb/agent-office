import type { Accounts } from '../accounts.js';
import type { Me } from '../../shared/protocol.js';
import type { Ctx, People } from './context.js';
import type { Client } from './client.js';
import { shellRefusal } from './shell-access.js';

/** WebSocket close code for a session that stopped counting: the account was revoked, or the shared password switched off. */
const SIGNED_OUT = 4001;

/** Who the people in the office are signed in as, and telling them when that changes. */
export function people(ctx: Ctx): People {
  /** Who a connection is: its account's current name and role, or an admin guest on the shared password. */
  const meOf = (accountId: string | undefined): Me => {
    const a = ctx.accounts.get(accountId);
    if (!a) return { admin: !accountId };
    return { account: { name: a.name, role: a.role }, admin: a.role === 'admin', ...(ctx.accounts.owner.kind === 'named' && ctx.accounts.owner.id === a.id ? { owner: true } : {}) };
  };
  /** Still signed in: the account wasn't revoked, and the shared password wasn't switched off. */
  const stillIn = (c: Client) => (c.accountId ? !!ctx.accounts.get(c.accountId) : ctx.accounts.sharedPassword);
  const signOut = (c: Client) => {
    c.out = true;
    c.ws.close(SIGNED_OUT, 'Signed out');
  };
  const onlineAccounts = () => new Set([...ctx.clients.values()].map((c) => c.accountId).filter((id): id is string => !!id));
  /** Tells each admin what the accounts are now, and everyone whether they're (still) an admin. */
  const accountsChanged = () => {
    let state: ReturnType<Accounts['state']> | undefined;
    for (const c of ctx.clients.values()) {
      if (c.out) continue;
      if (!stillIn(c)) {
        signOut(c);
        continue;
      }
      const me = meOf(c.accountId);
      if (me.admin !== c.admin || !!me.owner !== !!c.owner) {
        c.admin = me.admin;
        c.owner = !!me.owner;
        ctx.sendTo(c, { t: 'me', me });
      }
      if (me.admin) ctx.sendTo(c, { t: 'accounts', state: (state ??= ctx.accounts.state(onlineAccounts())) });
    }
    sweepShellViewers();
  };
  /**
   * Detaches everyone who may no longer use the shell workers they are attached to (office/shell-access.ts):
   * after an owner is named, changed, revoked or cleared at the terminal, or an account changes. Returns how
   * many it detached.
   *
   * What this ends, exactly: their attach stream (the live `term.data` the office sends to a worker's attached
   * viewers) and their resync snapshots (`term.snapshot`; the resync also skips them, office/timers.ts). Their
   * input and resize were already refused on every message.
   * What it does NOT end: shell screen frames and terminal search, which reach people by other paths
   * (Reviewer C, fuzyb/agent-office#63). Closing those is decision J, Sky's; it is not done here.
   */
  const sweepShellViewers = (): number => {
    let n = 0;
    for (const c of ctx.clients.values()) {
      for (const wid of [...c.attached]) {
        const floor = ctx.workerFloor(wid);
        if (floor?.workers.get(wid)?.kind !== 'shell' || !shellRefusal(ctx.accounts.owner, c.accountId)) continue;
        c.attached.delete(wid);
        c.typingAt.delete(wid);
        c.stale.delete(wid);
        floor.workers.detach(wid, c.id);
        n++;
      }
    }
    return n;
  };
  return { meOf, stillIn, signOut, onlineAccounts, accountsChanged, sweepShellViewers };
}
