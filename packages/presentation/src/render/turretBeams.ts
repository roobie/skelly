import type { FurnitureDef } from '@skelly/engine/content';
import type { Vec3 } from '@skelly/engine/world';
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  SphereGeometry,
  Vector3,
} from 'three';
import type { BodyGlow } from './lightPool.ts';

type Instruments = NonNullable<NonNullable<FurnitureDef['power']>['instruments']>;
type BeamLook = Extract<Instruments, { kind: 'turret' }>['beam'];

/** A shot as the simulation reports it, in metres. */
export interface FiredBeam {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly color: string;
}

interface Beam {
  readonly from: Vector3;
  readonly to: Vector3;
  readonly color: Color;
  look: BeamLook;
  age: number;
}

// The draw budget: a shot past it takes the oldest one's place.
const BEAMS = 32;

/**
 * Turret shots: a line from the lens to where it ends, a flash there and a glow for the light pool's free slots, so no
 * light comes or goes with a shot. Every mesh and record is made once and reused.
 */
export class TurretBeams {
  readonly group = new Group();
  private readonly lineGeometry = new BoxGeometry(1, 1, 1);
  private readonly flashGeometry = new SphereGeometry(1, 12, 8);
  private readonly lines = new InstancedMesh(this.lineGeometry, new MeshBasicMaterial({ toneMapped: false }), BEAMS);
  private readonly flashes = new InstancedMesh(
    this.flashGeometry,
    new MeshBasicMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false, toneMapped: false }),
    BEAMS,
  );
  private readonly beams: Beam[] = [];
  private readonly lights: BodyGlow[] = [];
  private next = 0;
  private readonly dummy = new Object3D();
  private readonly color = new Color();
  private readonly point = new Vector3();

  constructor() {
    for (const mesh of [this.lines, this.flashes]) {
      // Instances move with each shot, so a bounding sphere computed once would cull them wrongly.
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
    }
  }

  fired({ from, to, color }: FiredBeam, look: BeamLook): void {
    const beam = this.beams[this.next] ?? {
      from: new Vector3(),
      to: new Vector3(),
      color: new Color(),
      look,
      age: 0,
    };
    this.beams[this.next] = beam;
    this.next = (this.next + 1) % BEAMS;
    beam.from.set(...from);
    beam.to.set(...to);
    beam.color.set(color);
    beam.look = look;
    beam.age = 0;
  }

  /** Draws the live shots and then ages them by `dt` real seconds, so a slow frame still shows each once. */
  sync(dt: number): void {
    this.lights.length = 0;
    let drawn = 0;
    for (const beam of this.beams) {
      if (beam.age >= beam.look.lifeRealSeconds) {
        continue;
      }
      this.draw(beam, drawn);
      drawn += 1;
      beam.age += dt;
    }
    for (const mesh of [this.lines, this.flashes]) {
      mesh.count = drawn;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  /** This frame's shot lights, in metres. */
  glows(): readonly BodyGlow[] {
    return this.lights;
  }

  dispose(): void {
    this.lineGeometry.dispose();
    this.flashGeometry.dispose();
    for (const mesh of [this.lines, this.flashes]) {
      mesh.material.dispose();
      mesh.dispose();
    }
    this.beams.length = 0;
    this.lights.length = 0;
    this.group.clear();
  }

  private draw({ from, to, color, look, age }: Beam, index: number): void {
    const left = 1 - age / look.lifeRealSeconds;
    const length = from.distanceTo(to);
    const width = look.widthMetres * left;
    this.dummy.position.lerpVectors(from, to, 0.5);
    this.dummy.lookAt(to);
    this.dummy.scale.set(width, width, length);
    this.dummy.updateMatrix();
    this.lines.setMatrixAt(index, this.dummy.matrix);
    this.lines.setColorAt(index, color);

    this.dummy.position.copy(to);
    this.dummy.scale.setScalar(look.flashRadiusMetres * left);
    this.dummy.updateMatrix();
    this.flashes.setMatrixAt(index, this.dummy.matrix);
    this.flashes.setColorAt(index, this.color.copy(color).multiplyScalar(left));

    // Lit from just short of the hit, so the light is not inside what it struck.
    this.point.lerpVectors(to, from, length > 0 ? Math.min(1, look.flashRadiusMetres / length) : 0);
    const { intensity, radiusMetres } = look.light;
    this.lights.push({
      position: [this.point.x, this.point.y, this.point.z],
      color: `#${color.getHexString()}`,
      intensity: intensity * left,
      radiusMetres,
    });
  }
}
