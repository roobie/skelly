/**
 * The one owner of where a moving build is. A build at rest is a saved pose; a moving one is a body in the port's solver
 * that blocks no cells, and the owner carries the build by it each physics step.
 */

import { claimed } from '../core/capabilities.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { type CoreMessageKey, coreMessage } from '../core/coreText.ts';
import type { Body } from '../core/physics.ts';
import { playerTuning } from '../core/playerTuning.ts';
import { payStart } from '../core/vehicleBattery.ts';
import { type CarModel, carModelOf, parkedPlacementOf } from '../core/vehicleCarModel.ts';
import { type DriveInput, IDLE_INPUT, type WheelPose } from '../core/vehicleDriveInput.ts';
import {
  type DriveReading,
  drivesAWheel,
  type EngineWork,
  type LockChange,
  type LockStage,
  Powertrain,
  type PowertrainState,
} from '../core/vehicleDriveline.ts';
import { engineStep, supplyLost } from '../core/vehicleEngineStep.ts';
import { engineOf } from '../core/vehicleFuel.ts';
import { starterRefusal, starterRefusalMessage } from '../core/vehicleIgnition.ts';
import type { DrivenState, VehicleInstance, VehicleInstances } from '../core/vehicleInstances.ts';
import type {
  DriverState,
  MotionStep,
  MovingBuild,
  VehicleMotionPort,
  VehicleMotionState,
  Velocity,
} from '../core/vehicleMotionPort.ts';
import type { ObstacleSource } from '../core/vehicleObstacles.ts';
import { type BodyPose, bodyPoseOf, carriedPose, IDENTITY_POSE } from '../core/vehiclePose.ts';
import { asksToStart, atRest, type RestState, restStep } from '../core/vehicleRest.ts';
import { passCommands, steersByTracks } from '../core/vehicleWheelDrive.ts';
import { DriveControls, type DriveKeys } from './driverControls.ts';
import type { PlayerSeat } from './playerSeat.ts';

/** How long a build left moving by a dead driver may take to come to rest before it is parked anyway. */
const DEAD_DRIVER_SIM_SECONDS = 10;
const AT_REST: Velocity = { x: 0, y: 0, z: 0 };
const NO_KEYS: DriveKeys = { throttle: false, brake: false, left: false, right: false, starter: false };

/** What says which differentials are locked, by their roles in the order they are engaged in. */
const LOCKED_WORDS: Readonly<Record<string, CoreMessageKey>> = {
  '': 'diffLocksOpen',
  centre: 'diffLocksCentre',
  rear: 'diffLocksRear',
  front: 'diffLocksFront',
  'centre rear': 'diffLocksCentreRear',
  'centre front': 'diffLocksCentreFront',
  'rear front': 'diffLocksFrontRear',
  'centre rear front': 'diffLocksAll',
};

const LOCK_REFUSALS = {
  unfitted: 'diffLocksUnfitted',
  incomplete: 'diffLocksIncomplete',
  tooFast: 'diffLocksTooFast',
} as const satisfies Record<string, CoreMessageKey>;

/** The differentials `stage` has locked on `car`. */
const lockedRoles = ({ drive }: CarModel, stage: LockStage): readonly string[] => {
  const steps = drive?.locks?.steps ?? [];
  const reached = steps.findIndex(({ role }) => role === stage) + 1;
  return steps.slice(0, reached).flatMap(({ role, lost }) => (lost ? [] : [role]));
};

export interface VehicleMotionOptions {
  readonly registry: Registry;
  readonly vehicles: VehicleInstances;
  readonly blockSize: number;
  readonly stepSimSeconds: number;
  readonly seat: PlayerSeat;
  /** The controlled character's body, which a new character replaces in place. */
  readonly body: () => Body;
  /** Without one no build starts, and a save of a moving build is refused. */
  readonly port: VehicleMotionPort | undefined;
  /** What a moving build meets besides the ground. */
  readonly obstacles: ObstacleSource;
  readonly dead: () => boolean;
  readonly unconscious: () => boolean;
  readonly compressed: () => boolean;
  /** The cells build `vehicleId` blocks as it stands. */
  readonly cellsOf: (vehicleId: number) => readonly Readonly<Vec3>[];
  /** Told the cells a build has left as it starts, so what rested on it falls. */
  readonly vacated: (cells: readonly Readonly<Vec3>[]) => void;
  /** Tells the player what happened to the car they sit in. */
  readonly notice: (text: string) => void;
  /** Answers a press the car refused. */
  readonly refuse: (text: string) => void;
  /** Sounds what a driver's own hand did to the car, heard by them alone. */
  readonly play: (sound: string) => void;
}

