import type { Circle, Rect } from '../nav.js';
import { PROP_SIZE, boxFootprint } from './props.js';
import type { PropConfig } from './types.js';

/*
 * The pieces an icathos-style map can put up (MapConfig.props), and how much ground each takes, as
 * ./props.ts has the castle's and ./station-props.ts the station's. How each one looks is the
 * icathos builder's (world/icathos/, where each kind's placeholder shape is made in one place:
 * world/icathos/assets.ts, so the real models can take their place there).
 */

export const ICATHOS_PROP_KINDS = {
  /** A floating island: walkable ground `width` (x) by `length` (z), its top at the floor, rock hanging under it. */
  island: 'A floating island: the ground everything stands on',
  /** A walkway between two islands, `width` by `length` along `rotY`. */
  bridge: 'A walkway between islands',
  /** Open sky between the islands, `width` by `length`: nobody walks there (fenced off, and nothing drawn). */
  void: 'A drop between islands that nobody can walk into',
  /** The ruined arch workers arrive through (and leave by), facing `rotY`. */
  arch: 'The ruin arch workers arrive through',
  /** The obelisk beacon: the floor's status, and where workers waiting on you line up. */
  obelisk: 'The obelisk status beacon',
  /** An energy pylon. */
  pylon: 'An energy pylon',
  /** The gong a merged pull request rings (one per map). */
  gong: 'The merge gong',
} as const;
export type IcathosPropKind = keyof typeof ICATHOS_PROP_KINDS;

/**
 * The size of each piece, in meters (before `scale`), matched to the models coming for it (see the
 * build plan's asset table): what the placeholders are built to and what the models are fitted to.
 */
export const ICATHOS_SIZE = {
  /** How far the rock under an island hangs down. */
  islandDepth: 9,
  /** The arch: across its outside, its opening, how high, and how deep its pillars are. */
  arch: { width: 5.6, opening: 3.4, height: 5.4, depth: 1.2 },
  /** The obelisk: its stepped base, how high its shaft rises from it, and the crystal floating over it. */
  obelisk: { base: 3, shaft: 6, crystal: 0.55 },
  pylon: { radius: 0.5, height: 4.2 },
  /** A desk at each seat: across, and deep (half the table's width, so two back to back make the table). */
  desk: { width: 1.6, depth: 0.7 },
} as const;

/** What a prop takes on the ground: a box, a circle, or several boxes (an arch's pillars). */
export interface Footprint {
  rect?: Rect;
  circle?: Circle;
  rects?: Rect[];
}

/** How much ground an icathos prop takes: none for the ground itself (islands, bridges). */
export function icathosFootprint(p: PropConfig): Footprint | null {
  const s = p.scale ?? 1;
  const r = p.rotY ?? 0;
  switch (p.kind) {
    case 'void':
      return { rect: boxFootprint(p.x, p.z, p.width ?? 1, p.length ?? 1, r) };
    case 'arch': {
      const { width, opening, depth } = ICATHOS_SIZE.arch;
      const pillar = ((width - opening) / 2) * s;
      const off = ((opening + width) / 4) * s;
      return {
        rects: [-1, 1].map((side) => boxFootprint(p.x + Math.cos(r) * side * off, p.z - Math.sin(r) * side * off, pillar, depth * s, r)),
      };
    }
    case 'obelisk':
      return { rect: boxFootprint(p.x, p.z, ICATHOS_SIZE.obelisk.base * s, ICATHOS_SIZE.obelisk.base * s, r) };
    case 'pylon':
      return { circle: [p.x, p.z, (ICATHOS_SIZE.pylon.radius + 0.1) * s] };
    case 'gong':
      return { rect: boxFootprint(p.x, p.z, PROP_SIZE.gong.width, PROP_SIZE.gong.depth, r) };
    default:
      return null;
  }
}

/** Nothing on an icathos map hangs from a wall or a ceiling: everything stands on the ground. */
export function icathosTop(): number {
  return 0;
}
