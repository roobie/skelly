import { MIN_GROUND_DECELERATION } from '@skelly/engine/vehicles';
import type { Body, PhysicsParams } from '@skelly/engine/world';
import type { RapierApi } from '../../core/rapier.ts';
import type { ImpactApi, ImpactBody, ImpactWorld } from '../../vehicleImpact/groups.ts';
import type { Build, ColliderTag, LocalBox } from '../../vehicleImpact/impactBuilds.ts';
import { ImpactLayer, type ImpactOptions, type ImpactState } from '../../vehicleImpact/impactLayer.ts';
import { GRAVITY } from './vehicleFrame.ts';

type Vec3 = readonly [number, number, number];

export const BENCH_BLOCK = 0.5;
const BENCH_STEP = 1 / 60;
export type BenchApi = Pick<
  RapierApi,
  | 'World'
  | 'RigidBodyDesc'
  | 'ColliderDesc'
  | 'JointData'
  | 'RigidBodyType'
  | 'ActiveCollisionTypes'
  | 'CoefficientCombineRule'
>;

/** The engine's physics for a person standing and walking, in blocks. */
export const WALKING: PhysicsParams = { gravity: GRAVITY / BENCH_BLOCK, stepHeight: 1 };

/** A person as the engine's body: a box 0.6 m wide and `height` blocks tall (standing by default) at `pos` in blocks. */
export const personAt = (pos: Vec3, vel: Vec3 = [0, 0, 0], height = 3.5): Body => ({
  pos: [...pos],
  vel: [...vel],
  halfWidth: 0.6,
  height,
  onGround: true,
});

/** The height of a body that crawls, in blocks: under a car's hull, so only its running gear can meet it. */
export const CRAWLING_HEIGHT = 0.6;

/** Where the engine says the world is solid, apart from the ground: walls given as blocks, and whether Rapier has them. */
export interface Wall {
  /** The wall's cells in blocks, from `min` up to but not including `max`. */
  readonly min: Vec3;
  readonly max: Vec3;
  /** Whether the vehicle world's solver has the wall as terrain; false is a wall only the engine knows. */
  readonly inSolver: boolean;
}

/** A moving build as the bench makes it: boxes of one rigid body, in metres, in the build's own frame. */
export interface BuildSpec {
  readonly massKg: number;
  readonly boxes: readonly { readonly min: Vec3; readonly max: Vec3 }[];
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly yaw?: number;
  /** A driver with power to spare: the build's velocity is put back to `velocity` before every step, as a throttle does. */
  readonly driven?: boolean;
  /** Whether the build's body sweeps its motion; the layer's own proxies always do. */
  readonly ccd?: boolean;
}

export interface BenchOptions {
  readonly api: BenchApi;
  readonly walls?: readonly Wall[];
  readonly tuning?: ImpactOptions['tuning'];
  readonly groundDeceleration?: number;
  readonly observationOrder?: ImpactOptions['observationOrder'];
  readonly onRelease?: ImpactOptions['onRelease'];
  readonly impactApi?: ImpactApi;
}

/** All a bench keeps between steps, as a fresh harness is restored from it: no solver handle, no retained object. */
export interface BenchSnapshot {
  readonly tick: number;
  readonly builds: readonly {
    readonly id: number;
    /** As added, but where the build stood: a driven build's `velocity` stays its throttle. */
    readonly spec: BuildSpec;
    readonly linear: Vec3;
    readonly rotation: readonly [number, number, number, number];
    readonly angular: Vec3;
    /** The fittings the host attached to the build, which `spec` does not name, with where each stood and began the step. */
    readonly fittings: readonly {
      readonly tag: ColliderTag;
      readonly half: Vec3;
      readonly centre: Vec3;
      readonly previousCentre: Vec3;
    }[];
  }[];
  readonly people: readonly { readonly id: string; readonly body: Body; readonly massKg: number }[];
  readonly layer: ImpactState;
}

