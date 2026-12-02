import { PHYSICS_RATE } from '@skelly/engine/session';
import type { CarModel, ParkedPlacement } from './carModel.ts';
import type { ContactModel, ContactModelFactory, SpikeApi, SpikeBody, SpikeWorldHandle } from './contactModel.ts';
import { type DriveInput, IDLE_INPUT, type WheelPose } from './driveInput.ts';
import {
  DEFAULT_RAMP_RUN_CELLS,
  type PatchReach,
  patchColliders,
  patchCovers,
  patchReads,
  type SurfaceKind,
  type TerrainPatch,
  type TerrainSource,
  terrainPatch,
  type WindowCentre,
} from './terrainSurfaces.ts';
import { GRAVITY } from './vehicleFrame.ts';

export const STEP_SECONDS = 1 / PHYSICS_RATE;

/**
 * A frame that owes more steps than this drops the rest, so a long jump of the simulation clock (a skip, compression
 * or a calendar seek) is not answered with a long catch-up. The cost is that the spike's time falls behind the game's
 * across such a jump.
 */
const MAX_STEPS_PER_ADVANCE = 8;

/** Float error in a sum of simulation ticks must not cost a step. */
const STEP_TOLERANCE = 1e-9;

/**
 * The terrain window follows the car, and is rebuilt once the car comes within `REBUILD_MARGIN` of its edge.
 *
 * @internal Exported for tests, which measure how much of it is left ahead of a fast car.
 */
export const DEFAULT_REACH: PatchReach = { halfMetres: 12, belowMetres: 6, aboveMetres: 8 };
const REBUILD_MARGIN_METRES = 5;

/** The solver's cost is averaged over a second of steps, so one slow step does not hide the rest. */
const SOLVER_WINDOW_STEPS = PHYSICS_RATE;

export interface CarPose {
  readonly position: WindowCentre;
  readonly rotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  /** The bearing of the car's ground velocity, as `Math.atan2(vx, vz)`. */
  readonly heading: number;
  readonly speed: number;
  readonly angularSpeed: number;
}

/**
 * Why the terrain collider was rebuilt: the car neared the window's edge (travel), an edit landed in what it was
 * built from (edit), or the world was set up or changed under the car (other).
 */
export type RebuildCause = 'travel' | 'edit' | 'other';

/** One terrain rebuild: where the window was centred, and its real time split between collecting and creating. */
export interface RebuildTiming {
  readonly cause: RebuildCause;
  readonly centre: WindowCentre;
  readonly collectRealMs: number;
  readonly collidersRealMs: number;
}

/** The real time one `step` spent, for measuring only: nothing here feeds back into the simulation. */
export interface StepTiming {
  readonly solverRealMs: number;
  readonly contactRealMs: number;
}

export interface SpikeWorldOptions {
  readonly api: SpikeApi;
  readonly source: TerrainSource;
  readonly surface: SurfaceKind;
  readonly reach?: PatchReach;
  /** The cells the ramps surface spreads a one-block rise over; the surface's default when absent. */
  readonly rampRunCells?: number;
  /** Whether the driven car's collision is swept between steps; on when absent, and off only to measure what it saves. */
  readonly carCcd?: boolean;
}

/**
 * A Rapier world beside the game's own simulation: one car body over one terrain collider that follows it. It steps
 * the fixed physics rate on the simulation's clock, so a paused simulation holds it still, and it registers nothing
 * the simulation saves. The terrain collider is rebuilt when the car nears the window's edge and when an edit lands
 * inside what it was built from.
 */
