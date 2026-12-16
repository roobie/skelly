import { PHYSICS_RATE } from '@skelly/engine/session';
import { type DriveInput, type DriveReading, Powertrain, type PressureTuning } from '@skelly/engine/vehicles';
import type { PhysicsParams, SolidAt } from '@skelly/engine/world';
import { HULL_GROUPS, type ImpactApi } from '../../vehicleImpact/groups.ts';
import { ImpactLayer } from '../../vehicleImpact/impactLayer.ts';
import { CAR_BUILD, CarImpact, type HullCollider } from './carImpact.ts';
import type { CarModel, ParkedPlacement } from './carModel.ts';
import type { ContactModel, ContactModelFactory, SpikeApi, SpikeBody, SpikeWorldHandle } from './contactModel.ts';
import { IDLE_INPUT, type WheelPose } from './driveInput.ts';
import { atan2Of, sinCosOf } from './exactTrig.ts';
import { type RebuildCause, TerrainColliders, type TerrainUpdate } from './terrainColliders.ts';
import type { PatchReach, SurfaceKind, TerrainPatch, TerrainSource, WindowCentre } from './terrainSurfaces.ts';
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
 * How far the terrain colliders reach around the car, which they follow piece by piece.
 *
 * @internal Exported for tests, which generate the ground it reaches before they measure.
 */
export const DEFAULT_REACH: PatchReach = { halfMetres: 12, belowMetres: 6, aboveMetres: 8 };

/** The solver's cost is averaged over a second of steps, so one slow step does not hide the rest. */
const SOLVER_WINDOW_STEPS = PHYSICS_RATE;

export interface CarPose {
  readonly position: WindowCentre;
  readonly rotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  /** The bearing of the car's ground velocity, as `Math.atan2(vx, vz)`. */
  readonly heading: number;
  readonly velocity: { readonly x: number; readonly y: number; readonly z: number };
  readonly speed: number;
  readonly angularSpeed: number;
}

/** One change to the terrain colliders, with where the car was when it came. */
export interface RebuildTiming extends TerrainUpdate {
  readonly centre: WindowCentre;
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
  /** Whether the driven car's collision is swept between steps; on when absent, and off only to measure what it saves. */
  readonly carCcd?: boolean;
  /**
   * Whether a build with a manual gearbox is shifted by its driver. When absent the bench shifts it as an automatic
   * box would, so a probe that only holds the pedal measures the car and not a driver's shifting.
   */
  readonly handShifted?: boolean;
  /** Where the car meets people on foot; when absent the world has no impact layer and steps exactly as it did before. */
  readonly impact?: SpikeImpact | undefined;
}

/** What the impact layer needs of the game around the world: the engine's rules for a body on foot, and the tuning. */
interface SpikeImpact {
  /** The Rapier seam with what participants and running gear need beyond the world's own: body types and pair filters. */
  readonly api: SpikeApi & ImpactApi;
  readonly isSolid: SolidAt;
  readonly params: PhysicsParams;
  readonly tuning: PressureTuning;
  /** How far apart a car and a person must be, in metres, before one strike is over and the next is new. */
  readonly releaseMetres: number;
  /** How fast a shoved person slows on the ground, in metres a second squared. */
  readonly groundDeceleration: number;
  readonly onRelease?: (participantId: string, step: number) => void;
}

/** How much harder another gear must pull before the bench shifts a manual box for a probe; see `SpikeWorldOptions`. */
const BENCH_SHIFT_MARGIN = 0.05;

/** `model` with a manual gearbox turned into an automatic one of the same gears. */
const shiftedByBench = (model: CarModel): CarModel => {
  const gearbox = model.drive?.gearbox;
  if (!(model.drive && gearbox?.shift === 'manual')) {
    return model;
  }
  const { ratios, reverseRatio } = gearbox;
  return {
    ...model,
    drive: { ...model.drive, gearbox: { shift: 'automatic', ratios, reverseRatio, shiftMargin: BENCH_SHIFT_MARGIN } },
  };
};

/** The car being driven: the build, the build as its box is shifted here, and the powertrain that is its own. */
interface SpikeCar {
  readonly model: CarModel;
  readonly driven: CarModel;
  readonly powertrain: Powertrain | undefined;
}

/**
 * A Rapier world beside the game's own simulation: one car body over the terrain colliders that follow it. It steps
 * the fixed physics rate on the simulation's clock, so a paused simulation holds it still, and it registers nothing
 * the simulation saves. The terrain colliders follow the car piece by piece, and a piece is rebuilt when an edit
 * lands inside what it was built from.
 */
