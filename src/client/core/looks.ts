/*
 * This browser's own choices of how the office looks, kept in localStorage: how workers look (U, see
 * features/units) and the Icathos HUD (I, see features/icathos-hud). Until one is chosen, each follows the
 * building's map: Icathos units and the HUD on the Icathos map, the classic workers and no HUD elsewhere.
 */

/** How workers look here, once chosen (features/units/look.ts). */
export const LOOK_KEY = 'agent-office.worker-look';
/** Whether the Icathos HUD shows here, once chosen ('1' or '0'). */
export const HUD_KEY = 'agent-office.icathos.hud';

/** Forgets this browser's choices, so how workers look and the HUD follow the map again ("Back to classic"). */
export function followTheMap() {
  try {
    localStorage.removeItem(LOOK_KEY);
    localStorage.removeItem(HUD_KEY);
  } catch {
    // storage blocked: nothing was kept either
  }
}
