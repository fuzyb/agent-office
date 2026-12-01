import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { FloorPalette } from '../../../shared/floors';
import { KIOSK, STATION_AGENT, deskSeat, type DeskDef } from '../../../shared/layout';
import { BENCH_OUT, BOARD_KEYS, COUNCIL, type BoardKey, type MapPlan, type PropConfig } from '../../../shared/maps';
import { ICATHOS_SIZE, icathosFootprint, type IcathosPropKind } from '../../../shared/maps/icathos-props';
import { boxFootprint } from '../../../shared/maps/props';
import { NavGrid, deskPoint, type Pt } from '../../../shared/nav';
// The people first, as the castle's and the station's are: Person (and what it loads) before the
// rest, so the materials the modules make as they load keep their order.
import { Person } from '../character';
import { buildGong, type Gong } from '../../features/gong/world';
import type { Collider, DeskView, Interactable } from '../types';
import { mergeByMaterial, mesh, textPlane, toon } from '../toon';
import type { World } from '../world';
import { lit } from '../station/kit';
import { ASSETS, CRYSTAL_Y, DESK_TOP, MODELS, STOOL_TOP, crystal, icathosMats, modelParts, type AssetKind, type IcathosMats, type Part } from './assets';
import { holdStill, icathosLite } from './motion';

/*
 * The icathos style of map (see shared/maps/icathos.ts for Icathos itself): floating islands in deep
 * space, walkways between them, a desk at every seat, the ruin arch workers come in by, the obelisk
 * beacon and energy pylons. This is the blockout: every one of those is a grey placeholder made in
 * ./assets.ts (one place per kind, for the models to replace), and drawn here as instanced meshes,
 * one draw call per part of each kind however many there are. What's one of a kind and never moves
 * (board frames, lecterns, the easel) is merged by material into a few more. Everything is placed
 * from the map's plan, so another map in this style is other numbers.
 *
 * Lighter drawing (see ./motion.ts): with reduced motion or Icathos lite nothing bobs or spins, and in
 * lite nothing on the map casts a shadow. A worker's laptop screen is only drawn while you're near
 * it or have its terminal open (World.terminals).
 */

/** How close (m) the camera has to be to a worker's laptop for its screen to be drawn. */
export const TERMINAL_NEAR = 9;
/** How deep the board frames and their posts are. */
const FRAME = 0.12;

interface Kit {
  plan: MapPlan;
  group: THREE.Group;
  /** Merged into a few draw calls at the end: whatever never moves, and has no picture on it. */
  still: THREE.Group;
  colliders: Collider[];
  interactables: Interactable[];
  mats: IcathosMats;
  desks: Map<string, DeskView>;
  /** Materials of this map's own, freed with it (the toon ones are everyone's, cached). */
  owned: THREE.Material[];
  shadows: boolean;
}