export class SpikeWorld {
  private readonly options: SpikeWorldOptions;
  private readonly reach: PatchReach;
  private readonly world: SpikeWorldHandle;
  private readonly terrain: TerrainColliders;
  private surfaceKind: SurfaceKind;
  private car: SpikeCar | undefined;
  private body: SpikeBody | undefined;
  private readonly parked: SpikeBody[] = [];
  private contact: ContactModel | undefined;
  private carImpact: CarImpact | undefined;
  private readonly impactLayer: ImpactLayer | undefined;
  private stepNumber = 0;
  private contactSteer = 0;
  private readonly solverRealMs: number[] = [];
  private clock: number | undefined;
  private owed = 0;

  constructor(options: SpikeWorldOptions) {
    this.options = options;
    this.reach = options.reach ?? DEFAULT_REACH;
    this.surfaceKind = options.surface;
    this.world = new options.api.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = STEP_SECONDS;
    this.terrain = new TerrainColliders(options.api, this.world, options.source);
    const { impact } = options;
    this.impactLayer =
      impact &&
      new ImpactLayer({
        ...impact,
        world: this.world,
        blockSize: options.source.blockSize,
        stepSimSeconds: STEP_SECONDS,
      });
  }

  /** The layer people on foot meet the car through; none unless the world was made with `impact`. */
  get impact(): ImpactLayer | undefined {
    return this.impactLayer;
  }

  /**
   * Leans the bench's gravity to `grade`, as rise over run towards +z, so a probe can stand a build on a grade or tilt a
   * parked one slowly. Leaning gravity rather than the terrain keeps the grade exact and free of voxel seams. A model that
   * reads the ground's steepness from the world's up, as the arcade model does, takes the tilted ground for level.
   */
  lean(grade: number): void {
    const across = 1 / Math.sqrt(1 + grade * grade);
    this.world.gravity = { x: 0, y: -GRAVITY * across, z: -GRAVITY * grade * across };
  }

  get surface(): SurfaceKind {
    return this.surfaceKind;
  }

  /** The patches the terrain colliders were built from, one per piece. */
  terrainPatches(): TerrainPatch[] {
    return this.terrain.patches();
  }