/** What a drawing and a sound read of a build a driver may work. Reading it changes nothing. */
export interface DriveView {
  /** Where the body stood as the last physics step began; `pose` for a build at rest. */
  readonly from: BodyPose;
  readonly pose: BodyPose;
  readonly velocity: Velocity;
  /** The wheels as the last step posed them; none for a build at rest, whose wheels stand as built. */
  readonly wheels: readonly WheelPose[];
  /** What the driver asked of the last step, or asks of the next one of a build at rest. */
  readonly input: DriveInput;
  /** None for a build with no engine. */
  readonly reading: DriveReading | undefined;
  /** The speed a speedometer shows, in metres a second, below none astern. */
  readonly roadSpeed: number;
  readonly clutchEngagement: number;
}

/** The body's speed along its nose, which is `+z` in its own frame. */
const alongNose = ({ x, y, z, w }: BodyPose['rotation'], velocity: Velocity): number =>
  velocity.x * 2 * (x * z + w * y) + velocity.y * 2 * (y * z - w * x) + velocity.z * (1 - 2 * (x * x + y * y));

/** The build a step drove, and what its engine did on it. */
interface Drove {
  readonly vehicleId: number;
  readonly work: EngineWork | undefined;
  /** Whether its engine caught on this step. */
  readonly caught: boolean;
}

/** A powertrain cut out with its starter still to be let go, as `Powertrain.cutOut` leaves a moving one. */
const stoppedUnderKey = ({ starterHeld: _, ...state }: PowertrainState): PowertrainState => ({
  ...state,
  running: false,
  engagement: 0,
  pullingAway: false,
});

/** Whether the build's drive turns a wheel. */
const drives = ({ wheels }: CarModel): boolean => drivesAWheel(wheels.map(({ leg }) => leg));

/** `car` with what `fresh`, the same build read anew, says its parts can do; its weight stays the body's. */
const refitted = (car: CarModel, fresh: CarModel): CarModel => ({
  ...car,
  drive: fresh.drive,
  brakes: fresh.brakes,
  wheels: car.wheels.map((wheel, index) => {
    const { leg, steered, drag } = fresh.wheels[index]!;
    const { drag: _, ...rest } = wheel;
    return { ...rest, leg, steered, ...(drag !== undefined && { drag }) };
  }),
});

interface Moving extends MovingBuild {
  /** None where the engine turns no wheel, so the port's steps leave it to `freeStep`. */
  powertrain: Powertrain | undefined;
  car: CarModel;
  /** The build's `conditionRevision` `car` was read at. */
  wornAs: number;
  pose: BodyPose;
  velocity: Velocity;
  rest: RestState | undefined;
  lastHeldUp: BodyPose;
  deadSteps: number;
  /** What the last step was asked and gave, for `driveView`; nothing until a step has run. */
  stepped: { readonly from: BodyPose; readonly input: DriveInput; readonly step: MotionStep } | undefined;
}

export class VehicleMotion {
  private readonly options: VehicleMotionOptions;
  private readonly controls: DriveControls;
  private atWheel: number | undefined;
  private pending: DriveInput | undefined;
  private starterRefused = false;
  private moving: Moving | undefined;
  /** See `shapeOf`. */
  private readonly shapes = new WeakMap<VehicleInstance, { readonly car: CarModel; readonly wornAs: number }>();
  /** The `conditionRevision` each build was at when `checkSupply` last looked at it. */
  private readonly supplied = new WeakMap<VehicleInstance, number>();
  /** What the last step of an engine that turns no wheel read, for `driveView`; a save drops it. */
  private free: { readonly vehicleId: number; readonly reading: DriveReading } | undefined;