/** Something `w` by `d` at (x, z), turned `rotY`, standing `top` high: in the way. */
function collide(kit: Kit, x: number, z: number, w: number, d: number, rotY: number, top: number, extra: Partial<Collider> = {}) {
  const [minX, maxX, minZ, maxZ] = boxFootprint(x, z, w, d, rotY);
  kit.colliders.push({ minX, maxX, minZ, maxZ, top, ...extra });
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

/** Every copy of one kind of asset, drawn as one instanced mesh per part: `at` is each copy's place. */
class Instances {
  meshes: THREE.InstancedMesh[] = [];
  private shown: THREE.Matrix4[];
  private hiddenCopies = new Set<number>();
  private static hidden = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(
    private kit: Kit,
    parts: Part[],
    at: THREE.Matrix4[],
    private name: string,
  ) {
    this.shown = at;
    this.draw(parts);
  }

  /** One instanced mesh per part, every copy where it goes (the hidden ones put away). */
  private draw(parts: Part[]) {
    const { kit, shown } = this;
    this.meshes = parts.map((p) => {
      const m = new THREE.InstancedMesh(p.geo, p.mat, Math.max(1, shown.length));
      m.name = `icathos:${this.name}`;
      m.castShadow = p.shadow && kit.shadows;
      m.receiveShadow = kit.shadows;
      shown.forEach((mx, i) => m.setMatrixAt(i, this.hiddenCopies.has(i) ? Instances.hidden : mx));
      m.computeBoundingSphere();
      m.count = this.drawnCount();
      kit.group.add(m);
      return m;
    });
  }

  /** Draws its copies with `parts` instead (its model, once it has loaded): the old parts are freed. */
  replace(parts: Part[]) {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
      m.dispose();
    }
    this.draw(parts);
  }

  /**
   * How many copies to draw: up to the last one shown. The ones put away at the end (the overflow seats'
   * desks, after the regular ones) aren't drawn at all; one put away in the middle is drawn at no size.
   */
  private drawnCount(): number {
    let n = this.shown.length;
    while (n > 0 && this.hiddenCopies.has(n - 1)) n--;
    return n;
  }

  /** Shows copy `i`, or hides it (an overflow seat's desk, put away). */
  show(i: number, on: boolean) {
    if (on) this.hiddenCopies.delete(i);
    else this.hiddenCopies.add(i);
    const count = this.drawnCount();
    for (const m of this.meshes) {
      m.setMatrixAt(i, on ? this.shown[i] : Instances.hidden);
      m.instanceMatrix.needsUpdate = true;
      m.count = count;
    }
  }
}

/** An empty group placed and turned as `like` is: for what's merged into Kit.still from there. */
function placedLike(like: THREE.Object3D): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(like.position);
  g.rotation.copy(like.rotation);
  return g;
}

/** Where a copy goes: at (x, y, z), turned `rotY`, stretched by `scale`. */
function placeAt(x: number, y: number, z: number, rotY = 0, scale: THREE.Vector3Like = { x: 1, y: 1, z: 1 }): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(scale.x, scale.y, scale.z));
}

/**
 * Where the "+" over a free seat goes: an empty group the office shows and hides (DeskView.vacancy).
 * Every "+" is drawn by one instanced mesh, from where those groups are and whether they're shown (see Markers).
 */
function vacancyMarker(y: number): THREE.Group {
  const g = new THREE.Group();
  g.position.y = y;
  return g;
}

/** Every free seat's "+", in one draw call: each frame, one copy at each vacancy group that's showing. */
class Markers {
  readonly mesh: THREE.InstancedMesh;

  constructor(
    group: THREE.Group,
    private seats: () => Iterable<DeskView>,
    count: number,
  ) {
    const plus = mergeGeometries([box(0.28, 0.08, 0.08), box(0.08, 0.28, 0.08)])!;
    this.mesh = new THREE.InstancedMesh(plus, toon('#7cf29a', { emissive: '#1f7a3a' }), Math.max(1, count));
    this.mesh.name = 'icathos:vacancy';
    this.mesh.count = 0;
    // They move about (bob, come and go): never culled as a whole, which costs one draw call at most.
    this.mesh.frustumCulled = false;
    group.add(this.mesh);
  }

