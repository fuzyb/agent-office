import { registerOwnerInbox } from '../owner-inbox.js';
import { gh } from '../github.js';
import path from 'node:path';
import type { Config } from '../config.js';
import { Auth } from '../auth.js';
import { Accounts } from '../accounts.js';
import { createDesktopProof } from '../desktop-proof.js';
import { appRootOf, siteDeployer } from '../icathos-deploy.js';
import { appUpdater, ghChecksPassed, launcherHomeOf, midTurnNames } from '../icathos-update.js';
import { ownerGate } from '../http/routes/icathos-owner.js';
import { providerCommand } from '../agents.js';
import type { AgentProvider } from '../../shared/providers.js';
import { createModelCatalogues } from '../models.js';
import { Building } from '../building.js';
import type { Floor } from '../floor.js';
import { ChatLog } from '../history.js';
import { Arcade, HighScores } from '../cabinet.js';
import { scoreText } from '../../shared/cabinet.js';
import { cabinetChanged } from '../ws/handlers/cabinet.js';
import type { Core, Ctx } from './context.js';
import type { Client } from './client.js';

/** The first of the office: accounts and sign-in, the people in it, chat, the arcade, and the building's floors. */
export function createCore(ctx: Ctx, cfg: Config, publicDir: string): Core {
  const accounts = new Accounts(cfg.dataDir);
  // A fresh key every start, so only this machine's desktop shell can claim to be the desktop app.
  const desktopProof = createDesktopProof(cfg.dataDir);
  // The owner's Deploy runs Icathos's runner as a child process; an install without it answers not-available.
  const appRoot = appRootOf();
  const siteDeploys = appRoot ? siteDeployer(appRoot, cfg.dataDir) : null;
  // Update & Restart (the one-click launcher's L6): only in an office the Icathos launcher started. The owner rule it
  // asks again after every wait is this office's own, at that moment: the route's ownerGate with this run's proof.
  const launcherHome = appRoot ? launcherHomeOf(process.env) : null;
  const appUpdates = appRoot && launcherHome ? appUpdater({
    appRoot, launcherHome,
    checksPassed: ghChecksPassed((args) => gh(args, cfg.dataDir)),
    midTurn: () => midTurnNames(ctx.floors.values()),
    owner: (click) => ownerGate('app.update', accounts.owner, click.by.id, click.network && desktopProof.matches(click.proof)),
    publish: (update) => ctx.observer?.setUpdate(update),
  }) : null;
  appUpdates?.start();
  const auth = new Auth(cfg.verifier, cfg.salt, cfg.secret, accounts);
  const clients = new Map<string, Client>();
  // Kept on disk, so a restart doesn't wipe it.
  const chat = new ChatLog(cfg.dataDir);
  // The arcade's high scores: one table for the whole building, on every floor's cabinet. The office
  // follows every game and puts the scores up itself (see Arcade).
  const highScores = new HighScores(cfg.dataDir);
  const arcade = new Arcade(highScores, (first) => {
    for (const f of ctx.floors.values()) cabinetChanged(ctx, f);
    if (first) ctx.toastFloor(ctx.floors.get(first.floor), `🏆 ${first.score.name} set a new arcade high score: ${scoreText(first.score.score)}`);
  });
  /** What the office is called where it has no project of its own to go by (webhooks, invites). */
  const officeName = cfg.project ? path.basename(cfg.project) : 'the office';
  // The model lists come from the provider's own CLI: the office's --agent when it's that one.
  const cli = (provider: AgentProvider) => {
    const command = providerCommand(provider, cfg.agentCmd);
    return command.includes('/') ? path.resolve(command) : command;
  };
  const models = createModelCatalogues(cli, cfg.dir);

  // --- The building: a floor per project, each with its own workers, boards and queue -----------
  const building = new Building(cfg.dataDir, cfg.projectsDir);
  if (cfg.projects) {
    const err = building.setProjectsDir(cfg.projects, 'the command line');
    if (err) console.error(`agent-office: --projects: ${err}`);
  }
  const floors = new Map<string, Floor>();
  registerOwnerInbox(ctx, {
    dataDir: cfg.dataDir, gh: args => gh(args, cfg.dataDir),
    floor: id => { const f = ctx.floors.get(id); return f && { repo: f.def.repo, workers: f.workers.list() }; },
    limited: (worker, floorId) => {
      // Reuse the desk's existing reading; unknown or exhausted usage holds delivery. No new provider calls.
      const owner = ctx.floors.get(floorId)?.workers.ownerOf(worker.id);
      const limits = owner ? (worker.provider === 'claude' ? ctx.accountLimits.get(owner)?.reader.state : null) :
        worker.provider === 'claude' ? ctx.limits.state : worker.provider === 'codex' ? ctx.codexLimits.state : null;
      return !limits?.at || !limits.windows.length || limits.windows.some(w => w.pct >= 100);
    },
    prompt: (id, worker, text, stillMay) => ctx.floors.get(id)?.workers.prompt(worker, text, undefined, stillMay) ??
      (ctx.floors.has(id) ? undefined : 'floor-unavailable'),
    alert: (id, text) => ctx.toastFloor(ctx.floors.get(id), text),
  });
  return { cfg, publicDir, accounts, desktopProof, siteDeploys, appUpdates, auth, clients, chat, highScores, arcade, officeName, models, building, floors };
}