  constructor(
    options: VehicleMotionOptions,
    saved: { motion?: VehicleMotionState | undefined; driver?: DriverState | undefined } = {},
  ) {
    this.options = options;
    const { motion, driver } = saved;
    this.controls = new DriveControls(playerTuning(options.registry).driveSteering, driver?.controls);
    this.atWheel = driver?.atWheel;
    this.pending = driver?.pending && { ...driver.pending };
    this.starterRefused = driver?.starterRefused === true;
    if (motion) {
      this.resume(motion);
    }
  }

  /** The build the port is moving. */
  get movingId(): number | undefined {
    return this.moving?.vehicleId;
  }

  /** Takes the drive keys held on this player tick; the next physics step drives by them. */
  sample(keys: DriveKeys = NO_KEYS): void {
    if (this.sync() !== undefined) {
      this.pending = this.controls.step(keys);
    }
  }

  /** Takes a driving key's press; false unless an awake player is at a wheel and the action is a driving one. */
  press(action: string): boolean {
    const { dead, unconscious } = this.options;
    return !(dead() || unconscious()) && this.sync() !== undefined && this.controls.press(action);
  }

  release(action: string): boolean {
    return this.sync() !== undefined && this.controls.release(action);
  }

  /** One physics step: moves or starts a build by what was sampled, then keeps the body in its seat. */
  tick(): void {
    const at = this.sync();
    const { seat, body, dead, unconscious, compressed, vehicles } = this.options;
    const sampled = dead() || unconscious() || compressed() ? undefined : this.pending;
    this.free = undefined;
    let drove: Drove | undefined;
    if (this.moving) {
      this.takeWear(this.moving);
    }
    this.checkSupply();
    if (this.moving) {
      const { vehicleId } = this.moving;
      drove = this.advance(this.moving, at === vehicleId ? this.admitStarter(vehicleId, sampled) : undefined);
    } else if (at !== undefined && !vehicles.carried(at)?.moving) {
      // A build already counted as moving has no body here to drive.
      drove = this.stand(at, this.admitStarter(at, sampled));
    }
    // Before any early return: engines run on whether or not anyone sits in a car or a body is awake.
    this.burn(drove);
    const { occupied } = seat;
    if (!occupied) {
      return;
    }
    const inMotion = vehicles.carried(occupied.vehicleId)?.moving === true;
    // The player's own tick seats a living body; it stops at death, and a moving build must not leave the body behind.
    if (inMotion || dead()) {
      seat.follow(body());
    }
    if (dead() && !inMotion) {
      seat.end();
    }
  }

  /**
   * Opens or shuts a part whose swing has been judged. A car under way takes it only where its solver has room for the
   * shape, and one counted as moving that this owner does not move takes none.
   */
  swingOpening(
    vehicleId: number,
    change: { readonly fittingId: string; readonly open: boolean },
    atSimSeconds: number,
  ): 'inTheWay' | 'stillMoving' | undefined {
    const { registry, vehicles, port } = this.options;
    const moving = this.moving?.vehicleId === vehicleId;
    if (!moving && vehicles.carried(vehicleId)?.moving) {
      return 'stillMoving';
    }
    const takes = (next: VehicleInstance) => port!.reshape(vehicleId, next);
    return vehicles.swingOpen(registry, vehicleId, { ...change, ...(moving && { takes }) }, atSimSeconds);
  }

  driveView(vehicleId: number): DriveView | undefined {
    if (!this.options.vehicles.get(vehicleId)) {
      return undefined;
    }
    const car = this.shapeOf(vehicleId);
    const moving = this.moving?.vehicleId === vehicleId ? this.moving : undefined;
    const powertrain = moving?.powertrain ?? this.powertrainOf(vehicleId, car);
    const free = this.free?.vehicleId === vehicleId ? this.free.reading : undefined;
    const pose = moving?.pose ?? this.parkedPose(vehicleId);
    const velocity = moving?.velocity ?? AT_REST;
    const stepped = moving?.stepped;
    const asked = this.driverVehicle() === vehicleId ? this.pending : undefined;
    const clutchEngagement = powertrain?.selected.clutchEngagement ?? 1;
    const atIdle = powertrain &&
      car.drive && {
        ...powertrain.selected,
        revs: powertrain.stopped ? 0 : car.drive.engine.idleRevs,
        stopped: powertrain.stopped,
        torques: [],
      };
    return {
      from: stepped?.from ?? pose,
      pose,
      velocity,
      wheels: stepped?.step.wheels ?? [],
      input: stepped?.input ?? asked ?? this.idle(vehicleId),
      reading: free ?? stepped?.step.reading ?? atIdle,
      roadSpeed: stepped?.step.roadSpeed ?? alongNose(pose.rotation, velocity),
      clutchEngagement,
    };
  }

