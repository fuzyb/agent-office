// The war table, where units gather for a stand-up: a carved stone table on a block base, built from the Art desk's
// kit materials (icathos/assets/materials.ts and the mockup's palette; no colour of its own), at its scene-local place
// (layout.ts WAR_TABLE). Its top carries a plan that lights up (cyan, like the conduits) only while a stand-up the
// track stream reports is running there; otherwise it is plain stone. The light breathes gently, and holds still with
// reduced motion. It changes only when told (setRunning), never by a clock of its own.
import * as THREE from 'three';
import { PX, material } from '../../assets/index.js';
import { WAR_TABLE } from '../layout.js';

export interface WarTable {
  group: THREE.Group;
  setRunning(running: boolean): void;
  readonly running: boolean;
  update(seconds: number, reducedMotion: boolean): void;
  /** Where its caption sits (the top of the table, in world space). */
  anchor(): THREE.Vector3;
}

const TOP = 6;

export function createWarTable(): WarTable {
  const t = WAR_TABLE;
  const group = new THREE.Group();
  group.name = 'war-table';
  group.position.set(t.i + t.w / 2, 0, t.j + t.d / 2);
  const height = t.h * PX;
  const box = (w: number, h: number, d: number, y: number, mat: THREE.Material, name: string) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.y = y + h / 2;
    m.name = name;
    group.add(m);
    return m;
  };
  // a narrower plinth, then the slab: the same stones as the desks and the low wall
  box(t.w * 0.7, height - TOP * PX, t.d * 0.6, 0, material('deskSide'), 'war-table-base');
  box(t.w, TOP * PX, t.d, height - TOP * PX, material('stoneTop'), 'war-table-top');
  // the plan on its top: dark until a stand-up runs, then lit like the conduits
  const planGeometry = new THREE.PlaneGeometry(t.w * 0.82, t.d * 0.7);
  planGeometry.rotateX(-Math.PI / 2);
  const plan = new THREE.Mesh(planGeometry, material('deskShadow'));
  plan.position.y = height + 0.004;
  plan.name = 'war-table-plan';
  group.add(plan);
  const glowGeometry = new THREE.PlaneGeometry(t.w * 0.82, t.d * 0.7);
  glowGeometry.rotateX(-Math.PI / 2);
  const glow = new THREE.Mesh(glowGeometry, material('cyan', 'holo').clone());
  glow.position.y = height + 0.008;
  glow.name = 'war-table-glow';
  glow.visible = false;
  group.add(glow);
  // a thin ring of light round the table's foot while it runs: the gathering reads at a glance
  const ringGeometry = new THREE.RingGeometry(Math.max(t.w, t.d) * 0.78, Math.max(t.w, t.d) * 0.84, 48);
  ringGeometry.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeometry, material('cyanDeep', 'holo').clone());
  ring.position.y = 0.01;
  ring.scale.set(1, 1, t.d / t.w + 0.35);
  ring.name = 'war-table-ring';
  ring.visible = false;
  group.add(ring);

  let running = false;
  return {
    group,
    get running() {
      return running;
    },
    setRunning(next) {
      running = next;
      glow.visible = next;
      ring.visible = next;
    },
    update(seconds, reducedMotion) {
      if (!running) return;
      const k = reducedMotion ? 0.55 : 0.45 + 0.15 * Math.sin(seconds * 1.6);
      (glow.material as THREE.MeshBasicMaterial).opacity = k;
      (ring.material as THREE.MeshBasicMaterial).opacity = k * 0.8;
    },
    anchor() {
      return new THREE.Vector3(t.i + t.w / 2, height, t.j + t.d / 2);
    },
  };
}
