// The approved mockup's palette (icathos-mockup/README.md, plus the face colours its renderVals() uses).
// Every material in icathos/assets takes its colour from here, and a test checks that none uses anything else.

export const PALETTE = {
  // Night (backgrounds only: the preview page and the scene's sky).
  night: '#080a14',
  night2: '#0a0c18',
  skyTop: '#1a1f3d',

  // Stone. The README's three greys, plus the pillar and wall faces from renderVals().
  stone: '#34364a',
  stoneAlt: '#3a3c4c',
  stoneLight: '#4b4d5e',
  /** A pillar's top face in the mockup: the lit colour of carved stone. */
  stoneTop: '#5c5f72',
  /** A pillar's right (+i) face in the mockup; the light is calibrated against it. */
  stoneShadow: '#3a3b4a',
  /** The low wall's three faces in the mockup. */
  wall: '#55586c',
  wallSide: '#43455a',
  tileStroke: '#1d1f2c',
  underside: '#151724',
  moss: '#2f4a3c',

  // Workstations (renderVals desk()).
  deskSide: '#2a2f46',
  deskShadow: '#21253a',

  // Glow.
  cyan: '#3ee6ff',
  cyanDeep: '#2bb8d6',
  cyanDark: '#1b7f9c',
  cyanPale: '#9ff3ff',
  violet: '#a66bff',
  gold: '#f2c14e',

  // Units.
  claude: '#d9774f',
  codex: '#3fb8a8',
  /** The unit's face in the hood. */
  hood: '#1a1c28',
  outline: '#0b0d17',

  // Status.
  working: '#3ee6ff',
  needsYou: '#f2c14e',
  done: '#7ef0a8',
  paused: '#7f86a3',
} as const;

export type PaletteKey = keyof typeof PALETTE;

/** Every palette colour, lower-case "#rrggbb". */
export const PALETTE_HEX: ReadonlySet<string> = new Set(Object.values(PALETTE).map((c) => c.toLowerCase()));

export type UnitState = 'working' | 'needs-you' | 'done' | 'paused';
export type Provider = 'claude' | 'codex';

export const STATE_KEY: Record<UnitState, PaletteKey> = {
  working: 'working',
  'needs-you': 'needsYou',
  done: 'done',
  paused: 'paused',
};

export const PROVIDER_KEY: Record<Provider, PaletteKey> = { claude: 'claude', codex: 'codex' };