  /** The chunk columns the next step may read: none unless a build moves or a living driver is at a wheel. */
  groundNeeded(): readonly (readonly [number, number])[] {
    const { port, dead, vehicles } = this.options;
    if (!port) {
      return [];
    }
    if (this.moving) {
      return port.groundNeeded(this.moving.pose, this.moving.velocity);
    }
    const at = this.driverVehicle();
    if (at === undefined || dead() || vehicles.carried(at)?.moving) {
      return [];
    }
    return port.groundNeeded(this.parkedPose(at), AT_REST);
  }

  snapshotState(): { motion?: VehicleMotionState; driver?: DriverState } {
    const { moving, atWheel, pending } = this;
    const controls = this.controls.state();
    const untouched =
      atWheel === undefined &&
      !pending &&
      !this.starterRefused &&
      JSON.stringify(controls) ===
        JSON.stringify(new DriveControls(playerTuning(this.options.registry).driveSteering).state());
    return {
      ...(moving && {
        motion: {
          vehicleId: moving.vehicleId,
          contactModel: this.options.port!.contactModel,
          port: this.options.port!.snapshot(),
          pose: moving.pose,
          velocity: moving.velocity,
          ...(moving.rest && { rest: moving.rest }),
          lastHeldUp: moving.lastHeldUp,
          deadSteps: moving.deadSteps,
        },
      }),
      ...(!untouched && {
        driver: {
          controls,
          ...(atWheel === undefined ? {} : { atWheel }),
          ...(pending && { pending: { ...pending } }),
          ...(this.starterRefused && { starterRefused: true as const }),
        },
      }),
    };
  }

  private driverVehicle(): number | undefined {
    const { occupied } = this.options.seat;
    return occupied && this.options.seat.driverSeat(occupied.vehicleId)?.fittingId === occupied.fittingId
      ? occupied.vehicleId
      : undefined;
  }

  /** Notices a driver taking or leaving a wheel: the controls start afresh, holding that build's lever. */
  private sync(): number | undefined {
    const at = this.driverVehicle();
    if (at !== this.atWheel) {
      if (this.atWheel !== undefined) {
        this.letGoOfKey(this.atWheel);
      }
      this.controls.reset();
      this.pending = undefined;
      this.starterRefused = false;
      if (at !== undefined) {
        this.controls.setHandbrake(this.lever(at));
        this.sayLocksLeftIn(at);
      }
      this.atWheel = at;
    }
    return at;
  }

  /** Someone taking a wheel is told once of the locks left in, which they may not have set. */
  private sayLocksLeftIn(vehicleId: number): void {
    const car = this.shapeOf(vehicleId);
    if (!car.drive?.locks) {
      return;
    }
    const moving = this.moving?.vehicleId === vehicleId ? this.moving.powertrain : undefined;
    const stage = (moving ?? this.powertrainOf(vehicleId, car))?.selected.locks ?? 'open';
    const roles = lockedRoles(car, stage);
    if (roles.length > 0) {
      const { registry, notice } = this.options;
      notice(coreMessage(registry, LOCKED_WORDS[roles.join(' ')]!));
    }
  }

  /** Says and sounds what a step or release of the locks did, on the one step that asked; one that changed nothing is silent. */
  private answerLocks(car: CarModel, change: LockChange | undefined): void {
    if (!change || (change.ok && change.unchanged)) {
      return;
    }
    const { registry, notice, refuse, play } = this.options;
    if (!change.ok) {
      refuse(coreMessage(registry, LOCK_REFUSALS[change.refusal]));
      return;
    }
    const roles = lockedRoles(car, change.stage);
    notice(coreMessage(registry, LOCKED_WORDS[roles.join(' ')]!));
    const { release, engage } = claimed(registry.ui, 'interface')!.diffLockSounds;
    play(engage[roles.length - 1] ?? release);
  }

