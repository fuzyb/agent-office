// The sandboxed preload: the renderer's only door to the main process. It exposes two functions and nothing
// else (no ipcRenderer, no Node, no files):
//   - icathos.command(), for the four unit commands;
//   - icathos.appReady(), which takes nothing and says one thing: the renderer has shown its first live snapshot
//     (the launcher stub's health gate reads it, S4-U2).
// It is a plain script on purpose: a sandboxed preload can require only 'electron' and a few built-ins,
// and needs no module system of its own. The main process validates every message again (ipc.ts); the
// check here only stops obvious misuse early.
const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

const ICATHOS_CHANNEL = 'icathos:command';
const ICATHOS_READY_CHANNEL = 'icathos:app-ready';
const ICATHOS_KINDS = ['talk', 'assign', 'pause', 'send-home'];

contextBridge.exposeInMainWorld('icathos', {
  command(cmd: unknown): Promise<unknown> {
    const kind = cmd && typeof cmd === 'object' ? (cmd as { kind?: unknown }).kind : undefined;
    if (typeof kind !== 'string' || !ICATHOS_KINDS.includes(kind)) return Promise.resolve({ ok: false, reason: 'Refused: unknown command.' });
    return ipcRenderer.invoke(ICATHOS_CHANNEL, cmd);
  },
  appReady(): Promise<unknown> {
    return ipcRenderer.invoke(ICATHOS_READY_CHANNEL);
  },
});