export class SpikeWorld {
  private readonly options: SpikeWorldOptions;
  private readonly reach: PatchReach;
  private readonly world: SpikeWorldHandle;
  private surfaceKind: SurfaceKind;
  private rampRunCells: number;
  private body: SpikeBody | undefined;
  private readonly parked: SpikeBody[] = [];
  private contact: ContactModel | undefined;
  private readonly solverRealMs: number[] = [];
  private terrain: ReturnType<InstanceType<SpikeApi['World']>['createCollider']>[] = [];
  private patch: TerrainPatch | undefined;
  private built: WindowCentre | undefined;
  private clock: number | undefined;
  private owed = 0;
  private stale = false;
  private readonly unwatch: () => void;

  constructor(options: SpikeWorldOptions) {
    this.options = options;
    this.unwatch = options.source.watch((changed) => {
      this.stale ||= this.patch !== undefined && patchReads(this.patch, changed);
    });
    this.reach = options.reach ?? DEFAULT_REACH;
    this.surfaceKind = options.surface;
    this.rampRunCells = options.rampRunCells ?? DEFAULT_RAMP_RUN_CELLS;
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

  /** What the driver asks of the car from the next step on. */
  driveInput: DriveInput = IDLE_INPUT;

  /** Runs before each step that moves a car, so the driver's input changes on simulation steps, not drawn frames. */
  beforeStep: (() => void) | undefined;

  /** Told after each step that moves a car, with what it cost; the perf recording listens here. */
  onStepTiming: ((timing: StepTiming) => void) | undefined;

  /** Told after every terrain rebuild, whether a step or a change of car, surface or ramp length caused it. */
  onRebuild: ((timing: RebuildTiming) => void) | undefined;

  /** How far the simulation clock has run into the next step, 0 to 1, for drawing between steps. */
  get stepShare(): number {
    return Math.min(1, Math.max(0, this.owed / STEP_SECONDS));
  }

  /** The real time Rapier's own step took, averaged over the last second of steps; undefined before any step. */
  get meanSolverRealMs(): number | undefined {
    const { length } = this.solverRealMs;
    return length === 0 ? undefined : this.solverRealMs.reduce((sum, each) => sum + each, 0) / length;
  }

  /** How many of the builds parked beside the car the solver has put to sleep. */
  get parkedAsleep(): number {
    return this.parked.filter((body) => body.isSleeping()).length;
  }

  /** The wheels as the contact model left them; empty while the car has none. */
  wheelPoses(): readonly WheelPose[] {
    return this.contact?.wheelPoses() ?? [];
  }

  /**
   * Puts the car in the world, replacing any earlier one, `liftMetres` above where it is parked. Without a contact
   * model the car stands on its wheels' own collision boxes; with one the wheels are the model's to place, so the hull
   * alone is the body's shape.
   */
  addCar(model: CarModel, placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    this.removeCar();
    const body = this.createBody(model, {
      boxes: contact ? model.hullBoxes : model.boxes,
      placement,
      liftMetres,
      ccd: this.options.carCcd ?? true,
    });
    this.body = body;
    this.rebuildTerrain('other');
    this.contact = contact?.({
      api: this.options.api,
      world: this.world,
      body,
      car: model,
      groundKnownAt: (point) => this.built !== undefined && patchCovers(this.built, point, this.reach, 0),
    });
  }

  /**
   * Parks a build as a body that nobody drives, standing on its wheels' boxes `liftMetres` above `placement`, to
   * measure what a street of resting builds costs the solver. The terrain follows only the car, so a build parked
   * outside its window falls.
   */
  addParked(model: CarModel, placement: ParkedPlacement, liftMetres: number): void {
    // A resting build moves too slowly to tunnel, so it pays for no swept collision.
    this.parked.push(this.createBody(model, { boxes: model.boxes, placement, liftMetres, ccd: false }));
  }

  setSurface(kind: SurfaceKind): void {
    this.surfaceKind = kind;
    if (this.body) {
      this.rebuildTerrain('other');
    }
  }

  /** Rebuilds the terrain when the run length changes under ramps, so a patch's reads are always those of the length it was built with; other surfaces ignore it. */
  setRampRunCells(cells: number): void {
    if (cells === this.rampRunCells) {
      return;
    }
    this.rampRunCells = cells;
    if (this.body && this.surfaceKind === 'ramps') {
      this.rebuildTerrain('other');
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
      steps += 1;
    }
    if (this.owed + STEP_TOLERANCE >= STEP_SECONDS) {
      this.owed = 0;
    }
    return steps;
  }

  /** Steps the world once; true when the step first rebuilt the terrain collider, which costs far more than a step. */
  step(): boolean {
    if (!this.body) {
      return false;
    }
    const at = this.carPose()!.position;
    const rebuilt = this.stale || !this.built || !patchCovers(this.built, at, this.reach, REBUILD_MARGIN_METRES);
    if (rebuilt) {
      this.rebuildTerrain(this.stale ? 'edit' : 'travel');
    }
    this.beforeStep?.();
    // A collider joins the query structures at the next step, so a ray cast now would miss the ground just built.
    const contactStarted = performance.now();
    if (!rebuilt) {
      this.contact?.step(this.driveInput);
    }
    const solverStarted = performance.now();
    this.world.step();
    const solverRealMs = performance.now() - solverStarted;
    this.solverRealMs.push(solverRealMs);
    if (this.solverRealMs.length > SOLVER_WINDOW_STEPS) {
      this.solverRealMs.shift();
    }
    this.onStepTiming?.({ solverRealMs, contactRealMs: solverStarted - contactStarted });
    return rebuilt;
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
      heading: Math.atan2(vx, vz),
      speed: Math.hypot(vx, vy, vz),
      angularSpeed: Math.hypot(wx, wy, wz),
    };
  }