  /** A driver who leaves a wheel lets go of its key, so a half-cranked start is dropped. */
  private letGoOfKey(vehicleId: number): void {
    const { vehicles } = this.options;
    const driven = vehicles.driven(vehicleId);
    if (driven?.powertrain) {
      vehicles.keepDriven(vehicleId, { ...driven, powertrain: { ...driven.powertrain, starterHeld: 0 } });
    }
  }

  private lever(vehicleId: number): boolean {
    return this.options.vehicles.driven(vehicleId)?.handbrake ?? false;
  }

  /** What is in force on a step nobody drives: the lever alone, where it was left. */
  private idle(vehicleId: number): DriveInput {
    return { ...IDLE_INPUT, handbrake: this.lever(vehicleId) };
  }

  private parkedPose(vehicleId: number): BodyPose {
    const { vehicles, blockSize } = this.options;
    const kept = vehicles.carried(vehicleId)?.pose ?? IDENTITY_POSE;
    return bodyPoseOf(parkedPlacementOf(vehicles.get(vehicleId)!, blockSize), kept);
  }

  /**
   * The build's drive and wheels, which only another instance or its parts' wear changes, so each is read once. The mass
   * in it goes stale as kit is stowed: `start` reads the body it wakes afresh. A car under way keeps the one that drives
   * it, though a door worked on the move makes the build anew.
   */
  private shapeOf(vehicleId: number): CarModel {
    if (this.moving?.vehicleId === vehicleId) {
      return this.moving.car;
    }
    const { registry, vehicles } = this.options;
    const vehicle = vehicles.get(vehicleId)!;
    const wornAs = vehicles.conditionRevision(vehicleId);
    let shape = this.shapes.get(vehicle);
    if (shape?.wornAs !== wornAs) {
      shape = { car: carModelOf(registry, vehicle), wornAs };
      this.shapes.set(vehicle, shape);
    }
    return shape.car;
  }

  /** Gives a car under way what its parts can do, where their wear has changed since the last step. */
  private takeWear(moving: Moving): void {
    const { registry, vehicles } = this.options;
    const wornAs = vehicles.conditionRevision(moving.vehicleId);
    if (wornAs === moving.wornAs) {
      return;
    }
    moving.wornAs = wornAs;
    moving.car = refitted(moving.car, carModelOf(registry, vehicles.get(moving.vehicleId)!));
    this.options.port!.refit(moving.car);
    const state = moving.powertrain?.state() ?? vehicles.driven(moving.vehicleId)?.powertrain;
    moving.powertrain = drives(moving.car) ? this.powertrainOf(moving.vehicleId, moving.car, state) : undefined;
  }

  private powertrainOf(
    vehicleId: number,
    car: CarModel,
    saved: PowertrainState | undefined = this.options.vehicles.driven(vehicleId)?.powertrain,
  ): Powertrain | undefined {
    const { stepSimSeconds } = this.options;
    const { drive, wheels } = car;
    if (!drive) {
      return undefined;
    }
    return new Powertrain(
      drive,
      wheels.map(({ leg }) => leg),
      stepSimSeconds,
      saved ?? { running: false },
    );
  }

  /** Says why a gear the box no longer takes stays out, once, on the step its key asks. */
  private refuseLostGear(powertrain: Powertrain | undefined, { shift }: DriveInput): void {
    const { registry, refuse } = this.options;
    if (shift !== undefined && powertrain?.refusesForWear(shift)) {
      refuse(coreMessage(registry, 'gearUnavailable'));
    }
  }

  private asks(vehicleId: number, car: CarModel, input: DriveInput | undefined): boolean {
    return (
      input !== undefined &&
      asksToStart(input, {
        handbrakeOn: this.lever(vehicleId),
        steersByTracks: input.steer !== 0 && steersByTracks(car),
        hasWheels: car.wheels.length > 0,
        drivesWheel: drives(car),
      })
    );
  }

