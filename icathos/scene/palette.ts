// The approved mockup's palette (icathos-mockup/README.md). Every colour in the scene and the HUD comes from here.

export const PALETTE = {
  night: '#080a14',
  night2: '#0a0c18',
  skyTop: '#1a1f3d',
  skyBottom: '#070912',
  star: '#cfd6ff',

  stone: '#34364a',
  stoneAlt: '#3a3c4c',
  stoneLight: '#4b4d5e',
  stoneTop: '#5c5f72',
  stoneShadow: '#3a3b4a',
  tileStroke: '#1d1f2c',
  moss: '#2f4a3c',
  mossLight: '#3d5e4b',
  underside: '#151724',
  underside2: '#0f111c',

  deskSide: '#2a2f46',
  deskShadow: '#21253a',
  deskIdle: '#2c3a55',

  cyan: '#3ee6ff',
  cyanDeep: '#2bb8d6',
  cyanDark: '#1b7f9c',
  cyanPale: '#9ff3ff',
  violet: '#a66bff',
  gold: '#f2c14e',

  claude: '#d9774f',
  codex: '#3fb8a8',
  /** The usage bars' fills, a shade lighter than the cloaks (as in the mockup). */
  claudeBar: '#e0875c',
  codexBar: '#5fd4c4',

  text: '#e7e9f3',
  textDim: '#9aa0b8',
  textSoft: '#c9cde0',
} as const;

/**
 * The states the map shows in Stage 2, from the event feed only: working, needs you and done (Sky's decision,
 * fuzyb/ai-operations-hq#26 7320139175). Pause is Stage 3: there is no paused colour. A unit in any other
 * reported state (paused, or anything unrecognised) shows no state at all: no ring colour and a dark station.
 */
export type ShownState = 'working' | 'needs-you' | 'done';
export const SHOWN_STATES: readonly ShownState[] = ['working', 'needs-you', 'done'];

/** The state to show for a reported one, or null when Stage 2 shows none for it. */
export function shownState(reported: string | null | undefined): ShownState | null {
  return (SHOWN_STATES as readonly string[]).includes(reported ?? '') ? (reported as ShownState) : null;
}

export const STATE_COLOR: Record<ShownState, string> = {
  working: '#3ee6ff',
  'needs-you': '#f2c14e',
  done: '#7ef0a8',
};

export const STATE_LABEL: Record<ShownState, string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
};

export type Provider = 'claude' | 'codex';

export const PROVIDER_COLOR: Record<Provider, string> = { claude: PALETTE.claude, codex: PALETTE.codex };
export const PROVIDER_LABEL: Record<Provider, string> = { claude: 'Claude', codex: 'Codex' };