  update() {
    let n = 0;
    for (const d of this.seats()) {
      if (d.def.station || !d.group.visible || !d.vacancy.visible) continue;
      d.vacancy.updateWorldMatrix(true, false);
      this.mesh.setMatrixAt(n++, d.vacancy.matrixWorld);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Clicks land on it, but it's never drawn (no draw call): what you aim at to use a desk. */
const PICK = new THREE.MeshBasicMaterial({ visible: false });

/** A desk's seat: where the laptop goes and the worker sits, the "+" while it's free. Its desk is drawn with the rest (see Instances). */
function seat(kit: Kit, def: DeskDef, overflow: boolean): { view: DeskView; it: Interactable } {
  const g = new THREE.Group();
  g.position.set(def.x, 0, def.z);
  g.rotation.y = def.rotY;
  const laptopAnchor = new THREE.Object3D();
  laptopAnchor.position.set(0, DESK_TOP, -0.02);
  laptopAnchor.scale.setScalar(1.2);
  g.add(laptopAnchor);
  // On the stool, facing the desk.
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, STOOL_TOP - 0.08, 0.85);
  seatAnchor.rotation.y = Math.PI;
  seatAnchor.scale.setScalar(0.82);
  g.add(seatAnchor);
  const stage = new THREE.Object3D();
  stage.position.set(0.6, DESK_TOP - 0.07, 0.12);
  g.add(stage);
  const pick = new THREE.Mesh(box(ICATHOS_SIZE.desk.width, 1.6, 1.9), PICK);
  pick.position.set(0, 0.8, 0.4);
  g.add(pick);
  const vacancy = vacancyMarker(1.35);
  g.add(vacancy);
  g.visible = !overflow;
  const it: Interactable = { kind: 'desk', deskId: def.id, ...xz(deskSeat(def, 1.25)), radius: 1.3, off: overflow };
  kit.interactables.push(it);
  g.userData.interact = it;
  kit.group.add(g);
  return { view: { def, group: g, laptopAnchor, seatAnchor, stage, chair: new THREE.Group(), vacancy, vacancyY: 1.35 }, it };
}

const xz = (p: { x: number; z: number }) => ({ x: p.x, z: p.z });

/** The tables' footprints in the way, and the stools down their sides (where the plan's benches are). */
function tableColliders(kit: Kit) {
  for (const t of kit.plan.tables) {
    collide(kit, t.x, t.z, t.width, t.length, t.rotY, DESK_TOP);
    for (const s of t.sides) {
      const bx = s * (t.width / 2 + BENCH_OUT);
      collide(kit, t.x + Math.cos(t.rotY) * bx, t.z - Math.sin(t.rotY) * bx, 0.44, t.length - 0.2, t.rotY, STOOL_TOP);
    }
  }
}

/** A board agent's lectern: a stone pedestal with a slanted top, a stripe in the agent's color; it stands behind it. */
function lectern(kit: Kit, def: DeskDef): DeskView {
  const kind = def.station!;
  const g = new THREE.Group();
  g.position.set(def.x, 0, def.z);
  g.rotation.y = def.rotY;
  // The pedestal's drawn merged with the rest of what stands still; the group's left to click.
  const still = placedLike(g);
  still.add(mesh(box(0.6, 0.95, 0.4), kit.mats.rock, 0, 0.475, 0));
  const top = mesh(box(KIOSK.width, 0.08, KIOSK.depth), kit.mats.stone, 0, 1.0, 0);
  top.rotation.x = 0.35;
  still.add(top);
  const stripe = lit(STATION_AGENT[kind].color);
  kit.owned.push(stripe);
  still.add(mesh(box(0.62, 0.06, 0.42), stripe, 0, 0.7, 0, false));
  kit.still.add(still);
  // Something in the group to click on.
  const pick = new THREE.Mesh(box(0.6, 1.1, 0.5), PICK);
  pick.position.y = 0.55;
  g.add(pick);
  const laptopAnchor = new THREE.Object3D();
  laptopAnchor.visible = false;
  g.add(laptopAnchor);
  // On its feet behind the lectern, facing it and the isle beyond.
  const stand = new THREE.Object3D();
  stand.position.set(0, -0.07 * 1.1, KIOSK.stand);
  stand.rotation.y = Math.PI;
  stand.scale.setScalar(1.1);
  const seatAnchor = stand.clone();
  g.add(seatAnchor);
  const vacancy = new THREE.Group();
  vacancy.add(stand);
  g.add(vacancy);
  const stage = new THREE.Object3D();
  stage.position.set(0, 1.0, 0);
  stage.rotation.y = Math.PI;
  g.add(stage);
  kit.group.add(g);
  const corners = [-1, 1].flatMap((t) => [-0.25, KIOSK.stand + 0.35].map((s) => deskPoint(def, (t * KIOSK.width) / 2, s)));
  kit.colliders.push({ minX: Math.min(...corners.map((p) => p[0])), maxX: Math.max(...corners.map((p) => p[0])), minZ: Math.min(...corners.map((p) => p[1])), maxZ: Math.max(...corners.map((p) => p[1])), top: 1.5, fence: true });
  const [fx, fz] = deskPoint(def, 0, -1);
  const it: Interactable = { kind: 'station', deskId: def.id, x: fx, z: fz, radius: 1.3 };
  kit.interactables.push(it);
  g.userData.interact = it;
  return { def, group: g, laptopAnchor, seatAnchor, stage, chair: new THREE.Group(), vacancy, vacancyY: 0 };
}

/** The four boards, each standing on two posts at the isle's edge: its face, and its name over it. */
function boards(kit: Kit): Record<BoardKey, THREE.Mesh> {
  const faces = {} as Record<BoardKey, THREE.Mesh>;
  for (const k of BOARD_KEYS) {
    const bd = kit.plan.boards[k];
    const g = new THREE.Group();
    g.position.set(bd.x + Math.sin(bd.rotY) * 0.1, 0, bd.z + Math.cos(bd.rotY) * 0.1);
    g.rotation.y = bd.rotY;
    // The frame and its posts, merged with the rest of what stands still.
    const frame = placedLike(g);
    frame.add(mesh(box(bd.width + 0.3, bd.height + 0.3, FRAME), kit.mats.trim, 0, bd.y, 0));
    for (const sx of [-1, 1]) frame.add(mesh(box(0.2, bd.y, 0.2), kit.mats.trim, sx * (bd.width / 2 - 0.3), bd.y / 2, -0.1));
    kit.still.add(frame);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(bd.width, bd.height), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    face.position.set(0, bd.y, FRAME / 2 + 0.01);
    g.add(face);
    faces[k] = face;
    const label = textPlane(bd.label, { bg: '#1c1b29', color: '#e6f6ff', size: 64, border: '#2fd3e8' });
    label.position.set(0, bd.y + bd.height / 2 + 0.45, FRAME / 2 + 0.01);
    g.add(label);
    const it: Interactable = { kind: k, x: bd.x + Math.sin(bd.rotY) * 1.6, z: bd.z + Math.cos(bd.rotY) * 1.6, radius: 2.4 };
    kit.interactables.push(it);
    g.userData.interact = it;
    kit.group.add(g);
    collide(kit, g.position.x, g.position.z, bd.width + 0.3, 0.3, bd.rotY, 99);
  }
  return faces;
}

/** The round meeting table, its five stools, and the easel behind it with the meeting's board and sign. */
function council(kit: Kit): { board?: THREE.Mesh; sign?: THREE.Mesh } {
  const cp = kit.plan.council;
  if (!cp) return {};
  const { mats } = kit;
  const t = new THREE.Group();
  t.position.set(cp.x, 0, cp.z);
  const top = new THREE.CylinderGeometry(COUNCIL.radius, COUNCIL.radius, 0.1, 8).translate(0, COUNCIL.height - 0.05, 0);
  const foot = new THREE.CylinderGeometry(0.35, 0.6, COUNCIL.height - 0.1, 8).translate(0, (COUNCIL.height - 0.1) / 2, 0);
  t.add(mesh(mergeGeometries([top.toNonIndexed(), foot.toNonIndexed()])!, mats.stone));
  kit.group.add(t);
  const r = COUNCIL.radius * Math.SQRT1_2;
  kit.colliders.push({ minX: cp.x - r, maxX: cp.x + r, minZ: cp.z - r, maxZ: cp.z + r, top: COUNCIL.height });
  const meeting: Interactable = { kind: 'meeting', x: cp.x, z: cp.z, radius: 2.5 };
  t.userData.interact = meeting;
  kit.interactables.push(meeting);
  for (const def of kit.plan.meeting) kit.desks.set(def.id, councilSeat(kit, def));
  const easel = new THREE.Group();
  easel.position.set(cp.x - Math.sin(cp.rotY) * COUNCIL.easel, 0, cp.z - Math.cos(cp.rotY) * COUNCIL.easel);
  easel.rotation.y = cp.rotY;
  const frame = placedLike(easel);
  for (const sx of [-1, 1]) frame.add(mesh(box(0.14, 2.6, 0.14), mats.trim, sx * 1.1, 1.3, -0.04));
  frame.add(mesh(box(2.52, 1.62, 0.08), mats.trim, 0, 1.95, 0.02));
  frame.add(mesh(box(1.3, 0.42, 0.06), mats.trim, 0, 0.92, 0.02));
  kit.still.add(frame);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.4), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  board.position.set(0, 1.95, 0.07);
  easel.add(board);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.34), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  sign.position.set(0, 0.92, 0.07);
  easel.add(sign);
  easel.userData.interact = meeting;
  kit.group.add(easel);
  const [minX, maxX, minZ, maxZ] = boxFootprint(easel.position.x, easel.position.z, 2.6, 0.5, cp.rotY);
  kit.colliders.push({ minX, maxX, minZ, maxZ, top: 99 });
  return { board, sign };
}

