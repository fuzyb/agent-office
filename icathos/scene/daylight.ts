// Day and night on the map, following the owner's clock, and the obelisk brightening as the work lands. Pure, so it
// is tested in Node.
//
// The approved mockup's sky is already a deep night blue: that is the map's DAY look, kept exactly (so a daytime
// screenshot is unchanged). Night is darker, with brighter stars and a dimmer light; dawn and dusk add a warm tint.
// The hour is the owner's local time (the time zone of the machine the app runs on, or ?tz=), re-read once a minute.
// Nothing animates by itself: the look steps with the clock, so it is the same with reduced motion.
//
// The obelisk's energy is the share of the snapshot's tasks that are done: it brightens only when a task lands (an
// event), never by itself. With no tasks there is nothing to measure, and the kit's default (full) is kept.

export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk';

export interface Daylight {
  phase: DayPhase;
  /** The sky gradient: centre and edge colours (#rrggbb). */
  skyInner: string;
  skyOuter: string;
  /** The haze under the island. */
  haze: string;
  hazeOpacity: number;
  /** Multiplies the stars' own opacities. */
  stars: number;
  /** Multiplies the scene lights' intensities (1 = the kit's calibrated light). */
  light: number;
}

type Key = { at: number } & Omit<Daylight, 'phase'>;

/** The day's keyframes, by hour. 08:00 to 17:00 is the mockup's own look, exactly. */
export const DAY_KEYS: readonly Key[] = [
  { at: 0, skyInner: '#080a1d', skyOuter: '#020307', haze: '#4a3cc4', hazeOpacity: 0.1, stars: 1.6, light: 0.58 },
  { at: 5, skyInner: '#080a1d', skyOuter: '#020307', haze: '#4a3cc4', hazeOpacity: 0.1, stars: 1.6, light: 0.58 },
  { at: 6.5, skyInner: '#2a2346', skyOuter: '#0a0a16', haze: '#ff9a6b', hazeOpacity: 0.18, stars: 0.7, light: 0.88 },
  { at: 8, skyInner: '#1a1f3d', skyOuter: '#070912', haze: '#a66bff', hazeOpacity: 0.16, stars: 1, light: 1 },
  { at: 17, skyInner: '#1a1f3d', skyOuter: '#070912', haze: '#a66bff', hazeOpacity: 0.16, stars: 1, light: 1 },
  { at: 18.5, skyInner: '#2b1f45', skyOuter: '#0a0814', haze: '#ff7ab0', hazeOpacity: 0.18, stars: 0.85, light: 0.9 },
  { at: 20, skyInner: '#080a1d', skyOuter: '#020307', haze: '#4a3cc4', hazeOpacity: 0.1, stars: 1.6, light: 0.58 },
  { at: 24, skyInner: '#080a1d', skyOuter: '#020307', haze: '#4a3cc4', hazeOpacity: 0.1, stars: 1.6, light: 0.58 },
];

export function dayPhase(hour: number): DayPhase {
  const h = ((hour % 24) + 24) % 24;
  if (h < 5.5 || h >= 20) return 'night';
  if (h < 7.5) return 'dawn';
  if (h < 17.5) return 'day';
  return 'dusk';
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: string, b: string, t: number) => {
  const [x, y] = [hex(a), hex(b)];
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const round = (v: number) => Math.round(v * 1000) / 1000;

/** The look at an hour of the day (0 to 24, fractional), between the two keyframes around it. */
export function daylightAt(hour: number): Daylight {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < DAY_KEYS.length - 2 && DAY_KEYS[i + 1].at <= h) i++;
  const [a, b] = [DAY_KEYS[i], DAY_KEYS[i + 1]];
  const t = b.at === a.at ? 0 : (h - a.at) / (b.at - a.at);
  return {
    phase: dayPhase(h),
    skyInner: mix(a.skyInner, b.skyInner, t),
    skyOuter: mix(a.skyOuter, b.skyOuter, t),
    haze: mix(a.haze, b.haze, t),
    hazeOpacity: round(lerp(a.hazeOpacity, b.hazeOpacity, t)),
    stars: round(lerp(a.stars, b.stars, t)),
    light: round(lerp(a.light, b.light, t)),
  };
}

/** The hour (0 to 24, fractional, to the minute) on the owner's clock at `epochMs`, in `timeZone`. */
export function ownerHour(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(epochMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get('hour') + get('minute') / 60;
}

/**
 * Where the hour comes from: `?hour=` (0 to 24) pins it (screenshots, previews); a manual clock (tests) pins it at
 * midday; otherwise the owner's clock, in `?tz=` or this machine's time zone.
 */
export function hourSource(search: string, manualClock: boolean, defaultTimeZone: string): { pinned: number } | { timeZone: string } {
  const params = new URLSearchParams(search);
  const asked = params.get('hour');
  if (asked !== null && asked !== '' && Number.isFinite(Number(asked)) && Number(asked) >= 0 && Number(asked) <= 24) return { pinned: Number(asked) };
  if (manualClock) return { pinned: 13 };
  const tz = params.get('tz');
  if (tz) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return { timeZone: tz };
    } catch {
      // an unknown zone: this machine's
    }
  }
  return { timeZone: defaultTimeZone };
}

/** The obelisk's energy: the share of tasks done (0 to 1), or null with no tasks (the kit's default is kept). */
export function obeliskEnergy(tasks: readonly { readonly column: string }[]): number | null {
  if (!tasks.length) return null;
  return tasks.filter((t) => t.column === 'done').length / tasks.length;
}

/** One step of the energy towards its target: eased over about two seconds, at once with reduced motion. */
export function easeEnergy(current: number, target: number, dtSeconds: number, reducedMotion: boolean): number {
  if (reducedMotion || dtSeconds <= 0) return reducedMotion ? target : current;
  const k = 1 - Math.exp(-dtSeconds * 2);
  const next = current + (target - current) * k;
  return Math.abs(target - next) < 0.001 ? target : next;
}
