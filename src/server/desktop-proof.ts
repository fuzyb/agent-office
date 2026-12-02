// The desktop proof (S4-M4): a secret only the office's own machine has, so "from the Icathos desktop
// app" can't be claimed through a reverse proxy or an SSH tunnel, where every remote browser also
// arrives over loopback.
//
// - At every office start, a fresh random key (32 bytes) is written to `<data folder>/desktop-proof.key`,
//   replacing the last one. It is written to a temporary file opened exclusively with mode 0600, then
//   renamed into place.
// - Who can read it:
//   - POSIX: mode 0600, so only the office's own user (and root).
//   - Windows: Node can't set ACLs. Mode 0600 only clears the read-only bit there. The file inherits
//     the data folder's ACL, which under the user's profile is normally that user, SYSTEM and
//     Administrators. Tightening it further (e.g. `icacls` with inheritance removed) would mean
//     running a system tool. This module doesn't; it is noted for the owner.
// - The Icathos desktop shell reads it in its MAIN process and sends it as `x-icathos-desktop-proof`.
//   It never reaches the renderer.
// - The route compares it in constant time (`matches`).
// - The key is never logged, sent to a browser, or put in a response.

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { closeSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';

export const DESKTOP_PROOF_FILE = 'desktop-proof.key';
export const DESKTOP_PROOF_HEADER = 'x-icathos-desktop-proof';

export interface DesktopProof {
  /** Whether `presented` is this office's current key. Constant time; false for anything but the exact key. */
  matches(presented: unknown): boolean;
  /** Where the key is, for the desktop shell to read (the path is not secret; the contents are). */
  readonly file: string;
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/**
 * Writes a fresh key for this office run and returns the checker. When the key can't be written, the
 * checker matches nothing, so desktop-only commands are refused (fail closed).
 */
export function createDesktopProof(dataDir: string): DesktopProof {
  const file = path.join(dataDir, DESKTOP_PROOF_FILE);
  const key = randomBytes(32).toString('base64url');
  let ok = false;
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, key);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    ok = true;
  } catch (err) {
    rmSync(tmp, { force: true });
    console.error(`agent-office: couldn't write the desktop proof (${(err as NodeJS.ErrnoException).code ?? 'error'}); desktop-only Icathos commands will be refused`);
  }
  const want = digest(key);
  return {
    file,
    matches(presented) {
      // Hash both sides, so the comparison is constant time whatever the length presented.
      const got = digest(typeof presented === 'string' ? presented : '');
      return ok && typeof presented === 'string' && presented.length > 0 && timingSafeEqual(got, want);
    },
  };
}
