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
  ShaderMaterial,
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
/** The white-hot point as a share of the flash's radius, and how far its colour is taken to white. */
const POINT_SHARE = 0.4;
const POINT_WHITENESS = 0.85;
/** How far short of the hit its light stands, so that it is not inside what was struck. */
const LIGHT_STANDOFF_METRES = 0.15;
const WHITE = new Color(1, 1, 1);

/** A glow that is full where the sphere faces the eye and fades to nothing at its rim. */
const softEdge = () =>
  new ShaderMaterial({
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `
      varying vec3 vColor;
      varying vec3 vNormal;
      varying vec3 vToEye;
      void main() {
        mat4 placed = modelViewMatrix * instanceMatrix;
        vec4 seen = placed * vec4(position, 1.0);
        vColor = instanceColor;
        vNormal = mat3(placed) * normal;
        vToEye = -seen.xyz;
        gl_Position = projectionMatrix * seen;
      }`,
    fragmentShader: `
      varying vec3 vColor;
      varying vec3 vNormal;
      varying vec3 vToEye;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(vToEye)));
        gl_FragColor = vec4(vColor, facing * facing);
        #include <colorspace_fragment>
      }`,
  });

/**
 * Turret shots: a line from the lens to where it ends, a small hot point with a soft edge there and a glow for the
 * light pool's free slots, so no light comes or goes with a shot. Every mesh and record is made once and reused.
 */
export class TurretBeams {
  readonly group = new Group();
  private readonly lineGeometry = new BoxGeometry(1, 1, 1);
  private readonly flashGeometry = new SphereGeometry(1, 12, 8);
  private readonly lines = new InstancedMesh(this.lineGeometry, new MeshBasicMaterial({ toneMapped: false }), BEAMS);
  private readonly points = new InstancedMesh(this.flashGeometry, new MeshBasicMaterial({ toneMapped: false }), BEAMS);
  private readonly edges = new InstancedMesh(this.flashGeometry, softEdge(), BEAMS);
  private readonly beams: Beam[] = [];
  private readonly lights: BodyGlow[] = [];
  private next = 0;
  private readonly dummy = new Object3D();
  private readonly color = new Color();
  private readonly point = new Vector3();

  private readonly meshes = [this.lines, this.points, this.edges] as const;

  constructor() {
    for (const mesh of this.meshes) {
      // Instances move with each shot, so a bounding sphere computed once would cull them wrongly.
      mesh.frustumCulled = false;
      // A program compiles for the colours a mesh has at its first draw, so they are there before any shot.
      mesh.setColorAt(0, WHITE);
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
    for (const mesh of this.meshes) {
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
    for (const mesh of this.meshes) {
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

    const flash = look.flashRadiusMetres * Math.max(0, 1 - age / look.flashLifeRealSeconds);
    // Its own radius short of the hit, or what was struck buries half of it.
    this.dummy.position.lerpVectors(to, from, length > 0 ? Math.min(1, flash / length) : 0);
    this.dummy.scale.setScalar(flash * POINT_SHARE);
    this.dummy.updateMatrix();
    this.points.setMatrixAt(index, this.dummy.matrix);
    this.points.setColorAt(index, this.color.copy(color).lerp(WHITE, POINT_WHITENESS));
    this.dummy.scale.setScalar(flash);
    this.dummy.updateMatrix();
    this.edges.setMatrixAt(index, this.dummy.matrix);
    this.edges.setColorAt(index, color);

    this.point.lerpVectors(to, from, length > 0 ? Math.min(1, LIGHT_STANDOFF_METRES / length) : 0);
    const { intensity, radiusMetres } = look.light;
    this.lights.push({
      position: [this.point.x, this.point.y, this.point.z],
      color: `#${color.getHexString()}`,
      intensity: intensity * left,
      radiusMetres,
    });
  }
}