/** Strike tuning the bench uses where content has none yet: a stagger-sized exchange releases a trap. */
export const BENCH_TUNING = { toleranceNewtons: 60_000, exchangeThreshold: 3 };

/** The ground deceleration of a shoved body the bench uses where content has none yet: the supported minimum. */
export const BENCH_GROUND_DECELERATION = MIN_GROUND_DECELERATION;

const insideWall = (walls: readonly Wall[], x: number, y: number, z: number): boolean =>
  walls.some(({ min, max }) => x >= min[0] && x < max[0] && y >= min[1] && y < max[1] && z >= min[2] && z < max[2]);

/**
 * A bare vehicle world for the impact layer: flat ground, optional walls, rigid builds and participants, stepped as the
 * game steps: the layer before the solve, the solve, the layer after it. No contact model, so a build is a rigid body
 * of its own boxes; the contact models' bench is `SpikeWorld`, which the layer hooks the same way.
 */
export class ImpactBench {
  readonly world: ImpactWorld;
  readonly layer: ImpactLayer;
  readonly walls: readonly Wall[];
  readonly options: BenchOptions;
  tick = 0;
  private readonly throttles = new Map<number, Vec3>();
  private readonly specs = new Map<number, BuildSpec>();
  private readonly masses = new Map<string, number>();

  constructor(options: BenchOptions) {
    const { api } = options;
    this.options = options;
    this.walls = options.walls ?? [];
    this.world = new api.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = BENCH_STEP;
    // A rigid build has no wheels, so it slides: friction would stop it where a rolling build keeps its speed.
    this.world.createCollider(api.ColliderDesc.cuboid(500, 5, 500).setTranslation(0, -5, 0).setFriction(0));
    for (const { min, max, inSolver } of this.walls) {
      if (inSolver) {
        const half = [0, 1, 2].map((axis) => ((max[axis]! - min[axis]!) * BENCH_BLOCK) / 2);
        this.world.createCollider(
          api.ColliderDesc.cuboid(half[0]!, half[1]!, half[2]!).setTranslation(
            ((min[0] + max[0]) * BENCH_BLOCK) / 2,
            ((min[1] + max[1]) * BENCH_BLOCK) / 2,
            ((min[2] + max[2]) * BENCH_BLOCK) / 2,
          ),
        );
      }
    }
    this.layer = new ImpactLayer({
      api,
      world: this.world,
      isSolid: (x, y, z) => y < 0 || insideWall(this.walls, x, y, z),
      params: WALKING,
      blockSize: BENCH_BLOCK,
      stepSimSeconds: BENCH_STEP,
      tuning: options.tuning ?? BENCH_TUNING,
      releaseMetres: 0.05,
      groundDeceleration: options.groundDeceleration ?? BENCH_GROUND_DECELERATION,
      ...(options.onRelease ? { onRelease: options.onRelease } : {}),
      ...(options.observationOrder ? { observationOrder: options.observationOrder } : {}),
    });
  }

