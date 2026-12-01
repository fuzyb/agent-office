import type * as THREE from 'three';
import type { Ctx } from './context';

/*
 * How much of the world the view takes in, for what's only worth drawing up close. Your own eyes are
 * always close; a view of another camera's (the commander view's orthographic one) is as wide as half its
 * height in meters. Past WIDE_VIEW there's no detail to see: people are stand-ins (features/figures), name
 * tags and units' shadows aren't drawn (features/workers, features/units), each of which is a draw call.
 */

/** A view this wide or wider (half its height, meters) is "wide": nothing in it is drawn in detail. */
export const WIDE_VIEW = 20;

/** Half the view's height in meters: 0 through your own eyes (or any camera that isn't orthographic). */
export function viewHalfHeight(ctx: Pick<Ctx, 'view' | 'camera'>): number {
  const eye = ctx.view.camera(ctx.camera) as THREE.Camera;
  if (eye === ctx.camera) return 0;
  const ortho = eye as THREE.OrthographicCamera;
  return ortho.isOrthographicCamera ? ortho.top / ortho.zoom : 0;
}

/** Whether the view is wide (see WIDE_VIEW). */
export const wideView = (ctx: Pick<Ctx, 'view' | 'camera'>) => viewHalfHeight(ctx) >= WIDE_VIEW;
