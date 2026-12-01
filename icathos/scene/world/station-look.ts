// How a workstation looks in each state. Pure, so the "glows while working, pulses on needs-you, green
// when done" rules are tested without a GPU.
//   idle       dim top, no screen, no glow
//   working    cyan top, hologram on, steady glow
//   needs you  gold top and glow that pulse (steady and brighter with reduced motion)
//   done       green top, a calm green glow
//   paused     grey top, faint, no screen
import { PALETTE, STATE_COLOR, type UnitState } from '../palette.js';

export interface StationLook {
  /** The desk top's colour. */
  top: string;
  /** Hologram opacity (0 hides it). */
  screen: number;
  /** The glow over the desk. */
  glow: number;
  /** The glow on the ground round it. */
  floor: number;
  /** Whether this look changes with time (the needs-you pulse). */
  pulsing: boolean;
}

/** The needs-you pulse, 0..1, about once a second. */
export function pulse(seconds: number): number {
  return 0.5 + 0.5 * Math.sin(seconds * Math.PI * 2 * 1.1);
}

export function stationLook(state: UnitState | null, seconds: number, reducedMotion: boolean): StationLook {
  switch (state) {
    case null:
      return { top: PALETTE.deskIdle, screen: 0, glow: 0, floor: 0, pulsing: false };
    case 'working':
      return { top: STATE_COLOR.working, screen: 0.55, glow: 0.42, floor: 0.32, pulsing: false };
    case 'needs-you': {
      if (reducedMotion) return { top: STATE_COLOR['needs-you'], screen: 0.6, glow: 0.75, floor: 0.45, pulsing: false };
      const p = pulse(seconds);
      return { top: STATE_COLOR['needs-you'], screen: 0.45 + 0.25 * p, glow: 0.3 + 0.6 * p, floor: 0.2 + 0.35 * p, pulsing: true };
    }
    case 'done':
      return { top: STATE_COLOR.done, screen: 0.3, glow: 0.3, floor: 0.24, pulsing: false };
    case 'paused':
      return { top: STATE_COLOR.paused, screen: 0, glow: 0.08, floor: 0.06, pulsing: false };
  }
}

/** A station's conduit from the obelisk: brightest while work flows through it, faint when idle or paused. */
export function conduitOpacity(state: UnitState | null): number {
  return state === 'working' ? 0.85 : state === 'needs-you' ? 0.7 : state === 'done' ? 0.5 : state === 'paused' ? 0.22 : 0.3;
}
