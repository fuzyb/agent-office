// Talk beams: when one worker messages another on the team channel (the track stream's `message.posted` with
// channel 'team', from a worker to a worker), an arc of light joins the two units for a few seconds, with a pulse
// travelling from the sender to the recipient. A beam exists only because the feed sent that message: nothing makes
// one by itself, a snapshot (old messages) makes none, and a unit that isn't on the map (or is leaving) gets none.
// Reduced motion: the arc shows, steady, without the travelling pulse.
import * as THREE from 'three';

/** How long a beam stays, in seconds. */
export const BEAM_SECONDS = 4.5;
/** The arc's colour: the team channel's (a cool violet-cyan between the two state colours). */
export const BEAM_COLOR = 0x8fd8ff;

export interface Beam {
  id: string;
  from: string;
  to: string;
  born: number;
}

export interface BeamsLayer {
  group: THREE.Group;
  /** A team message between two units: a beam from `from` to `to`, unless either isn't there. */
  add(id: string, from: string, to: string, now: number): boolean;
  /** Place and fade the beams for this frame; drop the ones past their time. */
  update(now: number, reducedMotion: boolean, anchor: (id: string) => THREE.Vector3 | null): void;
  /** The beams showing now (tests and the test hooks). */
  live(): readonly Beam[];
  dispose(): void;
}

const ARC_POINTS = 24;
const CHEST = 0.55; // world units above the feet
const LIFT = 0.9; // the arc's rise at its middle

/** Points of the arc between two feet positions (pure). */
export function arcPoints(a: THREE.Vector3, b: THREE.Vector3, n = ARC_POINTS): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    p.y = CHEST + Math.sin(Math.PI * t) * LIFT;
    out.push(p);
  }
  return out;
}

/** The beam's body: a thin tube along the arc. */
function tube(points: THREE.Vector3[]): THREE.TubeGeometry {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), ARC_POINTS, 0.035, 6, false);
}

/** The beam's opacity at an age (s): in quickly, steady, out at the end. 0 once its time is up. */
export function beamOpacity(age: number): number {
  if (age < 0 || age >= BEAM_SECONDS) return 0;
  const fadeIn = Math.min(1, age / 0.25);
  const fadeOut = Math.min(1, (BEAM_SECONDS - age) / 0.6);
  return 0.9 * Math.min(fadeIn, fadeOut);
}

export function createBeamsLayer(canShow: (id: string) => boolean): BeamsLayer {
  const group = new THREE.Group();
  group.name = 'talk-beams';
  const pulseGeometry = new THREE.SphereGeometry(0.07, 10, 8);
  // a thin glowing tube along the arc (WebGL draws plain lines one pixel wide, too faint to read)
  const beams = new Map<string, { beam: Beam; line: THREE.Mesh; pulse: THREE.Mesh }>();

  const drop = (id: string) => {
    const b = beams.get(id);
    if (!b) return;
    group.remove(b.line, b.pulse);
    b.line.geometry.dispose();
    (b.line.material as THREE.Material).dispose();
    (b.pulse.material as THREE.Material).dispose();
    beams.delete(id);
  };

  return {
    group,
    add(id, from, to, now) {
      if (from === to || !canShow(from) || !canShow(to) || beams.has(id)) return false;
      const line = new THREE.Mesh(
        tube(arcPoints(new THREE.Vector3(), new THREE.Vector3(1, 0, 0))),
        new THREE.MeshBasicMaterial({ color: BEAM_COLOR, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      line.name = `beam-${id}`;
      line.frustumCulled = false;
      const pulse = new THREE.Mesh(pulseGeometry, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
      pulse.name = `beam-pulse-${id}`;
      group.add(line, pulse);
      beams.set(id, { beam: { id, from, to, born: now }, line, pulse });
      return true;
    },
    update(now, reducedMotion, anchor) {
      for (const [id, b] of [...beams]) {
        const age = now - b.beam.born;
        const a = anchor(b.beam.from);
        const z = anchor(b.beam.to);
        // its time is up, or one of the two has left the map: the beam goes
        if (age >= BEAM_SECONDS || !a || !z) {
          drop(id);
          continue;
        }
        const points = arcPoints(a, z);
        b.line.geometry.dispose();
        b.line.geometry = tube(points);
        (b.line.material as THREE.MeshBasicMaterial).opacity = beamOpacity(age);
        const pulseMat = b.pulse.material as THREE.MeshBasicMaterial;
        if (reducedMotion) {
          pulseMat.opacity = 0;
        } else {
          // sender to recipient, once a second
          const t = (age % 1) / 1;
          const k = Math.round(t * (points.length - 1));
          b.pulse.position.copy(points[k]);
          pulseMat.opacity = beamOpacity(age);
        }
      }
    },
    live() {
      return [...beams.values()].map((b) => b.beam);
    },
    dispose() {
      for (const id of [...beams.keys()]) drop(id);
      pulseGeometry.dispose();
    },
  };
}
