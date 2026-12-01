/**
 * One Icathos worker unit: a copy of Sky's rigged worker (src/client/models/icathos/), posed from code
 * at its desk (pose.ts) and walking with the model's own clip on its way in and out.
 *
 * The walk clip is a bit odd up close, so it's played a little slower than it was made, eased in and out
 * over a third of a second, smoothed bone by bone, and not played at all for a unit near your camera:
 * that one glides along on its feet with a small bob instead. Every copy shares the one geometry, the
 * one texture and the one material (see SkeletonUtils.clone in world/models.ts); each has only its own
 * bones.
 */
import * as THREE from 'three';
import type { Model } from '../../world/models';
import { POSES, Poser, type PoseName, type Turn } from './pose';

/** How fast the walk clip plays, against how it was made. */
export const WALK_SPEED = 0.85;
/** How quickly the walk comes and goes (1/s): about a third of a second either way. */
const WALK_EASE = 6;
/** How quickly each bone follows where it's headed (1/s): smoothing out the clip's jerks and the change between poses. */
const SMOOTH = 14;

/** How a unit is to move this frame (see Units in index.ts). */
export interface UnitFrame {
  pose: PoseName;
  /** Walking in or out (Worker.walking). */
  walking: boolean;
  /** Near enough to your camera that the walk clip shows its oddness: glide instead. */
  closeUp: boolean;
  /** 'full'; 'reduced' (the system asks for less motion: no bob, wave or breathing); 'lite' (no easing either, and only the walk animates). */
  motion: 'full' | 'reduced' | 'lite';
}

const scratchQ = new THREE.Quaternion();
/** The middle of the visor at rest, in the model's own space (it's 1.2 m tall, facing +Z). */
const VISOR = [0, 0.92, 0.14] as const;
/**
 * How much bigger than it was made it's drawn: the office's seats are sized for the classic worker, whose
 * head clears the laptop on the desk, and at 1.2 m the unit's didn't.
 */
export const UNIT_SCALE = 1.35;

export class Unit {
  /** This copy's scene, to put under the worker's root. */
  readonly scene: THREE.Object3D;
  readonly mesh: THREE.SkinnedMesh;
  /** The head, which the visor glow follows. */
  readonly head: THREE.Bone;
  private readonly poser: Poser;
  private readonly mixer: THREE.AnimationMixer;
  private readonly walk: THREE.AnimationAction | null;
  /** Where each bone is headed this frame, and where it's shown (eased toward it), in the poser's bone order. */
  private readonly target: THREE.Quaternion[];
  private readonly shown: THREE.Quaternion[];
  private walkW = 0;
  private drop = 0;
  /** Its own phase, so a room of them doesn't type, breathe or wave in step. */
  private readonly phase = Math.random() * Math.PI * 2;
  private first = true;
  private readonly visorAt: THREE.Vector3;

  constructor(model: Model, material: THREE.Material) {
    this.scene = model.scene;
    this.scene.scale.setScalar(UNIT_SCALE);
    let mesh: THREE.SkinnedMesh | null = null;
    this.scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      mesh ??= m;
      m.material = material;
      m.castShadow = true;
      m.receiveShadow = true;
      // Posed and walked about by bones, its bounds aren't where they were made: never culled away while in view.
      m.frustumCulled = false;
    });
    if (!mesh) throw new Error('the worker model has no skinned mesh');
    this.mesh = mesh;
    this.poser = new Poser(this.scene);
    this.head = this.poser.byName.get('Head') ?? this.poser.bones[0];
    // The middle of its visor, the glowing face under the hood, in the head's own space (taken at rest).
    this.scene.updateMatrixWorld(true);
    this.visorAt = this.head.worldToLocal(this.scene.localToWorld(new THREE.Vector3(...VISOR)));
    this.target = this.poser.bones.map(() => new THREE.Quaternion());
    this.shown = this.poser.bones.map((b) => b.quaternion.clone());
    this.mixer = new THREE.AnimationMixer(this.scene);
    const clip = model.clips.find((c) => /walk/i.test(c.name)) ?? model.clips[0];
    this.walk = clip ? this.mixer.clipAction(clip) : null;
    this.walk?.play();
  }

  /** Where the middle of its visor is now, in the world. */
  visor(out: THREE.Vector3): THREE.Vector3 {
    return this.head.localToWorld(out.copy(this.visorAt));
  }

  /** How much of the walk clip is in its pose now: 0 sitting or standing, 1 walking. */
  get walkWeight(): number {
    return this.walkW;
  }

  /** Whether it casts a shadow (not in lite mode). */
  set shadows(on: boolean) {
    this.mesh.castShadow = on;
  }

  update(dt: number, t: number, f: UnitFrame) {
    const lite = f.motion === 'lite';
    const still = f.motion !== 'full';
    const snap = lite || this.first;
    this.first = false;
    this.poser.solve(POSES[f.pose], this.target, still ? undefined : this.extra(f.pose, t));
    const wantWalk = f.walking && !f.closeUp && this.walk ? 1 : 0;
    this.walkW = snap ? wantWalk : this.walkW + (wantWalk - this.walkW) * (1 - Math.exp(-WALK_EASE * dt));
    if (this.walkW < 0.001) this.walkW = 0;
    const bones = this.poser.bones;
    if (this.walkW > 0) {
      // The clip writes its pose into the bones; this frame's is the pose, blended toward the clip's by walkW.
      this.mixer.update(dt * WALK_SPEED);
      bones.forEach((b, i) => {
        const rest = this.poser.restOf(b);
        this.target[i].slerp(scratchQ.copy(b.quaternion), this.walkW);
        b.position.lerpVectors(rest.p, b.position, this.walkW);
        b.scale.lerpVectors(rest.s, b.scale, this.walkW);
      });
    } else {
      for (const b of bones) {
        const rest = this.poser.restOf(b);
        b.position.copy(rest.p);
        b.scale.copy(rest.s);
      }
    }
    const k = snap ? 1 : 1 - Math.exp(-SMOOTH * dt);
    bones.forEach((b, i) => b.quaternion.copy(this.shown[i].slerp(this.target[i], k)));
    // Sitting down drops it onto the seat; gliding up close it bobs a little as it goes.
    const glide = f.walking && f.closeUp && !still ? Math.abs(Math.sin(t * 8 + this.phase)) * 0.025 : 0;
    const drop = POSES[f.pose].drop + glide;
    this.drop = snap ? drop : this.drop + (drop - this.drop) * (1 - Math.exp(-10 * dt));
    this.scene.position.y = this.drop * UNIT_SCALE;
  }

  /** What moves on top of a pose: fingers on the keys, a wave, and breathing. */
  private extra(pose: PoseName, t: number): Record<string, Turn> {
    const p = this.phase;
    const breathe = Math.sin(t * 1.7 + p) * 0.02;
    switch (pose) {
      case 'typing':
      case 'standTyping': {
        const a = Math.sin(t * 15 + p) * 0.07;
        return { LeftForeArm: [a, 0, 0], RightForeArm: [-a, 0, 0], Spine02: [breathe, 0, 0], Head: [Math.sin(t * 0.9 + p) * 0.04, Math.sin(t * 0.6 + p) * 0.08, 0] };
      }
      case 'waiting':
      case 'standWaiting':
        return { RightForeArm: [0, 0, Math.sin(t * 7 + p) * 0.4], Spine02: [breathe, 0, 0] };
      default:
        return { Spine02: [breathe, 0, 0] };
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.scene);
    this.scene.removeFromParent();
  }
}