  /** Counts the terrain colliders' changes, so a reader of `terrainPatches` knows when to read them again. */
  get terrainRevision(): number {
    return this.terrain.revision;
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

  /** Told after every change to the terrain colliders, whether a step or a change of car or surface caused it. */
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

  /** The steering shared by the drawn wheels, even if fresh terrain held back the latest input. */
  get appliedSteer(): number {
    return this.contactSteer;
  }

  /** The wheels as the contact model left them; empty while the car has none. */
  wheelPoses(): readonly WheelPose[] {
    return this.contact?.wheelPoses() ?? [];
  }

  /** The car's gear and engine speed as the contact model left them; none while the car has no powertrain. */
  driveReading(): DriveReading | undefined {
    return this.contact?.driveReading?.();
  }

  /**
   * Puts the car in the world, replacing any earlier one, `liftMetres` above where it is parked. Without a contact
   * model the car stands on its wheels' own collision boxes; with one the wheels are the model's to place, so the hull
   * alone is the body's shape.
   */
  addCar(model: CarModel, placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    const driven = this.options.handShifted ? model : shiftedByBench(model);
    const powertrain =
      driven.drive &&
      new Powertrain(
        driven.drive,
        driven.wheels.map(({ leg }) => leg),
        STEP_SECONDS,
      );
    this.car = { model, driven, powertrain };
    this.setDown(this.car, placement, liftMetres, contact);
  }

  /**
   * Sets the car down again at rest, `liftMetres` above `placement`, under `contact`. It is the same car, so its
   * powertrain carries on as it was: the gear its driver chose stays, and a stalled engine still needs its starter.
   */
  moveCar(placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    if (this.car) {
      this.setDown(this.car, placement, liftMetres, contact);
    }
  }

  private setDown(
    { model, driven, powertrain }: SpikeCar,
    placement: ParkedPlacement,
    liftMetres: number,
    contact: ContactModelFactory | undefined,
  ): void {
    this.removeBody();
    const { body, colliders } = this.createBody(model, {
      boxes: contact ? model.hullBoxes : model.boxes,
      placement,
      liftMetres,
      ccd: this.options.carCcd ?? true,
    });
    this.body = body;
    this.carImpact = this.impactLayer && new CarImpact(this.impactLayer.builds, body, model, colliders);
    this.updateTerrain('other');
    this.contact = contact?.({
      api: this.options.api,
      world: this.world,
      body,
      car: driven,
      powertrain,
      groundKnownAt: (point) => this.terrain.covers(point),
    });
  }

  /**
   * Parks a build as a body that nobody drives, standing on its wheels' boxes `liftMetres` above `placement`, to
   * measure what a street of resting builds costs the solver. The terrain follows only the car, so a build parked
   * outside its window falls.
   */
  addParked(model: CarModel, placement: ParkedPlacement, liftMetres: number): void {
    // A resting build moves too slowly to tunnel, so it pays for no swept collision.
    this.parked.push(this.createBody(model, { boxes: model.boxes, placement, liftMetres, ccd: false }).body);
  }

  setSurface(kind: SurfaceKind): void {
    this.surfaceKind = kind;
    if (this.body) {
      this.updateTerrain('other');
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

  /** Steps the world once; true when the step first changed the terrain colliders. */
  step(): boolean {
    if (!this.body) {
      return false;
    }
    const update = this.updateTerrain();
    this.beforeStep?.();
    // A collider joins the query structures at the next step, so a ray cast now would miss ground just built under
    // the car.
    const contactStarted = performance.now();
    if (this.contact && this.terrain.settledNearCar) {
      const input = this.driveInput;
      this.contact.step(input);
      this.contactSteer = input.steer;
    }
    this.impactLayer?.decide(this.stepNumber);
    this.carImpact?.follow(this.wheelPoses(), this.impactLayer?.isActive(CAR_BUILD) === true);
    this.impactLayer?.beforeSolve(this.stepNumber);
    const solverStarted = performance.now();
    this.world.step();
    this.impactLayer?.afterSolve(this.stepNumber);
    this.stepNumber += 1;
    this.terrain.stepped();
    const solverRealMs = performance.now() - solverStarted;
    this.solverRealMs.push(solverRealMs);
    if (this.solverRealMs.length > SOLVER_WINDOW_STEPS) {
      this.solverRealMs.shift();
    }
    this.onStepTiming?.({ solverRealMs, contactRealMs: solverStarted - contactStarted });
    return update !== undefined;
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
      heading: atan2Of(vx, vz),
      velocity: { x: vx, y: vy, z: vz },
      speed: Math.sqrt(vx * vx + vy * vy + vz * vz),
      angularSpeed: Math.sqrt(wx * wx + wy * wy + wz * wz),
    };
  }

  dispose(): void {
    this.terrain.dispose();
    this.world.free();
  }

  /** Takes the car's body and contact model out of the world; the car itself, and so its powertrain, stays. */
  private removeBody(): void {
    this.contact?.dispose?.();
    this.contact = undefined;
    this.carImpact?.dispose();
    this.carImpact = undefined;
    this.contactSteer = 0;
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
  ): { body: SpikeBody; colliders: HullCollider[] } {
    const { RigidBodyDesc, ColliderDesc } = this.options.api;
    const [x, y, z] = placement.position;
    const turn = sinCosOf(placement.yaw / 2);
    const [mx, my, mz] = model.centreOfMass;
    const [ix, iy, iz] = model.inertiaDiagonal;
    const body = this.world.createRigidBody(
      RigidBodyDesc.dynamic()
        .setTranslation(x, y + liftMetres, z)
        .setRotation({ x: 0, y: turn.sin, z: 0, w: turn.cos })
        .setCcdEnabled(ccd)
        .setAdditionalMassProperties(
          model.massKg,
          { x: mx, y: my, z: mz },
          { x: ix, y: iy, z: iz },
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    const colliders = boxes.map(({ min, max }) => ({
      // Mass comes from the body, so the shapes weigh nothing of their own.
      collider: this.world.createCollider(
        ColliderDesc.cuboid((max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2)
          .setTranslation((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
          .setDensity(0)
          .setCollisionGroups(HULL_GROUPS),
        body,
      ),
      min,
      max,
    }));
    return { body, colliders };
  }

  /** Brings the terrain colliders to the window around the car; `cause` names a change made under it. */
  private updateTerrain(cause?: RebuildCause): TerrainUpdate | undefined {
    const centre = this.carPose()!.position;
    const update = this.terrain.update({ kind: this.surfaceKind, centre, reach: this.reach }, cause);
    if (update) {
      this.onRebuild?.({ ...update, centre });
    }
    return update;
  }
}