  dispose(): void {
    this.unwatch();
    this.world.free();
  }

  private removeCar(): void {
    this.contact?.dispose?.();
    this.contact = undefined;
    if (this.body) {
      this.world.removeRigidBody(this.body);
      this.body = undefined;
    }
  }

  private createBody(
    model: CarModel,
    {
      boxes,
      placement,
      liftMetres,
      ccd,
    }: { boxes: CarModel['boxes']; placement: ParkedPlacement; liftMetres: number; ccd: boolean },
  ): SpikeBody {
    const { RigidBodyDesc, ColliderDesc } = this.options.api;
    const [x, y, z] = placement.position;
    const [mx, my, mz] = model.centreOfMass;
    const [ix, iy, iz] = model.inertiaDiagonal;
    const body = this.world.createRigidBody(
      RigidBodyDesc.dynamic()
        .setTranslation(x, y + liftMetres, z)
        .setRotation({ x: 0, y: Math.sin(placement.yaw / 2), z: 0, w: Math.cos(placement.yaw / 2) })
        .setCcdEnabled(ccd)
        .setAdditionalMassProperties(
          model.massKg,
          { x: mx, y: my, z: mz },
          { x: ix, y: iy, z: iz },
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    for (const { min, max } of boxes) {
      // Mass comes from the body, so the shapes weigh nothing of their own.
      this.world.createCollider(
        ColliderDesc.cuboid((max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2)
          .setTranslation((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
          .setDensity(0),
        body,
      );
    }
    return body;
  }

  private rebuildTerrain(cause: RebuildCause): void {
    const centre = this.carPose()!.position;
    const started = performance.now();
    for (const collider of this.terrain) {
      this.world.removeCollider(collider, false);
    }
    const removed = performance.now();
    this.patch = terrainPatch(this.surfaceKind, this.options.source, centre, {
      ...this.reach,
      rampRunCells: this.rampRunCells,
    });
    const collected = performance.now();
    this.terrain = patchColliders(this.options.api, this.patch).map((desc) => this.world.createCollider(desc));
    const finished = performance.now();
    this.built = centre;
    this.stale = false;
    this.onRebuild?.({
      cause,
      centre,
      collectRealMs: collected - removed,
      collidersRealMs: removed - started + (finished - collected),
    });
  }
}