/** A stool at the meeting table, its laptop on the table in front of it. */
function councilSeat(kit: Kit, def: DeskDef): DeskView {
  const g = new THREE.Group();
  g.position.set(def.x, 0, def.z);
  g.rotation.y = def.rotY;
  // Its own group, so it can spin when its worker's sent off (see leaving.ts).
  const chair = new THREE.Group();
  chair.position.set(0, 0, 0.85);
  chair.add(mesh(new THREE.CylinderGeometry(0.24, 0.3, 0.46, 8).translate(0, 0.23, 0), kit.mats.rock));
  g.add(chair);
  const laptopAnchor = new THREE.Object3D();
  laptopAnchor.position.set(0, COUNCIL.height, COUNCIL.tome.z);
  laptopAnchor.scale.setScalar(COUNCIL.tome.scale);
  g.add(laptopAnchor);
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.46 - 0.08, 0.85);
  seatAnchor.rotation.y = Math.PI;
  seatAnchor.scale.setScalar(0.82);
  g.add(seatAnchor);
  const stage = new THREE.Object3D();
  stage.position.set(0, 0.5, 0.85);
  g.add(stage);
  const vacancy = vacancyMarker(1.45);
  g.add(vacancy);
  kit.group.add(g);
  const [cx, cz] = [def.x + Math.sin(def.rotY) * 0.85, def.z + Math.cos(def.rotY) * 0.85];
  kit.colliders.push({ minX: cx - 0.3, maxX: cx + 0.3, minZ: cz - 0.3, maxZ: cz + 0.3, top: 0.46 });
  const it: Interactable = { kind: 'desk', deskId: def.id, ...xz(deskSeat(def, 1.5)), radius: 1.1 };
  kit.interactables.push(it);
  g.userData.interact = it;
  return { def, group: g, laptopAnchor, seatAnchor, stage, chair, vacancy, vacancyY: 1.45 };
}

