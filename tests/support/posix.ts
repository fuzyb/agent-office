// The tests that only work on a POSIX system, skipped on Windows (where they'd fail, or worse) with why.
//
// These tests stand in for the CLIs the office runs (claude, codex, dsh, gh, npm…) with `#!` scripts
// that have no extension. Windows can't run those: a test that runs one by its path fails, and one that
// puts it first on PATH (`gh`, `npm`) has Windows skip it and find the real one, which then runs with the
// account's own sign-in (a real `gh pr create`, a real `npm`). So on Windows these don't run at all;
// everywhere else (Linux CI, macOS) they run exactly as before.
import test from 'node:test';

/** Why the test can't run here, or false where it can. */
export const POSIX_ONLY: string | false =
  process.platform === 'win32' ? "POSIX only: its stand-in CLIs are #! scripts, which Windows can't run (and on PATH, Windows would run the real CLI instead)" : false;

type Fn = (...args: never[]) => unknown;

/** node:test's `test`, skipped with POSIX_ONLY's reason on Windows. Called as test(name, fn) or test(name, options, fn). */
export const posixTest = ((name: string, a: Fn | Record<string, unknown>, b?: Fn) =>
  typeof a === 'function'
    ? test(name, { skip: POSIX_ONLY }, a as Parameters<typeof test>[2])
    : test(name, { ...a, skip: (a.skip as string | boolean | undefined) || POSIX_ONLY }, b as Parameters<typeof test>[2])) as unknown as typeof test;
