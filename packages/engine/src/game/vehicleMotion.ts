/**
 * The one owner of where a moving build is. A build at rest is a saved pose; a moving one is a body in the port's solver
 * that blocks no cells, and the owner carries the build by it each physics step.
 */

import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import type { Body } from '../core/physics.ts';
import { playerTuning } from '../core/playerTuning.ts';
import { type CarModel, carModelOf, parkedPlacementOf } from '../core/vehicleCarModel.ts';
import { type DriveInput, IDLE_INPUT, type WheelPose } from '../core/vehicleDriveInput.ts';
import { type DriveReading, Powertrain, type PowertrainState } from '../core/vehicleDriveline.ts';
import type { VehicleInstance, VehicleInstances } from '../core/vehicleInstances.ts';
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
  /** None for a build with no drive. */
  readonly reading: DriveReading | undefined;
  /** The speed a speedometer shows, in metres a second, below none astern. */
  readonly roadSpeed: number;
  readonly clutchEngagement: number;
}

/** The body's speed along its nose, which is `+z` in its own frame. */
const alongNose = ({ x, y, z, w }: BodyPose['rotation'], velocity: Velocity): number =>
  velocity.x * 2 * (x * z + w * y) + velocity.y * 2 * (y * z - w * x) + velocity.z * (1 - 2 * (x * x + y * y));

interface Moving extends MovingBuild {
  readonly powertrain: Powertrain | undefined;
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
  private moving: Moving | undefined;
  /** Each build's car model, read once for `driveView`; a changed build is another instance. */
  private readonly drawnModels = new WeakMap<VehicleInstance, CarModel>();

  constructor(
    options: VehicleMotionOptions,
    saved: { motion?: VehicleMotionState | undefined; driver?: DriverState | undefined } = {},
  ) {
    this.options = options;
    const { motion, driver } = saved;
    this.controls = new DriveControls(playerTuning(options.registry).driveSteering, driver?.controls);
    this.atWheel = driver?.atWheel;
    this.pending = driver?.pending && { ...driver.pending };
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
    if (this.moving) {
      this.advance(this.moving, at === this.moving.vehicleId ? sampled : undefined);
    } else if (at !== undefined && !vehicles.carried(at)?.moving) {
      // A build something else is moving, as the debug drive does, is left to it.
      this.stand(at, sampled);
    }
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

  driveView(vehicleId: number): DriveView | undefined {
    const { registry, vehicles } = this.options;
    const vehicle = vehicles.get(vehicleId);
    if (!vehicle) {
      return undefined;
    }
    let car = this.drawnModels.get(vehicle);
    if (!car) {
      car = carModelOf(registry, vehicle);
      this.drawnModels.set(vehicle, car);
    }
    const moving = this.moving?.vehicleId === vehicleId ? this.moving : undefined;
    const powertrain = moving ? moving.powertrain : this.powertrainOf(vehicleId, car);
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
      reading: stepped?.step.reading ?? atIdle,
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
      this.controls.reset();
      this.pending = undefined;
      if (at !== undefined) {
        this.controls.setHandbrake(this.lever(at));
      }
      this.atWheel = at;
    }
    return at;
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

  private powertrainOf(vehicleId: number, car: CarModel): Powertrain | undefined {
    const { vehicles, stepSimSeconds } = this.options;
    const { drive, wheels } = car;
    if (!drive) {
      return undefined;
    }
    const saved = vehicles.driven(vehicleId)?.powertrain;
    return new Powertrain(
      drive,
      wheels.map(({ leg }) => leg),
      stepSimSeconds,
      // A gearbox changed at rest may have fewer gears than the one left in.
      saved ? { ...saved, gear: Math.min(saved.gear, drive.gearbox.ratios.length) } : { running: false },
    );
  }

  private asks(vehicleId: number, car: () => CarModel, input: DriveInput | undefined): boolean {
    return (
      input !== undefined &&
      asksToStart(input, {
        handbrakeOn: this.lever(vehicleId),
        steersByTracks: input.steer !== 0 && steersByTracks(car()),
      })
    );
  }

  /** A step of a driver at the wheel of a build at rest, which starts it if they ask anything of it. */
  private stand(vehicleId: number, sampled: DriveInput | undefined): void {
    const { registry, vehicles, port } = this.options;
    const car = () => carModelOf(registry, vehicles.get(vehicleId)!);
    const asked = this.asks(vehicleId, car, sampled);
    if (asked && port) {
      this.advance(this.start(vehicleId, car()), sampled);
      return;
    }
    // Commands reach the powertrain whether or not there is a body for it to move.
    const input = sampled ?? this.idle(vehicleId);
    const powertrain = asked ? this.powertrainOf(vehicleId, car()) : undefined;
    passCommands(powertrain, input, () => car().wheels.map(() => 0));
    const saved = vehicles.driven(vehicleId)?.powertrain;
    this.keep(vehicleId, {
      handbrake: input.handbrake,
      powertrain: powertrain?.state() ?? (saved && !input.starter ? { ...saved, starterHeld: 0 } : saved),
    });
  }

  private keep(
    vehicleId: number,
    { handbrake, powertrain }: { handbrake: boolean; powertrain: PowertrainState | undefined },
  ): void {
    const { vehicles } = this.options;
    if (handbrake || powertrain || vehicles.driven(vehicleId)) {
      vehicles.keepDriven(vehicleId, { handbrake, ...(powertrain && { powertrain }) });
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
      powertrain: this.powertrainOf(vehicleId, car),
      pose,
      velocity: AT_REST,
      rest: undefined,
      lastHeldUp: pose,
      deadSteps: 0,
      stepped: undefined,
    };
    return this.moving;
  }

  private advance(moving: Moving, sampled: DriveInput | undefined): void {
    const { vehicles, stepSimSeconds, dead } = this.options;
    const port = this.options.port!;
    const { vehicleId, powertrain, car, parked } = moving;
    const input = sampled ?? this.idle(vehicleId);
    const asked = this.asks(vehicleId, () => car, sampled);
    passCommands(powertrain, input, () => port.wheelSpeeds());
    const { shift: _shift, changeRange: _changeRange, ...held } = input;
    const step = port.step({ input: held, powertrain, stepSimSeconds });
    const { pose, velocity, heldUp } = step;
    moving.stepped = { from: moving.pose, input, step };
    this.keep(vehicleId, { handbrake: input.handbrake, powertrain: powertrain?.state() });
    vehicles.carry(vehicleId, { pose: carriedPose(parked, pose), moving: true });
    moving.pose = pose;
    moving.velocity = velocity;
    if (heldUp) {
      moving.lastHeldUp = pose;
    }
    moving.rest = restStep(moving.rest, pose, asked);
    if (atRest(moving.rest, stepSimSeconds)) {
      this.park(moving, pose);
      return;
    }
    if (dead()) {
      moving.deadSteps += 1;
      if (moving.deadSteps >= Math.round(DEAD_DRIVER_SIM_SECONDS / stepSimSeconds)) {
        this.park(moving, heldUp ? pose : moving.lastHeldUp);
      }
    }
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
      powertrain: this.powertrainOf(vehicleId, car),
      pose: motion.pose,
      velocity: motion.velocity,
      rest: motion.rest,
      lastHeldUp: motion.lastHeldUp,
      deadSteps: motion.deadSteps,
      stepped: undefined,
    };
  }
}