  /** A rigid build: one dynamic body whose boxes are all hull, moving at `velocity` in metres a second. */
  addBuild(id: number, spec: BuildSpec): Build {
    const { api } = this.options;
    const { massKg, boxes, position, velocity, yaw = 0, ccd = true, driven = false } = spec;
    const turn = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const body: ImpactBody = this.world.createRigidBody(
      api.RigidBodyDesc.dynamic()
        .setTranslation(position[0], position[1], position[2])
        .setRotation(turn)
        .setLinvel(velocity[0], velocity[1], velocity[2])
        .setCcdEnabled(ccd)
        .setAdditionalMassProperties(
          massKg,
          { x: 0, y: 0, z: 0 },
          { x: massKg, y: massKg, z: massKg },
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    const build = this.layer.builds.add(id, body);
    this.specs.set(id, spec);
    if (driven) {
      this.throttles.set(id, velocity);
    }
    for (const [index, { min, max }] of boxes.entries()) {
      const half: Vec3 = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
      const centre: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const collider = this.world.createCollider(
        api.ColliderDesc.cuboid(half[0], half[1], half[2])
          .setTranslation(centre[0], centre[1], centre[2])
          .setDensity(0)
          .setFriction(0),
        body,
      );
      const box: LocalBox = { half, centre };
      this.layer.builds.attach(
        build,
        collider,
        { buildId: id, fittingId: 'hull', partId: `hull-${String(index).padStart(3, '0')}`, role: 'hull' },
        box,
      );
    }
    return build;
  }

  addPerson(id: string, pos: Vec3, vel: Vec3 = [0, 0, 0], massKg = 80): Body {
    const body = personAt(pos, vel);
    this.layer.addParticipant(id, body, massKg, this.tick);
    this.masses.set(id, massKg);
    return body;
  }

  /** What a fresh harness needs to carry on from here. */
  snapshot(): BenchSnapshot {
    const layerState = this.layer.state();
    return {
      tick: this.tick,
      builds: this.layer.builds.all().map(({ id, body, colliders }) => {
        const { x, y, z } = body.translation();
        const { x: qx, y: qy, z: qz, w: qw } = body.rotation();
        const { x: lx, y: ly, z: lz } = body.linvel();
        const { x: ax, y: ay, z: az } = body.angvel();
        return {
          id,
          spec: { ...this.specs.get(id)!, position: [x, y, z] },
          linear: [lx, ly, lz],
          rotation: [qx, qy, qz, qw],
          angular: [ax, ay, az],
          fittings: colliders
            .filter(({ tag }) => tag.role === 'fitting')
            .map(({ tag, half, centre, previousCentre }) => ({ tag, half, centre, previousCentre })),
        };
      }),
      people: layerState.participants.map(({ id }) => ({
        id,
        body: structuredClone(this.layer.bodyOf(id)!),
        massKg: this.masses.get(id)!,
      })),
      layer: structuredClone(layerState),
    };
  }

  /** A new bench continuing from a snapshot of another, sharing nothing with it. */
  static resume(options: BenchOptions, snapshot: BenchSnapshot): ImpactBench {
    const bench = new ImpactBench(options);
    bench.tick = snapshot.tick;
    for (const { id, spec, linear, rotation, angular, fittings } of snapshot.builds) {
      const build = bench.addBuild(id, spec);
      const { body } = build;
      for (const { tag, half, centre, previousCentre } of structuredClone(fittings)) {
        const entry = bench.layer.builds.attachGear(build, tag, { half, centre: previousCentre });
        bench.layer.builds.place(entry, centre);
      }
      body.setLinvel({ x: linear[0], y: linear[1], z: linear[2] }, true);
      body.setRotation({ x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] }, true);
      body.setAngvel({ x: angular[0], y: angular[1], z: angular[2] }, true);
    }
    for (const { id, body, massKg } of snapshot.people) {
      bench.layer.addParticipant(id, structuredClone(body), massKg, snapshot.tick);
      bench.masses.set(id, massKg);
    }
    bench.layer.restoreState(structuredClone(snapshot.layer));
    return bench;
  }

  /** One game step: the layer, the solve, the layer. */
  step(): void {
    for (const [id, [x, y, z]] of this.throttles) {
      this.layer.builds.get(id)?.body.setLinvel({ x, y, z }, true);
    }
    this.layer.beforeSolve(this.tick);
    this.world.step();
    this.layer.afterSolve(this.tick);
    this.tick += 1;
  }

  /**
   * The engine alone walks a person `steps` steps ahead, as the game's tick does for a person the solve has not got:
   * no solve runs and the bench's tick stays. A build the last step's fallback froze blocks the walk.
   */
  walk(id: string, steps: number): void {
    this.layer.handBack(id, this.tick + steps);
  }

  run(steps: number): void {
    for (let index = 0; index < steps; index += 1) {
      this.step();
    }
  }
}