  /**
   * What the driver's keys may ask of the car: a starter pressed on a stopped engine the car can't start is dropped,
   * with the reason said once, and stays dropped until the key comes up.
   */
  private admitStarter(vehicleId: number, sampled: DriveInput | undefined): DriveInput | undefined {
    if (!sampled?.starter) {
      // A step nobody sampled says nothing of the key.
      this.starterRefused &&= sampled === undefined;
      return sampled;
    }
    if (!this.starterRefused) {
      const { registry, vehicles, refuse } = this.options;
      // Every step of a driver at the wheel keeps it, whether or not the engine turns a wheel.
      const state = vehicles.driven(vehicleId)?.powertrain;
      // A running engine takes the key to stop, and a press that has already started or stopped it asks nothing.
      if (state && (state.running || state.starterHeld === undefined)) {
        return sampled;
      }
      const refusal = starterRefusal(registry, vehicles.get(vehicleId)!);
      if (!refusal) {
        return sampled;
      }
      this.starterRefused = true;
      refuse(starterRefusalMessage(registry, vehicles.get(vehicleId)!, refusal));
    }
    return { ...sampled, starter: false };
  }

  /** A step of a driver at the wheel of a build at rest, which starts it if they ask anything of it. */
  private stand(vehicleId: number, sampled: DriveInput | undefined): Drove | undefined {
    const { registry, vehicles, port } = this.options;
    const car = this.shapeOf(vehicleId);
    if (port && this.asks(vehicleId, car, sampled)) {
      return this.advance(this.start(vehicleId, carModelOf(registry, vehicles.get(vehicleId)!)), sampled);
    }
    const input = sampled ?? this.idle(vehicleId);
    if (!drives(car)) {
      return this.freeStep(vehicleId, car, input);
    }
    // Commands reach the powertrain whether or not there is a body for it to move. A car nobody has asked anything of
    // gets no engine state, and a change of locks is kept in that state.
    const saved = vehicles.driven(vehicleId)?.powertrain;
    const powertrain = (saved || input.changeLocks || input.releaseLocks) && this.powertrainOf(vehicleId, car);
    this.refuseLostGear(powertrain || undefined, input);
    this.answerLocks(
      car,
      passCommands(powertrain, input, () => car.wheels.map(() => 0)),
    );
    this.keep(vehicleId, { handbrake: input.handbrake, powertrain: powertrain?.state() });
    return undefined;
  }

  /**
   * The one step of an engine that turns no wheel, taken whether its car stands or moves: the port gets no powertrain
   * for it, as the port skips its step over ground just built. It gives what a drive step gives.
   */
  private freeStep(vehicleId: number, car: CarModel, input: DriveInput): Drove | undefined {
    const { registry, vehicles } = this.options;
    const powertrain = this.powertrainOf(vehicleId, car);
    if (!powertrain) {
      // A build with no drive has nothing for a lock to join.
      if (input.changeLocks || input.releaseLocks) {
        this.answerLocks(car, { ok: false, refusal: 'incomplete' });
      }
      this.keep(vehicleId, { handbrake: input.handbrake, powertrain: vehicles.driven(vehicleId)?.powertrain });
      return undefined;
    }
    const still = car.wheels.map(() => 0);
    this.refuseLostGear(powertrain, input);
    this.answerLocks(
      car,
      passCommands(powertrain, input, () => still),
    );
    const { stopped } = powertrain;
    const reading = powertrain.step(
      { throttle: input.throttle, starter: input.starter },
      { speeds: still, weights: still, answer: () => still },
    );
    const caught = stopped && !powertrain.stopped;
    if (caught) {
      payStart(registry, vehicles.get(vehicleId)!, car.drive!.engine);
    }
    this.free = { vehicleId, reading };
    this.keep(vehicleId, { handbrake: input.handbrake, powertrain: powertrain.state() });
    return { vehicleId, work: powertrain.takeWork(), caught };
  }

  /**
   * Pays each running engine's fuel for the step just taken: the work it gave on a drive step, and its idle rate where
   * it took none. An engine whose tanks run out, or that lacks a part it runs on, stops here, so the next step drives
   * without it.
   */
  private burn(drove: Drove | undefined): void {
    for (const [vehicleId, driven] of this.options.vehicles.drivenRecords) {
      if (driven.powertrain?.running) {
        this.runEngine(vehicleId, driven, drove?.vehicleId === vehicleId ? drove : undefined);
      }
    }
  }

