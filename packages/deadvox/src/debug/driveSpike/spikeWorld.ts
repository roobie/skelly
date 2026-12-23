import { atan2Of, sinCosOf } from '@skelly/engine/math';
import { PHYSICS_RATE } from '@skelly/engine/session';
import type { CarModel } from '@skelly/engine/vehicles';
import {
  type BodyPose,
  type DriveInput,
  type DriveReading,
  IDLE_INPUT,
  type ParkedPlacement,
  Powertrain,
  type PowertrainState,
  type WheelPose,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import {
  type ContactModel,
  type ContactModelFactory,
  type ContactState,
  type MotionApi,
  type MotionBody,
  type MotionWorld,
  STEP_SECONDS,
} from '../../vehicleMotion/contactModel.ts';
import { FORWARD } from '../../vehicleMotion/frameAxes.ts';
import {
  type RebuildCause,
  TerrainColliders,
  type TerrainObserver,
  type TerrainState,
  type TerrainUpdate,
} from '../../vehicleMotion/terrainColliders.ts';
import type { PatchReach, TerrainPatch, TerrainSource, WindowCentre } from '../../vehicleMotion/terrainSurfaces.ts';

/** Reused by `SpikeWorld.speedometerSpeed`, which runs every drawn frame. */
const SCRATCH_NOSE = new Vector3();
const SCRATCH_VELOCITY = new Vector3();
const SCRATCH_TURN = new Quaternion();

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
  readonly angularVelocity: { readonly x: number; readonly y: number; readonly z: number };
}

/**
 * One change to the terrain colliders, with where the car was when it came and its real time, split between gathering
 * the pieces and the colliders.
 */
export interface RebuildTiming extends TerrainUpdate {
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
  readonly api: MotionApi;
  readonly source: TerrainSource;
  /** The downward acceleration content states; see `worldGravity`. */
  readonly gravity: number;
  readonly reach?: PatchReach;
  /** Whether the driven car's collision is swept between steps; on when absent, and off only to measure what it saves. */
  readonly carCcd?: boolean;
  /**
   * Whether a build with a manual gearbox is shifted by its driver. When absent the bench shifts it as an automatic
   * box would, so a probe that only holds the pedal measures the car and not a driver's shifting.
   */
  readonly handShifted?: boolean;
}

/** How much harder another gear must pull before the bench shifts a manual box for a probe; see `SpikeWorldOptions`. */
const BENCH_SHIFT_MARGIN = 0.05;

/** A body upright at `placement`, `liftMetres` above it. */
const setOn = ({ position: [x, y, z], yaw }: ParkedPlacement, liftMetres: number): BodyPose => {
  const { sin, cos } = sinCosOf(yaw / 2);
  return { position: { x, y: y + liftMetres, z }, rotation: { x: 0, y: sin, z: 0, w: cos } };
};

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

/**
 * The driven car between two whole steps, as plain data. The build itself and its powertrain are not in it: they are
 * the caller's to keep, the powertrain as `Powertrain`, `state`, gives it.
 */
export interface SpikeState {
  /** The handle of the car's body in the solver's snapshot. */
  readonly body: number;
  readonly terrain: TerrainState;
  readonly contact: ContactState;
  /** The solver's snapshot keeps the body's locked axes, but not that they are a hold `release` may lift. */
  readonly held: boolean;
}