/** The herald (the Keeper of the Arch): plain clothes for the blockout, where the plan has them. */
function herald(kit: Kit): World['herald'] {
  const hd = kit.plan.herald;
  if (!hd) return undefined;
  const person = new Person(hd.name, '#5c5c63', { skin: 2, hair: 1, style: 0 });
  person.root.position.set(hd.x, 0, hd.z);
  person.root.rotation.y = hd.rotY;
  person.setLabel(hd.name, null);
  person.setDoing(hd.says);
  kit.group.add(person.root);
  const interactable: Interactable = { kind: 'herald', x: hd.x + Math.sin(hd.rotY) * 0.9, y: 0, z: hd.z + Math.cos(hd.rotY) * 0.9, radius: 1.9 };
  person.root.userData.interact = interactable;
  kit.interactables.push(interactable);
  kit.colliders.push({ minX: hd.x - 0.35, maxX: hd.x + 0.35, minZ: hd.z - 0.35, maxZ: hd.z + 0.35, top: 99 });
  return { person, interactable };
}

/** Stars all round, far off: one draw call. */
function stars(count = 900): THREE.Points {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Evenly over a sphere (a fixed pattern, so every visit's sky is the same).
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    pos.set([Math.cos(a) * r * 260, y * 260, Math.sin(a) * r * 260], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: '#c9d6ff', size: 1.6, sizeAttenuation: false, fog: false });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return points;
}