  /** One running engine's step, `drove` being what its drive step gave, if it took one. */
  private runEngine(vehicleId: number, driven: DrivenState, drove: Drove | undefined): void {
    const { registry, vehicles, stepSimSeconds } = this.options;
    const vehicle = vehicles.get(vehicleId)!;
    const engine = engineOf(registry, vehicle);
    const { handbrake, powertrain, fuelRemainder = 0, chargeRemainder = 0 } = driven;
    if (!(powertrain && engine)) {
      return;
    }
    const { why, ...owed } = engineStep(registry, vehicle, {
      engine,
      stepSimSeconds,
      fuelRemainder,
      chargeRemainder,
      work: drove?.work,
      caught: drove?.caught === true,
      conditionRevision: vehicles.conditionRevision(vehicleId),
    });
    if (why === undefined) {
      this.keep(vehicleId, { handbrake, powertrain, ...owed });
    } else {
      this.stopEngine(vehicleId, { handbrake, powertrain, ...owed }, why);
    }
  }

  private stopEngine(
    vehicleId: number,
    { powertrain, ...driven }: DrivenState & { powertrain: PowertrainState },
    why: string,
  ): void {
    const { seat, notice } = this.options;
    const moving = this.moving?.vehicleId === vehicleId ? this.moving.powertrain : undefined;
    moving?.cutOut();
    // Its last reading has it running still.
    if (this.free?.vehicleId === vehicleId) {
      this.free = undefined;
    }
    this.keep(vehicleId, { ...driven, powertrain: moving?.state() ?? stoppedUnderKey(powertrain) });
    if (seat.occupied?.vehicleId === vehicleId) {
      notice(why);
    }
  }

  /**
   * Stops, before a step drives by it, a running engine that its build or a part's condition has since left short of
   * what it runs on. Running dry is left to the step that drank the last of it.
   */
  private checkSupply(): void {
    const { registry, vehicles } = this.options;
    for (const [vehicleId, driven] of vehicles.drivenRecords) {
      const { powertrain } = driven;
      if (!powertrain?.running) {
        continue;
      }
      const vehicle = vehicles.get(vehicleId)!;
      const at = vehicles.conditionRevision(vehicleId);
      if (this.supplied.get(vehicle) === at) {
        continue;
      }
      this.supplied.set(vehicle, at);
      const engine = engineOf(registry, vehicle);
      const why = engine && supplyLost(registry, vehicle, engine);
      if (why !== undefined) {
        this.stopEngine(vehicleId, { ...driven, powertrain }, why);
      }
    }
  }

  private keep(
    vehicleId: number,
    {
      handbrake,
      powertrain,
      fuelRemainder = this.options.vehicles.driven(vehicleId)?.fuelRemainder,
      chargeRemainder = this.options.vehicles.driven(vehicleId)?.chargeRemainder,
    }: {
      handbrake: boolean;
      powertrain: PowertrainState | undefined;
      fuelRemainder?: DrivenState['fuelRemainder'];
      chargeRemainder?: DrivenState['chargeRemainder'];
    },
  ): void {
    const { vehicles } = this.options;
    if (handbrake || powertrain || vehicles.driven(vehicleId)) {
      vehicles.keepDriven(vehicleId, {
        handbrake,
        ...(powertrain && { powertrain }),
        ...(fuelRemainder && { fuelRemainder }),
        ...(chargeRemainder && { chargeRemainder }),
      });
    }
  }

  private build(vehicleId: number, car: CarModel): MovingBuild {
    const { vehicles, blockSize } = this.options;
    const vehicle = vehicles.get(vehicleId)!;
    return { vehicleId, vehicle, car, parked: parkedPlacementOf(vehicle, blockSize) };
  }

