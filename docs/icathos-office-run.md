# Office identity: `office-run.json` and `instance` on `/api/health`

L1 of the Icathos one-click launcher. It lets the launcher tell **its own office, already running**, from
**something else on the port**, before it starts anything. The launcher's decision itself (attach, spawn or
refuse) is *planned (L3)*. This page is the format L3 reads with its own parser.

## What the office does

| When | What |
| --- | --- |
| At start, before it listens | Picks a random **instance id**: 16 random bytes, as 32 lowercase hex characters. It isn't derived from the desktop proof or any other secret. |
| From the moment it listens | `GET /api/health` (public, as before) answers `{"ok":true,"instance":"<32 hex>"}`. It used to answer `{"ok":true}`. Readers that check the status or `ok` are unchanged. |
| Right after it listens | Writes `desktop-proof.key` (see below), then `office-run.json`, both in the office's data folder (`<home>/.agent-office`). |
| On a clean shutdown (Ctrl+C, or SIGTERM for a restart) | Removes `office-run.json`, but only if the file still holds this run's instance. `desktop-proof.key` stays, as before. |

A crash leaves `office-run.json` behind. Its `pid` is then dead (or reused by another program), and its
`instance` no longer matches what anything on the port answers, so a reader must check both.

## The file

`<data folder>/office-run.json`, one line of JSON ending in a newline, exactly these four keys in this order:

```json
{"pid":12345,"port":4610,"instance":"0123456789abcdef0123456789abcdef","startedAt":"2026-12-08T10:00:00.000Z"}
```

| Key | Type | Meaning |
| --- | --- | --- |
| `pid` | integer | The office's Node process id. |
| `port` | integer | The port the office is listening on (the real one, also when started with port 0). |
| `instance` | string, `^[0-9a-f]{32}$` | This run's id. The same value `/api/health` answers. |
| `startedAt` | string, ISO 8601 UTC (`Date.prototype.toISOString`) | When the office started listening. |

It is written to a temporary file in the same folder, opened exclusively with mode 0600, then renamed into
place, so a reader never sees half a file. A reader should still refuse anything that isn't exactly this
shape.

## The desktop proof is written after listen

Before L1, `createCore` wrote a fresh `desktop-proof.key` before the office listened. A second office started
on the same data folder (a repeat click, or a second Electron) then died on `EADDRINUSE`, but had already
replaced the key file, so the running office's desktop-only commands were refused until it restarted.

Now `startServer` creates the proof inside `withDesktopProofHeld` (`src/server/desktop-proof.ts`): the key stays
in memory, and `publish()` writes it once the office is listening. Until then the checker matches nothing
(fail closed). A second office that can't listen writes neither file, and the running office's
`desktop-proof.key` and `office-run.json` stay byte-identical (`tests/office-run.test.ts`). A proof created
outside `withDesktopProofHeld` is written at once, as before.

## Security

- **No new route.** `/api/health` gains one field. It reveals only that an office restarted.
- **Nothing secret** is in `office-run.json` or the `instance`: no key, path, account or token.
- **Known limit:** a program running as the same user can read `office-run.json` and answer the same instance
  on the port. That is the same limit as the desktop proof: same-user programs are trusted.