/** Puts up the islands in `plan` (an icathos-style map). */
export function buildIcathos(plan: MapPlan): World {
  const c = plan.config!;
  const b = plan.bounds;
  const pal = { stone: '#9a9a9f', floor: '#7d7d84', trim: '#5c5c63', glow: '#2fd3e8', deck: '#1c1b29', ...(c.palette ?? {}) };
  const group = new THREE.Group();
  const kit: Kit = { plan, group, still: new THREE.Group(), colliders: [], interactables: [], mats: icathosMats(pal), desks: new Map(), owned: [], shadows: !icathosLite() };
  kit.owned.push(kit.mats.stone, kit.mats.rock, kit.mats.trim, kit.mats.glow);

  // Where each kind of asset goes (one place per kind: ./assets.ts), gathered from the props.
  const at: Record<AssetKind, THREE.Matrix4[]> = { island: [], bridge: [], desk: [], arch: [], obelisk: [], pylon: [] };
  let gong: Gong | undefined;
  let crystalAt: THREE.Vector3 | null = null;
  for (const p of (c.props ?? []) as PropConfig[]) {
    const kind = p.kind as IcathosPropKind;
    const s = p.scale ?? 1;
    const r = p.rotY ?? 0;
    switch (kind) {
      case 'island': {
        // Its width and length are across the hall (x and z): turned a quarter, its own x runs along z.
        const quarter = Math.abs(Math.round(r / (Math.PI / 2))) % 2 === 1;
        const [w, l] = [p.width ?? 10, p.length ?? 10];
        at.island.push(placeAt(p.x, 0, p.z, r, { x: (quarter ? l : w) / 2, y: 1, z: (quarter ? w : l) / 2 }));
        break;
      }
      case 'bridge':
        at.bridge.push(placeAt(p.x, 0, p.z, r, { x: p.width ?? 3, y: 1, z: p.length ?? 6 }));
        break;
      case 'void': {
        // Nothing to see: only kept out of.
        const [minX, maxX, minZ, maxZ] = icathosFootprint(p)!.rect!;
        kit.colliders.push({ minX, maxX, minZ, maxZ, top: 99, fence: true });
        break;
      }
      case 'arch':
      case 'obelisk':
      case 'pylon': {
        at[kind].push(placeAt(p.x, 0, p.z, r, { x: s, y: s, z: s }));
        const f = icathosFootprint(p)!;
        for (const rect of [...(f.rects ?? []), ...(f.rect ? [f.rect] : [])]) kit.colliders.push({ minX: rect[0], maxX: rect[1], minZ: rect[2], maxZ: rect[3], top: 99 });
        if (f.circle) {
          const [cx, cz, cr] = f.circle;
          kit.colliders.push({ minX: cx - cr, maxX: cx + cr, minZ: cz - cr, maxZ: cz + cr, top: 99 });
        }
        if (kind === 'obelisk') crystalAt ??= new THREE.Vector3(p.x, CRYSTAL_Y * s, p.z);
        break;
      }
      case 'gong': {
        gong = buildGong({ x: p.x, y: 0, z: p.z, rotY: r });
        group.add(gong.group);
        kit.colliders.push(...gong.colliders);
        kit.interactables.push(gong.interactable);
        break;
      }
    }
  }

  // The seats: a desk drawn at every one (the overflow ones put away until they're wanted).
  const seats = [...plan.desks, ...plan.overflow];
  for (const d of seats) at.desk.push(placeAt(d.x, 0, d.z, d.rotY));
  const drawn = {} as Record<AssetKind, Instances>;
  for (const k of Object.keys(ASSETS) as AssetKind[]) drawn[k] = new Instances(kit, ASSETS[k](kit.mats), at[k], k);
  // The models take the code-built shapes' places as they load (only now, on this map); until then,
  // or if one doesn't load, the shapes stand in. Their textures are everyone's: they're kept.
  let gone = false;
  const sharedTextures = new Set<THREE.Texture>();
  for (const k of Object.keys(MODELS) as AssetKind[]) {
    if (!at[k].length) continue;
    void modelParts(k, kit.mats).then((got) => {
      if (!got) return;
      for (const t of got.textures) sharedTextures.add(t);
      if (gone) {
        for (const p of got.parts) {
          p.geo.dispose();
          if (MODELS[k] && p.mat !== kit.mats.rock) p.mat.dispose();
        }
        return;
      }
      for (const p of got.parts) if (p.mat instanceof THREE.MeshStandardMaterial) kit.owned.push(p.mat);
      drawn[k].replace(got.parts);
    });
  }
  const overflow = new Map<string, { it: Interactable; index: number }>();
  for (const def of plan.desks) kit.desks.set(def.id, seat(kit, def, false).view);
  plan.overflow.forEach((def, i) => {
    const { view, it } = seat(kit, def, true);
    kit.desks.set(def.id, view);
    const index = plan.desks.length + i;
    drawn.desk.show(index, false);
    overflow.set(def.id, { it, index });
  });
  tableColliders(kit);
  for (const def of plan.stations) kit.desks.set(def.id, lectern(kit, def));
  const meeting = council(kit);
  const boardMeshes = boards(kit);
  const keeper = herald(kit);
  const markers = new Markers(group, () => kit.desks.values(), kit.desks.size);

  // The obelisk's crystal, floating over it.
  let gem: THREE.Mesh | null = null;
  if (crystalAt) {
    gem = new THREE.Mesh(crystal(), kit.mats.glow);
    gem.position.copy(crystalAt);
    group.add(gem);
  }
  // What stands still, in a few draw calls.
  const merged = mergeByMaterial(kit.still);
  merged.traverse((o) => {
    o.castShadow = o.castShadow && kit.shadows;
  });
  group.add(merged);
  const sky = stars();
  // Not something to click on.
  sky.raycast = () => {};
  group.add(sky);
  kit.owned.push(sky.material as THREE.Material);

  // The project's name, over the arch.
  const archAt = (c.props ?? []).find((p) => p.kind === 'arch');
  let nameplate: THREE.Mesh | null = null;
  let name = '';
  const christen = () => {
    if (nameplate) {
      nameplate.removeFromParent();
      nameplate.geometry.dispose();
      const mat = nameplate.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
      nameplate = null;
    }
    if (!name || !archAt) return;
    nameplate = textPlane(`🏝️ ${name}`, { bg: '#1c1b29', color: '#e6f6ff', border: '#2fd3e8', size: 64 });
    nameplate.scale.multiplyScalar(1.4);
    const s = archAt.scale ?? 1;
    nameplate.position.set(archAt.x, (ICATHOS_SIZE.arch.height + 0.9) * s, archAt.z);
    nameplate.rotation.y = archAt.rotY ?? 0;
    group.add(nameplate);
  };

  // Walking about: in through the arch and out again, round what's in the way.
  const nav = new NavGrid(b, plan.obstacles!);
  const inside: Pt = [plan.door.x, plan.door.z];
  const archPt: Pt = archAt ? [archAt.x, archAt.z] : inside;
  const out: Pt = archAt ? [-Math.sin(archAt.rotY ?? 0), -Math.cos(archAt.rotY ?? 0)] : [0, -1];
  const threshold: Pt = archPt;
  const beyond: Pt = [archPt[0] + out[0] * 1.1, archPt[1] + out[1] * 1.1];

  // How it's lit: starlight and the beacon's cool glow, the same whatever the hour.
  const coolSky = new THREE.Color('#d9e3ff');
  const coolGround = new THREE.Color('#3a3850');
  const starlight = new THREE.Color('#f2f4ff');
  const space = new THREE.Color(pal.deck);
  const sunward = new THREE.Vector3(-0.45, 0.8, 0.4).normalize();
  const gongAt = gong?.top;

  return {
    plan,
    group,
    colliders: kit.colliders,
    interactables: kit.interactables,
    pickables: [group],
    desks: kit.desks,
    boardMeshes,
    meetingBoard: meeting.board,
    meetingSign: meeting.sign,
    gong,
    nav,
    ways: {
      home: (s, from) => ({ way: [...(from ? nav.route(from, inside) : nav.wayFrom(s, inside)), threshold, beyond], chute: false }),
      in: (s) => [beyond, threshold, ...nav.wayTo(inside, s)],
    },
    // Confetti over the islands, from a little over head height.
    rain: (c.props ?? [])
      .filter((p) => p.kind === 'island')
      .map((p) => ({ area: { minX: p.x - (p.width ?? 10) / 2, maxX: p.x + (p.width ?? 10) / 2, minZ: p.z - (p.length ?? 10) / 2, maxZ: p.z + (p.length ?? 10) / 2 }, top: () => 9 })),
    device: 'laptop',
    // No walls, but nothing out there either: no rain, no street, and the camera keeps over the hall.
    room: { wall: 0.5, enclosed: true },
    acoustics: { gong: gongAt ? { x: gongAt.x, y: gongAt.y - 1.8, z: gongAt.z } : null, windows: [], vacuum: true },
    herald: keeper,
    terminals: { near: TERMINAL_NEAR },
    setBeanbags(outNow) {
      for (const [id, { it, index }] of overflow) {
        const show = outNow.has(id);
        const view = kit.desks.get(id)!;
        if (view.group.visible === show) continue;
        view.group.visible = show;
        it.off = !show;
        drawn.desk.show(index, show);
      }
      return [];
    },
    // The blockout stays grey on every floor; the floor's colors come with the art pass (I3).
    setLook(_p: FloorPalette) {
      christen();
    },
    setProjectName(n) {
      if (n === name) return;
      name = n;
      christen();
    },
    update(t, dt) {
      const still = holdStill();
      if (gem) {
        gem.position.y = crystalAt!.y + (still ? 0 : Math.sin(t * 1.3) * 0.15);
        gem.rotation.y = still ? 0 : t * 0.6;
      }
      for (const d of kit.desks.values()) {
        if (!d.vacancy.visible || !d.group.visible || d.def.station) continue;
        d.vacancy.position.y = d.vacancyY + (still ? 0 : Math.sin(t * 2 + d.def.x) * 0.06);
        d.vacancy.rotation.y = still ? 0 : t * 1.2;
      }
      markers.update();
      gong?.update(dt);
      keeper?.person.update(dt, t, false, false);
    },
    mood(lights) {
      lights.hemi.color.copy(coolSky);
      lights.hemi.groundColor.copy(coolGround);
      lights.hemi.intensity = 1.0;
      lights.ambient.color.copy(coolSky);
      lights.ambient.intensity = 0.45;
      lights.sun.color.copy(starlight);
      lights.sun.intensity = 1.4;
      lights.sun.position.copy(lights.sun.target.position).addScaledVector(sunward, 60);
      (lights.scene.background as THREE.Color).copy(space);
      const fog = lights.scene.fog as THREE.Fog | null;
      if (fog) {
        fog.color.copy(space);
        fog.near = 140;
        fog.far = 320;
      }
    },
    dispose() {
      gone = true;
      const freed = new Set<THREE.Material>(kit.owned);
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
          const map = (mat as THREE.MeshBasicMaterial).map;
          if (!map || freed.has(mat) || sharedTextures.has(map)) continue;
          map.dispose();
          freed.add(mat);
        }
      });
      for (const m of freed) m.dispose();
      for (const d of Object.values(drawn)) for (const m of d.meshes) m.dispose();
    },
  };
}
