import { PHYSICS_RATE } from '@skelly/engine/session';
import type { RapierApi } from '../../core/rapier.ts';
import type { CarModel, ParkedPlacement } from './carModel.ts';
import {
  type PatchReach,
  patchCollider,
  patchCovers,
  type SurfaceKind,
  type TerrainPatch,
  type TerrainSource,
  terrainPatch,
  type WindowCentre,
} from './terrainSurfaces.ts';

type SpikeApi = Pick<RapierApi, 'World' | 'RigidBodyDesc' | 'ColliderDesc' | 'Ray'>;

export const STEP_SECONDS = 1 / PHYSICS_RATE;

/** A frame that owes more steps than this drops the rest: a stalled tab must not answer with a long catch-up. */
const MAX_STEPS_PER_ADVANCE = 8;

/** Float error in a sum of simulation ticks must not cost a step. */
const STEP_TOLERANCE = 1e-9;

const SEAM_RETRY_METRES = 1e-3;

const GRAVITY = 9.81;

/** The terrain window follows the car, and is rebuilt once the car comes within `REBUILD_MARGIN` of its edge. */
const DEFAULT_REACH: PatchReach = { halfMetres: 12, belowMetres: 6, aboveMetres: 8 };
const REBUILD_MARGIN_METRES = 5;

export interface CarPose {
  readonly position: WindowCentre;
  readonly rotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  readonly speed: number;
  readonly angularSpeed: number;
}

export interface SpikeWorldOptions {
  readonly api: SpikeApi;
  readonly source: TerrainSource;
  readonly surface: SurfaceKind;
  readonly reach?: PatchReach;
}

/**
 * A Rapier world beside the game's own simulation: one car body over one terrain collider that follows it. It steps
 * the fixed physics rate on the simulation's clock, so a paused or skipped simulation moves it exactly as far as it
 * moves the game, and it registers nothing the simulation saves.
 */
export class SpikeWorld {
  private readonly options: SpikeWorldOptions;
  private readonly reach: PatchReach;
  private readonly world: InstanceType<SpikeApi['World']>;
  private surfaceKind: SurfaceKind;
  private body: ReturnType<InstanceType<SpikeApi['World']>['createRigidBody']> | undefined;
  private terrain: ReturnType<InstanceType<SpikeApi['World']>['createCollider']> | undefined;
  private patch: TerrainPatch | undefined;
  private built: WindowCentre | undefined;
  private clock: number | undefined;
  private owed = 0;

  constructor(options: SpikeWorldOptions) {
    this.options = options;
    this.reach = options.reach ?? DEFAULT_REACH;
    this.surfaceKind = options.surface;
    this.world = new options.api.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = STEP_SECONDS;
  }

  get surface(): SurfaceKind {
    return this.surfaceKind;
  }

  get terrainPatch(): TerrainPatch | undefined {
    return this.patch;
  }

  get carPresent(): boolean {
    return this.body !== undefined;
  }

  /** Puts the car in the world, replacing any earlier one, `liftMetres` above where it is parked. */
  addCar(model: CarModel, placement: ParkedPlacement, liftMetres: number): void {
    this.removeCar();
    const { RigidBodyDesc, ColliderDesc } = this.options.api;
    const [x, y, z] = placement.position;
    const [mx, my, mz] = model.centreOfMass;
    const [ix, iy, iz] = model.principalInertia;
    const body = this.world.createRigidBody(
      RigidBodyDesc.dynamic()
        .setTranslation(x, y + liftMetres, z)
        .setRotation({ x: 0, y: Math.sin(placement.yaw / 2), z: 0, w: Math.cos(placement.yaw / 2) })
        .setCcdEnabled(true)
        .setAdditionalMassProperties(
          model.massKg,
          { x: mx, y: my, z: mz },
          { x: ix, y: iy, z: iz },
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    for (const { min, max } of model.boxes) {
      // Mass comes from the body, so the shapes weigh nothing of their own.
      this.world.createCollider(
        ColliderDesc.cuboid((max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2)
          .setTranslation((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
          .setDensity(0),
        body,
      );
    }
    this.body = body;
    this.rebuildTerrain();
  }

  setSurface(kind: SurfaceKind): void {
    this.surfaceKind = kind;
    if (this.body) {
      this.rebuildTerrain();
    }
  }

  /** Steps what the simulation clock has run since the last call, and returns how many steps that was. */
  advance(simSeconds: number): number {
    if (this.clock === undefined || simSeconds < this.clock) {
      this.clock = simSeconds;
      this.owed = 0;
      return 0;
    }
    this.owed += simSeconds - this.clock;
    this.clock = simSeconds;
    let steps = 0;
    while (this.owed + STEP_TOLERANCE >= STEP_SECONDS && steps < MAX_STEPS_PER_ADVANCE) {
      this.step();
      this.owed -= STEP_SECONDS;
      steps++;
    }
    if (this.owed + STEP_TOLERANCE >= STEP_SECONDS) {
      this.owed = 0;
    }
    return steps;
  }

  step(): void {
    if (!this.body) {
      return;
    }
    const at = this.carPose()!.position;
    if (!this.built || !patchCovers(this.built, at, this.reach, REBUILD_MARGIN_METRES)) {
      this.rebuildTerrain();
    }
    this.world.step();
  }

  carPose(): CarPose | undefined {
    if (!this.body) {
      return undefined;
    }
    const { x, y, z } = this.body.translation();
    const { x: vx, y: vy, z: vz } = this.body.linvel();
    const { x: wx, y: wy, z: wz } = this.body.angvel();
    return {
      position: { x, y, z },
      rotation: this.body.rotation(),
      speed: Math.hypot(vx, vy, vz),
      angularSpeed: Math.hypot(wx, wy, wz),
    };
  }

  /**
   * Where straight down from `fromY` meets the terrain collider alone, ignoring the car. A ray that falls exactly on
   * the seam between two heightfield triangles can slip through, so a miss is retried a millimetre aside.
   */
  terrainTopAt(x: number, z: number, fromY: number): number | undefined {
    for (const aside of [0, SEAM_RETRY_METRES]) {
      const hit = this.world.castRay(
        new this.options.api.Ray({ x: x + aside, y: fromY, z: z + aside }, { x: 0, y: -1, z: 0 }),
        this.reach.belowMetres + this.reach.aboveMetres,
        true,
        undefined,
        undefined,
        undefined,
        this.body,
      );
      if (hit) {
        return fromY - hit.timeOfImpact;
      }
    }
    return undefined;
  }

  dispose(): void {
    this.world.free();
  }

  private removeCar(): void {
    if (this.body) {
      this.world.removeRigidBody(this.body);
      this.body = undefined;
    }
  }

  private rebuildTerrain(): void {
    const centre = this.carPose()!.position;
    if (this.terrain) {
      this.world.removeCollider(this.terrain, false);
    }
    this.patch = terrainPatch(this.surfaceKind, this.options.source, centre, this.reach);
    this.terrain = this.world.createCollider(patchCollider(this.options.api, this.patch));
    this.built = centre;
  }
}
