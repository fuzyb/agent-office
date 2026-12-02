// The recording script's hour sweep argument (record.ts): "<from>-<to>" in hours on the owner's clock, for
// example "6-30" for 06:00 to 06:00 the next day (hours past 24 wrap). Kept apart from record.ts so it is tested
// without starting a browser.

/** "<from>-<to>" as two hours; undefined for no argument; throws for anything else, so a typo never records a plain day. */
export function parseHours(arg: string | undefined): [number, number] | undefined {
  if (arg === undefined || arg === '') return undefined;
  const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(arg);
  if (!m) throw new Error(`hours must look like 6-30 (from-to, in hours), not ${JSON.stringify(arg)}`);
  const from = Number(m[1]);
  const to = Number(m[2]);
  if (!(to > from) || to - from > 48) throw new Error(`hours must run forwards by at most 48 h, not ${JSON.stringify(arg)}`);
  return [from, to];
}
