/**
 * Posing the Icathos worker's skeleton from code: each pose is a few bones turned from where the
 * model rests, about the model's own axes (X across it, from its right to its left; Y up; Z the way it
 * faces). Bones are posed parents first, each turned as its parent already is, so "bend the forearm
 * forward" bends it forward whatever the upper arm has done. The walk is the model's own clip
 * (see unit.ts); everything else (sitting, typing, waiting on you, resting) is a pose here.
 */
import * as THREE from 'three';

/** A bone's turn from rest, in radians about the model's X, Y and Z (applied Z, then Y, then X). */
export type Turn = readonly [number, number, number];

/** Some bones turned, and how far the whole model drops (meters of its own, before it's scaled) to sit. */
export interface Pose {
  bones: Readonly<Record<string, Turn>>;
  drop: number;
}

/** The hips come down this far to sit on a seat: the model's hips are 0.53 m up, and it sits on its backside, a little below them. */
export const SIT_DROP = -0.45;

const LEGS_SEATED = {
  LeftUpLeg: [-1.45, 0, 0.08],
  RightUpLeg: [-1.45, 0, -0.08],
  LeftLeg: [1.45, 0, 0],
  RightLeg: [1.45, 0, 0],
} as const satisfies Record<string, Turn>;

/** Arms hanging at its sides (the model rests with them 45° out). */
const ARMS_DOWN = { LeftArm: [0.05, 0, -0.72], RightArm: [0.05, 0, 0.72] } as const satisfies Record<string, Turn>;

/** Arms forward, forearms out level to the keys. */
const ARMS_TYPING = {
  LeftArm: [-0.55, 0, -0.62],
  RightArm: [-0.55, 0, 0.62],
  LeftForeArm: [-1.05, 0, 0],
  RightForeArm: [-1.05, 0, 0],
} as const satisfies Record<string, Turn>;

/** Hands in its lap. */
const ARMS_LAP = {
  LeftArm: [-0.25, 0, -0.68],
  RightArm: [-0.25, 0, 0.68],
  LeftForeArm: [-0.95, 0, 0.25],
  RightForeArm: [-0.95, 0, -0.25],
} as const satisfies Record<string, Turn>;

/** Its right hand up, to be seen: it's waiting on you. */
const HAND_UP = { RightArm: [-0.15, 0, -2.25], RightForeArm: [0, 0, -0.35] } as const satisfies Record<string, Turn>;

/** The poses it can be in, by what it's doing and where. */
export const POSES = {
  /** On its feet: by a board agent's kiosk, or packing up to go. */
  stand: { bones: { ...ARMS_DOWN }, drop: 0 },
  /** On its feet at a kiosk, working it. */
  standTyping: { bones: { ...ARMS_TYPING, Spine01: [0.08, 0, 0] }, drop: 0 },
  standWaiting: { bones: { ...ARMS_DOWN, ...HAND_UP }, drop: 0 },
  /** In its chair, at the keys. */
  typing: { bones: { ...LEGS_SEATED, ...ARMS_TYPING, Spine01: [0.12, 0, 0], neck: [0.1, 0, 0] }, drop: SIT_DROP },
  /** In its chair, hands in its lap: resting, done, just starting. */
  seated: { bones: { ...LEGS_SEATED, ...ARMS_LAP, Spine01: [0.04, 0, 0] }, drop: SIT_DROP },
  /** In its chair with a hand up: it's waiting on you. */
  waiting: { bones: { ...LEGS_SEATED, ...ARMS_LAP, ...HAND_UP, Spine01: [-0.04, 0, 0] }, drop: SIT_DROP },
  /** Asleep (offline) or gone (exited): slumped in its chair, head down. */
  asleep: { bones: { ...LEGS_SEATED, ...ARMS_LAP, Spine01: [0.22, 0, 0], neck: [0.35, 0, 0] }, drop: SIT_DROP },
} as const satisfies Record<string, Pose>;

export type PoseName = keyof typeof POSES;

/** What a worker's status and seat make its pose. A kiosk is stood at; every other seat is sat in. */
export function poseFor(status: string, standing: boolean): PoseName {
  if (standing) return status === 'working' ? 'standTyping' : status === 'needs_input' ? 'standWaiting' : 'stand';
  if (status === 'working') return 'typing';
  if (status === 'needs_input') return 'waiting';
  if (status === 'offline' || status === 'exited') return 'asleep';
  return 'seated';
}

const euler = new THREE.Euler(0, 0, 0, 'XYZ');
const turn = new THREE.Quaternion();
const tmp = new THREE.Quaternion();

/**
 * One skeleton's bones, their rest, and how to put a pose on them. `root` is the model's scene: bones
 * are posed in its space, whatever is done to it from outside.
 */
export class Poser {
  /** The bones, parents before children. */
  readonly bones: THREE.Bone[] = [];
  readonly byName = new Map<string, THREE.Bone>();
  private readonly rest = new Map<THREE.Bone, { q: THREE.Quaternion; p: THREE.Vector3; s: THREE.Vector3 }>();
  /** Where the topmost bones' parents (the armature) turn, in the model's space. */
  private readonly top = new Map<THREE.Bone, THREE.Quaternion>();
  /** Each bone's turn in the model's space, as posed so far this time (kept, so posing allocates nothing). */
  private readonly world = new Map<THREE.Object3D, THREE.Quaternion>();

  constructor(root: THREE.Object3D) {
    root.updateMatrixWorld(true);
    const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    root.traverse((o) => {
      const b = o as THREE.Bone;
      if (!b.isBone) return;
      this.bones.push(b);
      this.byName.set(b.name, b);
      this.rest.set(b, { q: b.quaternion.clone(), p: b.position.clone(), s: b.scale.clone() });
      this.world.set(b, new THREE.Quaternion());
      if (!(b.parent as THREE.Bone | null)?.isBone) {
        // decompose, not setFromRotationMatrix: the armature is scaled, and a scaled matrix isn't a rotation.
        const q = new THREE.Quaternion();
        m.multiplyMatrices(toRoot, b.parent!.matrixWorld).decompose(p, q, s);
        this.top.set(b, q);
      }
    });
  }

  /** The bone's rest. */
  restOf(b: THREE.Bone) {
    return this.rest.get(b)!;
  }

  /**
   * Writes `pose` into `out` (a quaternion for each bone, in bone order): every bone at rest but the
   * ones it turns, and `extra` turns added on top (a typing hand's bob, a wave), as radians to add.
   */
  solve(pose: Pose, out: THREE.Quaternion[], extra?: Readonly<Record<string, Turn>>) {
    this.bones.forEach((b, i) => {
      const parent = this.top.get(b) ?? this.world.get(b.parent!)!;
      const q = out[i].copy(this.rest.get(b)!.q);
      const t = pose.bones[b.name];
      const x = extra?.[b.name];
      if (t || x) {
        euler.set((t?.[0] ?? 0) + (x?.[0] ?? 0), (t?.[1] ?? 0) + (x?.[1] ?? 0), (t?.[2] ?? 0) + (x?.[2] ?? 0));
        turn.setFromEuler(euler);
        // Turned about the model's axes, as its parent is posed: parent⁻¹ · turn · parent · rest.
        q.premultiply(tmp.copy(parent)).premultiply(turn).premultiply(tmp.copy(parent).invert());
      }
      this.world.get(b)!.copy(parent).multiply(q);
    });
  }
}