export interface SpikeSnapshot extends SpikeState {
  /** The solver's own snapshot: its contacts and warm start cannot be rebuilt from pose and velocity. */
  readonly solver: Uint8Array;
}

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
  private world: MotionWorld;
  private terrain: TerrainColliders;
  /** When the last terrain update's halves began and ended, for measuring only. */
  private readonly terrainClock = { started: 0, collected: 0, built: 0 };
  private readonly terrainObserver: TerrainObserver = {
    updateStarted: () => {
      this.terrainClock.started = performance.now();
    },
    piecesCollected: () => {
      this.terrainClock.collected = performance.now();
    },
    collidersBuilt: () => {
      this.terrainClock.built = performance.now();
    },
  };
  private car: SpikeCar | undefined;
  private body: MotionBody | undefined;
  private readonly parked: MotionBody[] = [];
  private contact: ContactModel | undefined;
  private contactSteer = 0;
  /** The car's body is locked where it was found; see `addHeldCar`. */
  private held = false;
  private readonly solverRealMs: number[] = [];
  private clock: number | undefined;
  private owed = 0;

  constructor(options: SpikeWorldOptions) {
    this.options = options;
    this.reach = options.reach ?? DEFAULT_REACH;
    this.world = new options.api.World({ x: 0, y: -options.gravity, z: 0 });
    this.world.timestep = STEP_SECONDS;
    this.terrain = this.terrainOf();
  }

  /** Terrain colliders in the current world, timed by the bench's clock. */
  private terrainOf(saved?: TerrainState): TerrainColliders {
    const terrain = new TerrainColliders(this.options.api, this.world, this.options.source, saved);
    terrain.observer = this.terrainObserver;
    return terrain;
  }

  /**
   * Leans the bench's gravity to `grade`, as rise over run towards +z, so a probe can stand a build on a grade or tilt a
   * parked one slowly. Leaning gravity rather than the terrain keeps the grade exact and free of voxel seams. A model that
   * reads the ground's steepness from the world's up, as the arcade model does, takes the tilted ground for level.
   */
  lean(grade: number): void {
    const across = 1 / Math.sqrt(1 + grade * grade);
    const { gravity } = this.options;
    this.world.gravity = { x: 0, y: -gravity * across, z: -gravity * grade * across };
  }

  /** The terrain colliders' patches, one per piece; see `TerrainColliders.patches`. */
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

  /** Runs after each step that moves a car, for what counts in simulation steps where the car has got to. */
  afterStep: (() => void) | undefined;

  /** Told after each step that moves a car, with what it cost; the perf recording listens here. */
  onStepTiming: ((timing: StepTiming) => void) | undefined;

  /** Told after every change to the terrain colliders, whether a step or a change of car caused it. */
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
    const poses = this.contact?.wheelPoses() ?? [];
    // A held body does not ride its springs, so its wheels hang as the standing build has them, not as the model's
    // springs would, which have felt no ground on the first steps and see a gap under a car held off its balance.
    return this.held ? poses.map((pose) => ({ ...pose, suspensionMetres: 0 })) : poses;
  }

  /** The car's gear and engine speed as the contact model left them; none while the car has no powertrain. */
  driveReading(): DriveReading | undefined {
    return this.contact?.driveReading?.();
  }

  /**
   * The speed in metres a second a speedometer shows: what the driven wheels turn the gearbox at where the model spins
   * them, and otherwise the body's speed along its nose. Astern it is below none.
   */
  speedometerSpeed(): number {
    const driven = this.contact?.roadSpeed?.();
    if (driven !== undefined || !this.body) {
      return driven ?? 0;
    }
    const { x, y, z, w } = this.body.rotation();
    const nose = SCRATCH_NOSE.copy(FORWARD).applyQuaternion(SCRATCH_TURN.set(x, y, z, w));
    return SCRATCH_VELOCITY.copy(this.body.linvel()).dot(nose);
  }

  /**
   * How far the car's clutch is in now, read off its powertrain rather than its last step, since a sleeping body's
   * box still takes a shift; in for a build with no drive.
   */
  clutchEngagement(): number {
    return this.car?.powertrain?.selected.clutchEngagement ?? 1;
  }

  /**
   * Puts the car in the world, replacing any earlier one, `liftMetres` above where it is parked. Without a contact
   * model the car stands on its wheels' own collision boxes; with one the wheels are the model's to place, so the hull
   * alone is the body's shape. Its engine runs from the start, so a probe that only holds the pedal drives.
   */
  addCar(model: CarModel, placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    this.car = this.carOf(model);
    this.setDown(this.car, setOn(placement, liftMetres), contact);
  }

  /** `addCar` for a car as its driver finds it, its engine stopped. */
  addStoppedCar(model: CarModel, placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    this.car = this.carOf(model, { running: false });
    this.setDown(this.car, setOn(placement, liftMetres), contact);
  }

  /**
   * `addStoppedCar` for a car its driver gets into where it stands: locked in the very pose `at` until `release`. A
   * standing build need not be in balance on its springs (one short of a wheel is drawn level), so a free body would
   * move under a driver who has asked nothing of it.
   */
  addHeldCar(model: CarModel, at: BodyPose, contact?: ContactModelFactory): void {
    this.car = this.carOf(model, { running: false });
    this.setDown(this.car, at, contact);
    this.lock(true);
  }

  /**
   * The driven car's build has changed under it: the same car as `model` now has it, where it is and moving as it was,
   * its powertrain carrying on. `hold` locks it there, as `addHeldCar` does.
   */
  refit(model: CarModel, hold: boolean, contact?: ContactModelFactory): void {
    const pose = this.carPose();
    if (!(this.car && pose)) {
      return;
    }
    // An engine fitted where none was stands stopped.
    this.car = this.carOf(model, this.car.powertrain?.state() ?? { running: false });
    this.setDown(this.car, pose, contact);
    if (hold) {
      this.lock(true);
    } else {
      this.body!.setLinvel(pose.velocity, true);
      this.body!.setAngvel(pose.angularVelocity, true);
    }
  }

  /** Lets a held car move; nothing for any other. */
  release(): void {
    if (this.held) {
      this.lock(false);
    }
  }

  private lock(held: boolean): void {
    this.held = held;
    this.body?.lockTranslations(held, true);
    this.body?.lockRotations(held, true);
  }

  /** `model` as it is driven here, with its powertrain made from `from`. */
  private carOf(model: CarModel, from?: PowertrainState | Pick<PowertrainState, 'running'>): SpikeCar {
    const driven = this.options.handShifted ? model : shiftedByBench(model);
    return {
      model,
      driven,
      powertrain:
        driven.drive &&
        new Powertrain(
          driven.drive,
          driven.wheels.map(({ leg }) => leg),
          STEP_SECONDS,
          from,
        ),
    };
  }

  /** The driven car's powertrain, which outlives the body and contact model that drive with it. */
  get powertrain(): Powertrain | undefined {
    return this.car?.powertrain;
  }

  /** The plain data of the driven car between steps; none without a car under a contact model. */
  state(): SpikeState | undefined {
    const contact = this.contact?.state();
    return this.body && contact && { body: this.body.handle, terrain: this.terrain.state(), contact, held: this.held };
  }

  /** What a save of the drive holds; call only between whole steps. It is one car's: parked cars are refused. */
  snapshot(): SpikeSnapshot | undefined {
    if (this.parked.length > 0) {
      throw new Error('A drive cannot be saved from a world with parked cars');
    }
    const state = this.state();
    return state && { ...state, solver: this.world.takeSnapshot() };
  }

  /**
   * Takes back `saved` into a fresh world over the same ground: the drive goes on as the one it was taken from, given
   * the same `model`, the contact model it named and the powertrain as it was.
   */
  restoreCar(model: CarModel, saved: SpikeSnapshot, contact: ContactModelFactory, powertrain?: PowertrainState): void {
    if (this.car || this.parked.length > 0) {
      throw new Error('A drive can only be restored into a world with no car and no parked cars');
    }
    this.terrain.dispose();
    this.world.free();
    this.world = this.options.api.World.restoreSnapshot(saved.solver);
    this.terrain = this.terrainOf(saved.terrain);
    this.car = this.carOf(model, powertrain);
    this.body = this.world.getRigidBody(saved.body);
    this.takeOver(this.car, this.body, contact);
    this.contact!.restore(saved.contact);
    this.contactSteer = saved.contact.steer;
    this.held = saved.held;
  }

  /**
   * Sets the car down again at rest, `liftMetres` above `placement`, under `contact`. It is the same car, so its
   * powertrain carries on as it was: the gear its driver chose stays, and a stopped engine still needs its starter.
   */
  moveCar(placement: ParkedPlacement, liftMetres: number, contact?: ContactModelFactory): void {
    if (this.car) {
      this.setDown(this.car, setOn(placement, liftMetres), contact);
    }
  }

  private setDown(car: SpikeCar, at: BodyPose, contact: ContactModelFactory | undefined): void {
    this.removeBody();
    const { model } = car;
    const body = this.createBody(model, {
      boxes: contact ? model.hullBoxes : model.boxes,
      at,
      ccd: this.options.carCcd ?? true,
    });
    this.body = body;
    this.updateTerrain('other');
    this.takeOver(car, body, contact);
  }

  private takeOver({ driven, powertrain }: SpikeCar, body: MotionBody, contact: ContactModelFactory | undefined): void {
    this.contact = contact?.({
      api: this.options.api,
      world: this.world,
      body,
      car: driven,
      gravity: this.options.gravity,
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
    this.parked.push(this.createBody(model, { boxes: model.boxes, at: setOn(placement, liftMetres), ccd: false }));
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
      // A save is JSON, which turns a steer of -0 into 0, so the drive takes it as 0 from the start.
      const asked = this.driveInput;
      const input = Object.is(asked.steer, -0) ? { ...asked, steer: 0 } : asked;
      this.contact.step(input);
      this.contactSteer = input.steer;
    }
    const solverStarted = performance.now();
    this.world.step();
    this.terrain.stepped();
    const solverRealMs = performance.now() - solverStarted;
    this.solverRealMs.push(solverRealMs);
    if (this.solverRealMs.length > SOLVER_WINDOW_STEPS) {
      this.solverRealMs.shift();
    }
    this.onStepTiming?.({ solverRealMs, contactRealMs: solverStarted - contactStarted });
    this.afterStep?.();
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
      angularVelocity: { x: wx, y: wy, z: wz },
    };
  }

  dispose(): void {
    this.terrain.dispose();
    this.world.free();
  }

  /** Takes the car's body and contact model out of the world; the car itself, and so its powertrain, stays. */
  private removeBody(): void {
    this.held = false;
    this.contact = undefined;
    this.contactSteer = 0;
    if (this.body) {
      this.world.removeRigidBody(this.body);
      this.body = undefined;
    }
  }

  private createBody(
    model: CarModel,
    { boxes, at, ccd }: { boxes: CarModel['boxes']; at: BodyPose; ccd: boolean },
  ): MotionBody {
    const { RigidBodyDesc, ColliderDesc } = this.options.api;
    const { x, y, z } = at.position;
    const [mx, my, mz] = model.centreOfMass;
    const [ix, iy, iz] = model.inertiaDiagonal;
    const body = this.world.createRigidBody(
      RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setRotation(at.rotation)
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

  /** Brings the terrain colliders to the window around the car; `cause` names a change made under it. */
  private updateTerrain(cause?: RebuildCause): TerrainUpdate | undefined {
    const centre = this.carPose()!.position;
    const update = this.terrain.update({ centre, reach: this.reach }, cause);
    if (update) {
      const { started, collected, built } = this.terrainClock;
      this.onRebuild?.({ ...update, centre, collectRealMs: collected - started, collidersRealMs: built - collected });
    }
    return update;
  }
}
