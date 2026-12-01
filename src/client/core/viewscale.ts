import type * as THREE from 'three';
import type { Ctx } from './context';

/*
 * How much of the world the view takes in, for what's only worth drawing up close. Your own eyes are
 * always close; a view of another camera's (the commander view's orthographic one) is as wide as half its
 * height in meters. Past WIDE_VIEW there's no detail to see: people are stand-ins (features/figures), name
 * tags and units' shadows aren't drawn (features/workers, features/units), each of which is a draw call.
 * Zoomed in, those are drawn near where you look, but only for the nearest few (nearCut).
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

/**
 * Where "near" ends for things drawn only near where you're looking, at most `cap` of them: something at
 * distance d is near when d < the cut. With no more than `cap` within `radius`, the cut is `radius`; with
 * more (desks packed close, as on Icathos), it's pulled in to the nearest `cap` (fewer, on an exact tie).
 * `scratch` is reused so a frame allocates nothing.
 */
export function nearCut(distances: readonly number[], radius: number, cap: number, scratch: number[] = []): number {
  scratch.length = 0;
  for (const d of distances) if (d < radius) scratch.push(d);
  if (scratch.length <= cap) return radius;
  scratch.sort((a, b) => a - b);
  return scratch[cap];
}