  private start(vehicleId: number, car: CarModel): Moving {
    const { vehicles, port, cellsOf, vacated } = this.options;
    const build = this.build(vehicleId, car);
    const kept = vehicles.carried(vehicleId)?.pose ?? IDENTITY_POSE;
    const pose = this.parkedPose(vehicleId);
    // Read while the build still stands: a moving one blocks no cells.
    const cells = [...cellsOf(vehicleId)];
    port!.activate(build, pose, this.options.obstacles);
    vehicles.carry(vehicleId, { pose: kept, moving: true });
    vacated(cells);
    this.moving = {
      ...build,
      wornAs: vehicles.conditionRevision(vehicleId),
      powertrain: drives(car) ? this.powertrainOf(vehicleId, car) : undefined,
      pose,
      velocity: AT_REST,
      rest: undefined,
      lastHeldUp: pose,
      deadSteps: 0,
      stepped: undefined,
    };
    return this.moving;
  }

  private advance(moving: Moving, sampled: DriveInput | undefined): Drove | undefined {
    const { vehicles, stepSimSeconds, dead } = this.options;
    const port = this.options.port!;
    const { vehicleId, powertrain, car, parked } = moving;
    const input = sampled ?? this.idle(vehicleId);
    const asked = this.asks(vehicleId, car, sampled);
    this.refuseLostGear(powertrain, input);
    this.answerLocks(
      car,
      passCommands(powertrain, input, () => port.wheelSpeeds()),
    );
    const {
      shift: _shift,
      changeRange: _changeRange,
      changeLocks: _changeLocks,
      releaseLocks: _releaseLocks,
      ...held
    } = input;
    const stopped = powertrain?.stopped === true;
    const step = port.step({ input: held, powertrain, stepSimSeconds });
    // The step that catches pays, here where every catch happens, so none goes unpaid.
    const caught = stopped && !powertrain.stopped;
    if (caught) {
      payStart(this.options.registry, vehicles.get(vehicleId)!, car.drive!.engine);
    }
    let drove: Drove | undefined;
    if (powertrain) {
      drove = { vehicleId, work: powertrain.takeWork(), caught };
      this.keep(vehicleId, { handbrake: input.handbrake, powertrain: powertrain.state() });
    } else {
      drove = this.freeStep(vehicleId, car, input);
    }
    const { pose, velocity, heldUp } = step;
    moving.stepped = { from: moving.pose, input, step };
    vehicles.carry(vehicleId, { pose: carriedPose(parked, pose), moving: true });
    moving.pose = pose;
    moving.velocity = velocity;
    if (heldUp) {
      moving.lastHeldUp = pose;
    }
    moving.rest = restStep(moving.rest, pose, asked);
    if (atRest(moving.rest, stepSimSeconds)) {
      this.park(moving, pose);
      return drove;
    }
    if (dead()) {
      moving.deadSteps += 1;
      if (moving.deadSteps >= Math.round(DEAD_DRIVER_SIM_SECONDS / stepSimSeconds)) {
        this.park(moving, heldUp ? pose : moving.lastHeldUp);
      }
    }
    return drove;
  }

  /** Leaves the build standing at `pose`, its speed dropped. */
  private park({ vehicleId, parked }: Moving, pose: BodyPose): void {
    this.options.vehicles.carry(vehicleId, { pose: carriedPose(parked, pose), moving: false });
    this.options.port!.release();
    this.moving = undefined;
  }

  private resume(motion: VehicleMotionState): void {
    const { registry, vehicles, port } = this.options;
    const { vehicleId } = motion;
    if (!port) {
      throw new Error('A save of a moving vehicle needs the physics that moves it');
    }
    if (motion.contactModel !== port.contactModel) {
      throw new Error(`A moving vehicle was saved under another contact model, ${motion.contactModel}`);
    }
    const car = carModelOf(registry, vehicles.get(vehicleId)!);
    const build = this.build(vehicleId, car);
    port.activate(build, motion.pose, this.options.obstacles);
    port.restore(motion.port);
    this.moving = {
      ...build,
      wornAs: vehicles.conditionRevision(vehicleId),
      powertrain: drives(car) ? this.powertrainOf(vehicleId, car) : undefined,
      pose: motion.pose,
      velocity: motion.velocity,
      rest: motion.rest,
      lastHeldUp: motion.lastHeldUp,
      deadSteps: motion.deadSteps,
      stepped: undefined,
    };
  }
}
