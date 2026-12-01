/**
 * People far off in a view that isn't your own eyes (the commander view): a simple figure each, in their
 * own colours, instead of the dozen-odd meshes of a Person (its limbs, face, hair and what it's holding).
 * Every stand-in is one of two instanced meshes, a body and a head, so all of them together are two draw
 * calls, however many people there are. Near where you're looking, and whenever you're looking through
 * your own eyes, everyone is drawn in full as before; their name tags are theirs throughout.
 *
 * Who: you, everyone else on the floor, and the map's herald and the guard who walks workers out.
 */
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import type { Parts } from '../../core/parts';
import type { Person } from '../../world/character';
import { toon } from '../../world/toon';

/** Further than this from where you're looking (meters), someone is a stand-in (in a view not your own). */
export const FIGURE_NEAR = 14;
/** A view this wide or wider (half its height, meters) shows nobody in full: there's no detail to see. */
export const FIGURE_WIDE = 20;
/** The most stand-ins at once. */
const MAX = 64;

/**
 * Whether someone is drawn as a stand-in: only in a view that isn't your own eyes (`other`), when it's wide
 * (`halfHeight`, meters) or they're far from where it's looking (`distance`, meters).
 */
export function standIn(other: boolean, halfHeight: number, distance: number): boolean {
  return other && (halfHeight >= FIGURE_WIDE || distance > FIGURE_NEAR);
}

/** Its shirt's and its skin's colours (the torso is the body's first part, the head's sphere its head's first). */
function colours(p: Person): { shirt: THREE.Color; skin: THREE.Color } {
  const torso = p.body.children[0] as THREE.Mesh | undefined;
  const head = p.body.children[1]?.children[0] as THREE.Mesh | undefined;
  const of = (m: THREE.Mesh | undefined, fallback: string) => ((m?.material as THREE.MeshToonMaterial | undefined)?.color ?? new THREE.Color(fallback)).clone();
  return { shirt: of(torso, '#4f86f7'), skin: of(head, '#f1c27d') };
}

export function installFigures(ctx: Ctx, parts: Pick<Parts, 'me' | 'peers' | 'worlds'>) {
  const make = (geo: THREE.BufferGeometry) => {
    const m = new THREE.InstancedMesh(geo, toon('#ffffff'), MAX);
    m.count = 0;
    m.frustumCulled = false;
    // Small and far off: no shadow, no outline.
    m.castShadow = false;
    m.userData.outlineParameters = { visible: false };
    ctx.scene.add(m);
    return m;
  };
  // Standing on its feet at the person's spot: a body to the shoulders, a head on it (a Person's proportions).
  const bodies = make(new THREE.CapsuleGeometry(0.27, 0.62, 4, 10).translate(0, 0.62, 0));
  const heads = make(new THREE.SphereGeometry(0.34, 12, 10).translate(0, 1.32, 0));
  bodies.name = 'figures-bodies';
  heads.name = 'figures-heads';
  const known = new WeakMap<Person, { shirt: THREE.Color; skin: THREE.Color }>();
  /** Everyone made a stand-in last frame, to draw in full again the moment they're not. */
  let hidden = new Set<Person>();
  const m = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();

  const shown = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (!p.visible) return false;
      if (p === ctx.scene) return true;
    }
    return false;
  };

  function people(): Person[] {
    const w = parts.worlds.world();
    const out: Person[] = [parts.me];
    for (const r of parts.peers.remotes.values()) out.push(r.person);
    if (w.herald) out.push(w.herald.person);
    if (w.escort) out.push(w.escort.guard);
    return out;
  }

  // Once everyone has moved, before the frame is drawn.
  ctx.ticks.add('hud', () => {
    const eye = ctx.view.camera(ctx.camera);
    const other = eye !== ctx.camera;
    const half = other && (eye as THREE.OrthographicCamera).isOrthographicCamera ? (eye as THREE.OrthographicCamera).top / (eye as THREE.OrthographicCamera).zoom : 0;
    const focus = ctx.view.focus(ctx.camera.position);
    const now = new Set<Person>();
    let n = 0;
    if (other) {
      for (const p of people()) {
        if (n >= MAX || !shown(p.root)) continue;
        p.root.getWorldPosition(at);
        if (!standIn(true, half, Math.hypot(at.x - focus.x, at.z - focus.z))) continue;
        now.add(p);
        p.body.visible = false;
        let c = known.get(p);
        if (!c) known.set(p, (c = colours(p)));
        p.root.matrixWorld.decompose(at, q, s);
        m.compose(at, q, s);
        bodies.setMatrixAt(n, m);
        heads.setMatrixAt(n, m);
        bodies.setColorAt(n, c.shirt);
        heads.setColorAt(n, c.skin);
        n++;
      }
    }
    // Anyone who was a stand-in and isn't any more is drawn in full again.
    for (const p of hidden) if (!now.has(p)) p.body.visible = true;
    hidden = now;
    for (const mesh of [bodies, heads]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  });

  return {
    /** How many people are stand-ins this frame (for the checks). */
    count: () => hidden.size,
  };
}
