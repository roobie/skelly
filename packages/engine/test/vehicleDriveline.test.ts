import { describe, expect, it } from 'vitest';
import type { VehicleEngine, VehicleGearbox } from '../src/core/schema.ts';
import { simSeconds } from '../src/core/time.ts';
import {
  admitDrive,
  couplingsOf,
  type DriveIssue,
  type DrivePlan,
  type DriveSite,
  type DriveTopology,
  driveLocksOf,
  drivePlanOf,
  type LockStage,
  NEUTRAL_GEAR,
  Powertrain,
  peakRevsOf,
  REVERSE_GEAR,
  REVS_PER_RADIAN,
  type StepWheels,
  selectableCouplingsOf,
} from '../src/core/vehicleDriveline.ts';
import { fuelOwed } from '../src/core/vehicleFuel.ts';
import { passCommands } from '../src/core/vehicleWheelDrive.ts';

const ENGINE: VehicleEngine = {
  idleRevs: 800,
  redlineRevs: 6000,
  torqueCurve: [
    [800, 100],
    [3000, 160],
    [6000, 120],
  ],
  brakingNm: 40,
  startSimSeconds: simSeconds(0.5),
  fuel: 'gasoline',
  idleLitresPerSimHour: 1,
  litresPerKilowattHour: 0.3,
  startWattHours: 1,
  chargingWatts: 100,
};
const RATIOS = { ratios: [3.5, 2, 1.3, 0.9], reverseRatio: 3.2 };
const GEARBOX: VehicleGearbox = { shift: 'automatic', ...RATIOS, shiftMargin: 0.05 };
const MANUAL: VehicleGearbox = {
  shift: 'manual',
  ...RATIOS,
  shiftSimSeconds: simSeconds(0.25),
  slipSimSeconds: simSeconds(1.5),
};
const STEP = 1 / 60;
const TOP_GEAR = RATIOS.ratios.length;
const WHEEL_RADIUS = 0.3;
const FINAL_DRIVE = 4;
const THROTTLE = { throttle: 1, starter: false };
const LIFTED = { throttle: 0, starter: false };
const STARTER = { throttle: 0, starter: true };
/** Slow enough that the wheels turn the engine below idle. */
const CRAWL = 0.05;

type Fitting = Parameters<typeof admitDrive>[1][number];

/** What admission finds wrong with `fitted` at `sites`, which are its own unless some stand vacant. */
const issuesOf = (fitted: readonly Fitting[], sites: readonly DriveSite[] = fitted): readonly DriveIssue[] => {
  const admission = admitDrive(sites, fitted);
  return admission.ok ? [] : admission.issues;
};

/** `fitted` at `sites` admitted, for a case that builds a sound drive. */
const admitted = (fitted: readonly Fitting[], sites: readonly DriveSite[] = fitted): DriveTopology => {
  const admission = admitDrive(sites, fitted);
  if (!admission.ok) {
    throw new Error(`Unsound fixture drive: ${JSON.stringify(admission.issues)}`);
  }
  return admission.topology;
};

/** A rear-drive car: engine, gearbox, prop shaft and an axle carrying two wheels. */
const rearDrive = (without: readonly string[] = [], gearbox: VehicleGearbox = GEARBOX) =>
  [
    { id: 'body', supportedBy: [] },
    { id: 'engine', supportedBy: ['body'], engine: ENGINE },
    { id: 'gearbox', supportedBy: ['engine'], gearbox, drive: { from: 'engine' } },
    { id: 'shaft', supportedBy: ['gearbox', 'axle'], drive: { from: 'gearbox' } },
    { id: 'axle', supportedBy: ['body'], finalDrive: FINAL_DRIVE, drive: { from: 'shaft' } },
    { id: 'wheel_near', supportedBy: ['axle'] },
    { id: 'wheel_far', supportedBy: ['axle'] },
  ].filter(({ id }) => !without.includes(id));

/** A powertrain on a plan with `wheels` wheels on one leg, so its first wheel is wheel 0. */
const powertrainOf = (wheels: number, gearbox: VehicleGearbox = GEARBOX) => {
  const plan = drivePlanOf(admitted(rearDrive([], gearbox)))!;
  return new Powertrain(
    plan,
    Array.from({ length: wheels }, () => 0),
    STEP,
  );
};

/** What each wheel turns at, in radians a second, for a car moving at `metresPerSecond`. */
const rolling = (metresPerSecond: number, wheels = 2) =>
  Array.from({ length: wheels }, () => metresPerSecond / WHEEL_RADIUS);

const ahead = (wheels = 2) => Array.from({ length: wheels }, () => 1);

/** The wheels at `speeds` as a step finds them, answering to no drive: they end the step as they start it. */
const unmoved = (
  speeds: readonly number[],
  weights: readonly number[],
  grounded?: (wheel: number) => boolean,
): StepWheels => ({ speeds, weights, answer: () => speeds, ...(grounded ? { grounded } : {}) });

describe('the drive links', () => {
  it('reach the wheels from the engine through the gearbox, shaft and axle', () => {
    const plan = drivePlanOf(admitted(rearDrive()));
    expect(plan?.legs).toHaveLength(1);
    expect(plan?.legs[0]?.carries.has('wheel_near')).toBe(true);
    expect(plan?.legs[0]?.carries.has('wheel_far')).toBe(true);
  });

  it('leave no legs once a part on the way is stripped, its site left vacant, and no plan only without the engine', () => {
    for (const stripped of ['shaft', 'gearbox', 'axle']) {
      expect(drivePlanOf(admitted(rearDrive([stripped]), rearDrive()))?.legs).toEqual([]);
    }
    expect(drivePlanOf(admitted(rearDrive(['engine']), rearDrive()))).toBeUndefined();
  });

  it('give every axle a share of the drive that together makes the whole, however the drive is divided', () => {
    const placed = [
      { id: 'body', supportedBy: [] },
      { id: 'engine', supportedBy: ['body'], engine: ENGINE },
      { id: 'gearbox', supportedBy: ['engine'], gearbox: GEARBOX, drive: { from: 'engine' } },
      { id: 'case', supportedBy: ['body'], drive: { from: 'gearbox' }, split: { front: 0.4, rear: 0.6 } },
      { id: 'front_axle', supportedBy: ['body'], finalDrive: 5, drive: { from: 'case', output: 'front' } },
      { id: 'rear_axle', supportedBy: ['body'], finalDrive: 5, drive: { from: 'case', output: 'rear' } },
    ];
    const shares = drivePlanOf(admitted(placed))!.legs.map(({ share }) => share);
    expect(shares).toHaveLength(2);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 12);
    expect(Math.max(...shares)).toBeGreaterThan(Math.min(...shares));
  });

  it('give a through-drive axle its own wheels and pass the rest on', () => {
    const placed = [
      { id: 'engine', supportedBy: [], engine: ENGINE },
      { id: 'gearbox', supportedBy: ['engine'], gearbox: GEARBOX, drive: { from: 'engine' } },
      {
        id: 'first',
        supportedBy: [],
        finalDrive: 5,
        split: { wheels: 0.5, through: 0.5 },
        drive: { from: 'gearbox' },
      },
      { id: 'second', supportedBy: [], finalDrive: 5, drive: { from: 'first', output: 'through' } },
    ];
    const shares = drivePlanOf(admitted(placed))!.legs.map(({ share }) => share);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 12);
    expect(shares[0]).toBeCloseTo(shares[1]!, 12);
  });

  it('send what an output nobody takes would have had to the axles still linked', () => {
    const placed = [
      { id: 'engine', supportedBy: [], engine: ENGINE },
      { id: 'gearbox', supportedBy: ['engine'], gearbox: GEARBOX, drive: { from: 'engine' } },
      { id: 'case', supportedBy: [], drive: { from: 'gearbox' }, split: { front: 0.4, rear: 0.6 } },
      { id: 'rear_axle', supportedBy: [], finalDrive: 5, drive: { from: 'case', output: 'rear' } },
    ];
    expect(drivePlanOf(admitted(placed))!.legs.map(({ share }) => share)).toEqual([1]);
  });
});

/**
 * A four-wheel-drive build whose case divides the drive front and rear, each axle fed through a shaft of its own as a
 * build's are, and a tandem rear when `tandem` is set.
 */
const fourWheelDrive = ({
  coupled = false,
  tandem,
  gearbox = GEARBOX,
  lowRange,
}: {
  coupled?: boolean;
  tandem?: { coupled: boolean };
  gearbox?: VehicleGearbox;
  /** The ratio of the case's low range, on a build whose case has one. */
  lowRange?: number;
} = {}) => [
  { id: 'engine', supportedBy: [], engine: ENGINE },
  { id: 'gearbox', supportedBy: [], gearbox, drive: { from: 'engine' } },
  {
    id: 'case',
    supportedBy: [],
    drive: { from: 'gearbox' },
    split: { front: 0.4, rear: 0.6 },
    coupled,
    ...(lowRange === undefined ? {} : { lowRange }),
  },
  { id: 'front_shaft', supportedBy: [], drive: { from: 'case', output: 'front' } },
  { id: 'prop_shaft', supportedBy: [], drive: { from: 'case', output: 'rear' } },
  { id: 'front_axle', supportedBy: [], finalDrive: FINAL_DRIVE, drive: { from: 'front_shaft' } },
  {
    id: 'rear_axle',
    supportedBy: [],
    finalDrive: FINAL_DRIVE,
    drive: { from: 'prop_shaft' },
    ...(tandem ? { split: { wheels: 0.5, through: 0.5 }, coupled: tandem.coupled } : {}),
  },
  ...(tandem
    ? [
        { id: 'inter_axle_shaft', supportedBy: [], drive: { from: 'rear_axle', output: 'through' } },
        { id: 'last_axle', supportedBy: [], finalDrive: FINAL_DRIVE, drive: { from: 'inter_axle_shaft' } },
      ]
    : []),
];

/** Which of a fixture's differentials come locked. */
type Locks = Partial<Record<'centre' | 'rear' | 'front', boolean>>;

/**
 * A four-wheel drive with a differential the driver locks at the case and at each axle. `fixedCentre` makes the case
 * turn its outputs together instead, and `tandem` hangs a second rear axle behind the first, on a through drive the
 * two always turn together.
 */
const lockingDrive = ({
  locks = {},
  fixedCentre = false,
  tandem = false,
  gearbox = GEARBOX,
  lowRange,
  finalDrives = { front: FINAL_DRIVE, rear: FINAL_DRIVE },
}: {
  locks?: Locks;
  fixedCentre?: boolean;
  tandem?: boolean;
  gearbox?: VehicleGearbox;
  lowRange?: number;
  finalDrives?: { front: number; rear: number };
} = {}) => {
  const lockable = (role: keyof Locks) => ({ lockable: { role, initiallyLocked: locks[role] === true } });
  return [
    { id: 'engine', supportedBy: [], engine: ENGINE },
    { id: 'gearbox', supportedBy: [], gearbox, drive: { from: 'engine' } },
    {
      id: 'case',
      supportedBy: [],
      drive: { from: 'gearbox' },
      split: { front: 0.4, rear: 0.6 },
      ...(fixedCentre ? { coupled: true } : lockable('centre')),
      ...(lowRange === undefined ? {} : { lowRange }),
    },
    { id: 'front_shaft', supportedBy: [], drive: { from: 'case', output: 'front' } },
    { id: 'prop_shaft', supportedBy: [], drive: { from: 'case', output: 'rear' } },
    {
      id: 'front_axle',
      supportedBy: [],
      finalDrive: finalDrives.front,
      drive: { from: 'front_shaft' },
      ...lockable('front'),
    },
    {
      id: 'rear_axle',
      supportedBy: [],
      finalDrive: finalDrives.rear,
      drive: { from: 'prop_shaft' },
      ...lockable('rear'),
      ...(tandem ? { split: { wheels: 0.5, through: 0.5 }, coupled: true } : {}),
    },
    ...(tandem
      ? [
          {
            id: 'last_axle',
            supportedBy: [],
            finalDrive: finalDrives.rear,
            drive: { from: 'rear_axle', output: 'through' },
          },
        ]
      : []),
  ];
};

describe('the couplings', () => {
  const legsOf = (placed: readonly Fitting[], sites: readonly DriveSite[] = placed) => {
    const plan = drivePlanOf(admitted(placed, sites))!;
    return plan.couplings.map(({ outputs }) => outputs.map((legs) => legs.map((leg) => plan.legs[leg]!.fittingId)));
  };

  it('are none while every part that divides the drive lets its outputs turn apart', () => {
    expect(legsOf(fourWheelDrive())).toEqual([]);
    expect(legsOf(fourWheelDrive({ tandem: { coupled: false } }))).toEqual([]);
  });

  it('turn the axles a coupled case feeds together, an open tandem behind it as one output', () => {
    expect(legsOf(fourWheelDrive({ coupled: true }))).toEqual([[['front_axle'], ['rear_axle']]]);
    expect(legsOf(fourWheelDrive({ coupled: true, tandem: { coupled: false } }))).toEqual([
      [['front_axle'], ['rear_axle', 'last_axle']],
    ]);
  });

  it('make one coupling of a coupled case and the coupled axle its prop shaft feeds, since nothing between them can turn apart', () => {
    expect(legsOf(fourWheelDrive({ coupled: true, tandem: { coupled: true } }))).toEqual([
      [['front_axle'], ['rear_axle'], ['last_axle']],
    ]);
  });

  it('keep a coupled tandem behind an open case as a coupling of its own', () => {
    expect(legsOf(fourWheelDrive({ tandem: { coupled: true } }))).toEqual([[['rear_axle'], ['last_axle']]]);
  });

  it('leave a coupled case with one axle left nothing to couple', () => {
    const whole = fourWheelDrive({ coupled: true });
    expect(
      legsOf(
        whole.filter(({ id }) => id !== 'front_shaft'),
        whole,
      ),
    ).toEqual([]);
  });
});

/**
 * A locking drive's plan with a wheel at each end of each axle, or `perEnd` of them twinned there, front axle first:
 * none of the wheels `missing` lists by that order.
 */
const lockingPlan = (options: Parameters<typeof lockingDrive>[0] = {}, missing: readonly number[] = [], perEnd = 1) => {
  const topology = admitted(lockingDrive(options));
  const plan = drivePlanOf(topology)!;
  const wheels = ['front_axle', 'rear_axle', ...(options.tandem ? ['last_axle'] : [])]
    .flatMap((axle) => {
      const leg = plan.legs.findIndex(({ fittingId }) => fittingId === axle);
      return (['near', 'far'] as const).flatMap((end) =>
        Array.from({ length: perEnd }, () => ({ leg: leg < 0 ? undefined : leg, end })),
      );
    })
    .filter((_, wheel) => !missing.includes(wheel));
  const locks = driveLocksOf(topology, wheels);
  return { plan: locks ? { ...plan, locks } : plan, legOf: wheels.map(({ leg }) => leg) };
};

describe('a driver’s choice of locks', () => {
  /** How fast a wheel turns when the shaft ahead of its axle is just at the speed no lock engages at. */
  const limit = (lowRange = 1) => ENGINE.idleRevs / (RATIOS.ratios[0]! * lowRange * REVS_PER_RADIAN * FINAL_DRIVE);
  const still = [0, 0, 0, 0];
  const fast = [200, 200, 200, 200];

  const car = (options: Parameters<typeof lockingDrive>[0] = {}, missing: readonly number[] = []) => {
    const { plan, legOf } = lockingPlan(options, missing);
    const powertrain = new Powertrain(plan, legOf, STEP, { running: false });
    /** Presses with the wheels standing, and returns what is in after it. */
    const press = () => {
      powertrain.changeLocks(still);
      return powertrain.selected.locks;
    };
    return { plan, legOf, powertrain, press };
  };

  it('adds each role the build can lock in turn, then releases them all', () => {
    const presses = (built: ReturnType<typeof car>, times: number) => Array.from({ length: times }, built.press);
    expect(presses(car(), 4)).toEqual(['centre', 'rear', 'front', 'open']);
    expect(presses(car({ fixedCentre: true }), 3)).toEqual(['rear', 'front', 'open']);
    // Without a rear wheel there is no rear stage, and the next press after the centre's is the front's.
    expect(presses(car({}, [3]), 3)).toEqual(['centre', 'front', 'open']);
  });

  it('says why a build has nothing to lock', () => {
    const none = new Powertrain(drivePlanOf(admitted(fourWheelDrive()))!, [0, 0, 1, 1], STEP);
    expect(none.changeLocks(still)).toEqual({ ok: false, refusal: 'unfitted' });
    expect(none.selected.locks).toBeUndefined();

    const boxless = admitted(
      lockingDrive().filter(({ id }) => id !== 'gearbox'),
      lockingDrive(),
    );
    const plan = { ...drivePlanOf(boxless)!, locks: driveLocksOf(boxless, [])! };
    expect(new Powertrain(plan, [], STEP).changeLocks(still)).toEqual({ ok: false, refusal: 'incomplete' });
  });

  it('engages only while every shaft it joins would turn the engine below idle in first of the lowest range', () => {
    const { plan, legOf } = lockingPlan({ lowRange: 2 });
    const speed = 5;
    // The engine idles at exactly what a shaft turns it at with every wheel at `speed`, multiplied in the lock's order.
    const idleRevs = speed * FINAL_DRIVE * 2 * RATIOS.ratios[0]! * REVS_PER_RADIAN;
    const at = (wheels: number) =>
      new Powertrain({ ...plan, engine: { ...ENGINE, idleRevs } }, legOf, STEP).changeLocks(still.map(() => wheels));
    for (const sign of [1, -1]) {
      expect(at(sign * speed * (1 - 1e-9))).toEqual({ ok: true, stage: 'centre' });
      expect(at(sign * speed)).toEqual({ ok: false, refusal: 'tooFast' });
    }
  });

  it('judges each end of an axle by itself, though two racing opposite ways average to a standstill', () => {
    const { powertrain, press } = car();
    press();
    const racing = 2 * limit();
    // The case's two shafts stand, so only the axle's own ends are fast.
    expect(powertrain.changeLocks([0, 0, racing, -racing])).toEqual({ ok: false, refusal: 'tooFast' });
    expect(powertrain.selected.locks).toBe('centre');
  });

  it('forgets a refused press, so nothing engages once the wheels slow', () => {
    const { powertrain } = car();
    expect(powertrain.changeLocks(fast)).toEqual({ ok: false, refusal: 'tooFast' });
    powertrain.step(LIFTED, unmoved(still, ahead(4)));
    expect(powertrain.selected.locks).toBe('open');
  });

  it('releases every lock at any speed from any stage, and answers the step that asked', () => {
    const { powertrain, press } = car();
    const ask = (command: { changeLocks?: true; releaseLocks?: true }) =>
      passCommands(
        powertrain,
        { throttle: 0, brake: 0, steer: 0, handbrake: false, starter: false, ...command },
        () => fast,
      );
    for (const presses of [1, 2, 3]) {
      Array.from({ length: presses }, press);
      expect(ask({ releaseLocks: true })).toEqual({ ok: true, stage: 'open' });
      expect(powertrain.selected.locks).toBe('open');
    }
    expect(ask({ changeLocks: true })).toEqual({ ok: false, refusal: 'tooFast' });
    expect(ask({})).toBeUndefined();
  });

  it('keeps the locks through a save, and a release of those the build came with', () => {
    const { plan, legOf, powertrain, press } = car({ locks: { centre: true } });
    expect(powertrain.selected.locks).toBe('centre');
    expect(powertrain.state().locks).toBeUndefined();
    press();
    press();
    press();
    const restored = new Powertrain(plan, legOf, STEP, powertrain.state());
    expect(restored.selected.locks).toBe('open');
  });
});

describe('what a driver’s locks couple', () => {
  /** Every wheel answers torque by an inertia of its own, so no two ends of anything answer alike. */
  const Inertias = [1, 2, 3, 5, 4, 2, 6, 1];
  const Torque = 20;

  /** A locking drive's wheels and their answers. */
  const lockedCar = (options: Parameters<typeof lockingDrive>[0] = {}, missing: readonly number[] = [], perEnd = 1) => {
    const { plan, legOf } = lockingPlan(options, missing, perEnd);
    const couplingWith = selectableCouplingsOf(plan, legOf);
    /** Each wheel's speed after a step from `speeds`, under an even drive with `selected` locked. */
    const speedsAfter = (selected: LockStage, speeds: readonly number[]) => {
      const driven = speeds.map(() => Torque);
      const turned = (wheel: number, torque: number) => speeds[wheel]! + (torque * STEP) / Inertias[wheel]!;
      return (couplingWith(selected)?.(driven, turned) ?? driven).map((torque, wheel) => turned(wheel, torque));
    };
    return { stages: plan.locks!.steps.map(({ role }) => role), speedsAfter };
  };

  const mean = (...of: readonly number[]) => of.reduce((sum, value) => sum + value, 0) / of.length;

  it('leaves a free wheel to run away from a resisting one until a lock brings them to one speed', () => {
    const { speedsAfter } = lockedCar();
    const speeds = [8, 0, 40, 0];
    const open = speedsAfter('open', speeds);
    expect(open[2]! - open[3]!).toBeGreaterThan(30);
    const [frontNear, frontFar, rearNear, rearFar] = speedsAfter('rear', speeds);
    expect(rearNear).toBeCloseTo(rearFar!, 6);
    expect(mean(frontNear!, frontFar!)).toBeCloseTo(rearNear!, 6);
    expect(Math.abs(frontNear! - frontFar!)).toBeGreaterThan(1);
    // Releasing answers as though nothing had ever been locked.
    expect(speedsAfter('open', speeds)).toEqual(open);
  });

  it('turns the shafts of a locked centre together and leaves each axle’s ends their own speeds', () => {
    const [frontNear, frontFar, rearNear, rearFar] = lockedCar().speedsAfter('centre', [40, 0, 10, 2]);
    expect(mean(frontNear!, frontFar!)).toBeCloseTo(mean(rearNear!, rearFar!), 6);
    expect(frontNear! - frontFar!).toBeGreaterThan(30);
    expect(Math.abs(rearNear! - rearFar!)).toBeGreaterThan(5);
  });

  it('holds twinned wheels’ ends of a locked axle at one speed between them, leaving each tyre its own', () => {
    const after = lockedCar({}, [], 2).speedsAfter('rear', [40, 30, 10, 2, 7, 1, 30, 3]);
    const [nearInner, nearOuter, farInner, farOuter] = after.slice(4);
    expect(mean(nearInner!, nearOuter!)).toBeCloseTo(mean(farInner!, farOuter!), 6);
    expect(Math.abs(nearInner! - nearOuter!)).toBeGreaterThan(1);
    expect(Math.abs(farInner! - farOuter!)).toBeGreaterThan(1);
  });

  it('turns shafts geared unlike at one speed, each axle’s wheels by its own final drive', () => {
    const [front, rear] = [3, 5];
    const car = lockedCar({ finalDrives: { front, rear } });
    const [frontNear, frontFar, rearNear, rearFar] = car.speedsAfter('front', [40, 30, 10, 2]);
    expect(frontNear).toBeCloseTo(frontFar!, 6);
    expect(rearNear).toBeCloseTo(rearFar!, 6);
    expect(front * frontNear!).toBeCloseTo(rear * rearNear!, 6);
  });

  it('keeps a through drive’s axles turning with the locked axle that carries it', () => {
    const car = lockedCar({ tandem: true });
    const [, , rearNear, rearFar, lastNear, lastFar] = car.speedsAfter('rear', [40, 30, 10, 2, 7, 1]);
    expect(rearNear).toBeCloseTo(rearFar!, 6);
    expect(mean(lastNear!, lastFar!)).toBeCloseTo(rearNear!, 6);
    expect(lastNear! - lastFar!).toBeGreaterThan(1);
  });

  it('offers no lock that lacks the wheels or the shaft to join', () => {
    expect(lockedCar().stages).toEqual(['centre', 'rear', 'front']);
    // Without a rear wheel there is nothing across the rear axle to lock, and the case still has two shafts.
    expect(lockedCar({}, [3]).stages).toEqual(['centre', 'front']);
    expect(lockedCar({}, [2, 3]).stages).toEqual(['front']);

    // With no rear wheel, the rear axle's share of the drive goes nowhere: each front wheel is passed what it always is.
    const torques = (missing: readonly number[]) => {
      const { plan, legOf } = lockingPlan({}, missing);
      const speeds = rolling(5, legOf.length);
      return new Powertrain(plan, legOf, STEP).step(THROTTLE, unmoved(speeds, ahead(legOf.length))).torques;
    };
    const whole = torques([]);
    expect(whole[0]).toBeGreaterThan(0);
    expect(torques([2, 3])).toEqual(whole.slice(0, 2));
  });
});

describe('the drive admission', () => {
  const dividedBy = (split?: Record<string, number>) => [
    { id: 'engine', supportedBy: [], engine: ENGINE },
    { id: 'gearbox', supportedBy: [], gearbox: GEARBOX, drive: { from: 'engine' }, ...(split ? { split } : {}) },
    { id: 'front', supportedBy: [], drive: { from: 'gearbox', ...(split ? { output: 'front' } : {}) } },
    { id: 'rear', supportedBy: [], drive: { from: 'gearbox', ...(split ? { output: 'rear' } : {}) } },
  ];
  const idsOf = (issues: readonly DriveIssue[]) => issues.map(([id]) => id);

  it('refuses a part that divides the drive between shafts without saying how', () => {
    expect(idsOf(issuesOf(dividedBy()))).toEqual(['gearbox']);
    expect(issuesOf(dividedBy({ front: 0.5, rear: 0.5 }))).toEqual([]);
  });

  it('leaves the two wheel ends of an axle to its open differential', () => {
    const ends = [
      { id: 'gearbox', supportedBy: [], gearbox: GEARBOX },
      { id: 'near', supportedBy: [], finalDrive: 4, drive: { from: 'gearbox' } },
      { id: 'far', supportedBy: [], finalDrive: 4, drive: { from: 'gearbox' } },
    ];
    expect(issuesOf(ends)).toEqual([]);
  });

  it('refuses a build that comes with a differential locked behind one of its roles that comes open', () => {
    const comes = (locks: Locks) => idsOf(issuesOf(lockingDrive({ locks })));
    expect(comes({ centre: true, rear: true })).toEqual([]);
    // A role the build has no part of is no open one.
    expect(comes({ rear: true })).toEqual(['rear_axle']);
    expect(idsOf(issuesOf(lockingDrive({ locks: { rear: true }, fixedCentre: true })))).toEqual([]);
    expect(comes({ centre: true, front: true })).toEqual(['front_axle']);
  });

  it('refuses a low range that the drive to an axle goes round, and takes one every axle is fed through', () => {
    expect(issuesOf(fourWheelDrive({ lowRange: 2 }))).toEqual([]);
    const reducedRear = [
      { id: 'engine', supportedBy: [], engine: ENGINE },
      { id: 'gearbox', supportedBy: [], gearbox: GEARBOX, drive: { from: 'engine' }, split: { front: 0.5, rear: 0.5 } },
      { id: 'reduction', supportedBy: [], lowRange: 2, drive: { from: 'gearbox', output: 'rear' } },
      { id: 'front_axle', supportedBy: [], finalDrive: FINAL_DRIVE, drive: { from: 'gearbox', output: 'front' } },
      { id: 'rear_axle', supportedBy: [], finalDrive: FINAL_DRIVE, drive: { from: 'reduction' } },
    ];
    expect(idsOf(issuesOf(reducedRear))).toEqual(['reduction']);
  });

  it('refuses a link from no other site and links round a loop, which the plan would walk without end', () => {
    const astray = rearDrive().map((fitting) =>
      fitting.id === 'axle' ? { ...fitting, drive: { from: 'nowhere' } } : fitting,
    );
    expect(idsOf(issuesOf(astray))).toEqual(['axle']);
    const looped = rearDrive().map((fitting) =>
      fitting.id === 'shaft' ? { ...fitting, drive: { from: 'axle' } } : fitting,
    );
    expect(idsOf(issuesOf(looped))).toEqual(['shaft', 'axle']);
  });

  it('refuses a part wired other than its site, or wired at no site', () => {
    const rewired = rearDrive().map((site) => (site.id === 'axle' ? { ...site, drive: { from: 'gearbox' } } : site));
    expect(idsOf(issuesOf(rearDrive(), rewired))).toEqual(['axle']);
    const unsited = rearDrive().filter(({ id }) => id !== 'axle');
    expect(idsOf(issuesOf(rearDrive(), unsited))).toEqual(['axle']);
  });

  it('refuses a part with a final drive that shares the drive without its wheels’ share, which would read as none', () => {
    const through = (split: Record<string, number>, feeds: boolean) => [
      { id: 'engine', supportedBy: [], engine: ENGINE },
      { id: 'gearbox', supportedBy: [], gearbox: GEARBOX, drive: { from: 'engine' } },
      { id: 'first', supportedBy: [], finalDrive: 5, split, drive: { from: 'gearbox' } },
      ...(feeds ? [{ id: 'second', supportedBy: [], finalDrive: 5, drive: { from: 'first', output: 'through' } }] : []),
    ];
    expect(idsOf(issuesOf(through({ through: 1 }, true)))).toEqual(['first']);
    expect(idsOf(issuesOf(through({ through: 1 }, false)))).toEqual(['first']);
    expect(issuesOf(through({ wheels: 0.5, through: 0.5 }, true))).toEqual([]);
  });

  it('refuses a link that names a part’s own wheels as an output', () => {
    const fitted = [
      { id: 'engine', supportedBy: [], engine: ENGINE },
      { id: 'gearbox', supportedBy: [], gearbox: GEARBOX, drive: { from: 'engine' } },
      { id: 'first', supportedBy: [], finalDrive: 5, split: { wheels: 0.5, through: 0.5 }, drive: { from: 'gearbox' } },
      { id: 'second', supportedBy: [], finalDrive: 5, drive: { from: 'first', output: 'wheels' } },
    ];
    expect(idsOf(issuesOf(fitted))).toEqual(['second']);
  });

  it('refuses an output name a split only inherits, as it declares no such output', () => {
    const inherited = dividedBy({ front: 0.5, rear: 0.5 }).map((fitting) =>
      fitting.id === 'front' ? { ...fitting, drive: { from: 'gearbox', output: 'constructor' } } : fitting,
    );
    expect(idsOf(issuesOf(inherited))).toEqual(['front']);
  });

  it('keeps an admitted drive as admitted when the fittings it was read from are rewired', () => {
    const fitted = rearDrive();
    const topology = admitted(fitted);
    Object.assign(fitted.find(({ id }) => id === 'engine')!, { drive: { from: 'axle' } });
    expect(drivePlanOf(topology)?.legs).toHaveLength(1);
    expect(() => Object.assign(topology[0]!, { drive: { from: 'axle' } })).toThrow();
  });

  it('holds a fitted part to the outputs its vacant dependants name, and takes a vacant source as drive cut', () => {
    const sites = dividedBy({ front: 0.5, rear: 0.5 });
    const unsplit = dividedBy().filter(({ id }) => id === 'engine' || id === 'gearbox');
    expect(idsOf(issuesOf(unsplit, sites))).toEqual(['front', 'rear']);
    const split = dividedBy({ front: 0.5, rear: 0.5 }).filter(({ id }) => id !== 'gearbox');
    expect(issuesOf(split, sites)).toEqual([]);
  });
});

describe('the powertrain', () => {
  it('keeps the engine between idle and its redline, at a standstill and far past the speed it can drive at', () => {
    const powertrain = powertrainOf(2);
    for (const metresPerSecond of [0, 0.5, 5, 20, 60, 400]) {
      const { revs } = powertrain.step(THROTTLE, unmoved(rolling(metresPerSecond), ahead()));
      expect(revs).toBeGreaterThanOrEqual(ENGINE.idleRevs);
      expect(revs).toBeLessThanOrEqual(ENGINE.redlineRevs);
    }
  });

  it('shifts up as the car speeds up and never drops a gear on the way', () => {
    const powertrain = powertrainOf(2);
    const gears: number[] = [];
    for (let metresPerSecond = 0; metresPerSecond <= 60; metresPerSecond += 0.5) {
      gears.push(powertrain.step(THROTTLE, unmoved(rolling(metresPerSecond), ahead())).gear);
    }
    expect(gears[0]).toBe(1);
    expect(gears.at(-1)).toBeGreaterThan(1);
    expect(gears.every((gear, index) => index === 0 || gear >= gears[index - 1]!)).toBe(true);
  });

  it('gives a wheel in the air the torque its differential gives the wheel on the ground', () => {
    const powertrain = powertrainOf(2);
    const grounded = 8 / WHEEL_RADIUS;
    const [onGround, inAir] = powertrain.step(THROTTLE, unmoved([grounded, 1.2 * grounded], ahead())).torques;
    expect(onGround).toBeGreaterThan(0);
    expect(inAir).toBe(onGround);
  });

  it('keeps its gear while a wheel in the air spins up and the ground speed stays low, though the revs race', () => {
    const [crawl, onNear] = [rolling(CRAWL, 1)[0]!, (wheel: number) => wheel === 0];
    const held = powertrainOf(2).step(THROTTLE, unmoved([crawl, crawl], ahead(), onNear));
    for (const metresPerSecond of [20, 40, 80]) {
      const spun = powertrainOf(2).step(THROTTLE, unmoved([crawl, rolling(metresPerSecond, 1)[0]!], ahead(), onNear));
      expect(spun.gear, `wheel in the air at ${metresPerSecond} m/s`).toBe(held.gear);
      expect(spun.revs).toBeGreaterThan(held.revs);
    }
  });

  it('holds a higher gear while no driven wheel is on the ground', () => {
    const powertrain = powertrainOf(2);
    let cruising = 0;
    for (let step = 0; step < 6; step++) {
      cruising = powertrain.step(THROTTLE, unmoved(rolling(15), ahead())).gear;
    }
    expect(cruising, 'a gear above the first').toBeGreaterThan(1);
    expect(
      powertrain.step(
        THROTTLE,
        unmoved([0, 0], ahead(), () => false),
      ).gear,
    ).toBe(cruising);
  });

  it('lets a wheel in the air take in no more energy than the engine makes, however long the other wheel holds still', () => {
    const [inertia, seconds, step] = [1, 10, 1 / 60];
    const powertrain = powertrainOf(2);
    const peakWatts = Math.max(...ENGINE.torqueCurve.map(([revs, torque]) => (torque * revs * 2 * Math.PI) / 60));
    let rate = 0;
    for (let tick = 0; tick < seconds / step; tick++) {
      const { torques } = powertrain.step(
        THROTTLE,
        unmoved([0, rate], ahead(), (wheel) => wheel === 0),
      );
      rate += (torques[1]! * step) / inertia;
    }
    expect((inertia * rate * rate) / 2).toBeLessThanOrEqual(peakWatts * seconds);
  });

  it('holds the car back off the throttle, as the engine drags against the wheels', () => {
    const powertrain = powertrainOf(2);
    for (const metresPerSecond of [10, 25]) {
      const forward = powertrain.step(LIFTED, unmoved(rolling(metresPerSecond), ahead()));
      expect(forward.torques.every((torque) => torque < 0)).toBe(true);
      expect(powertrain.shift(REVERSE_GEAR, rolling(-metresPerSecond))).toBe(true);
      const backward = powertrain.step(LIFTED, unmoved(rolling(-metresPerSecond), ahead()));
      expect(backward.torques.every((torque) => torque > 0)).toBe(true);
      expect(powertrain.shift(1, rolling(metresPerSecond))).toBe(true);
    }
  });

  it('fades its drag away as the car crawls, so it does not creep backwards and forwards', () => {
    const { torques } = powertrainOf(2).step(LIFTED, unmoved(rolling(CRAWL), ahead()));
    for (const torque of torques) {
      expect(torque).toBeCloseTo(0, 6);
    }
  });

  it('pulls the car on at a crawl under a light throttle, as a slipping clutch passes no engine braking', () => {
    const { torques } = powertrainOf(2).step({ throttle: 0.05, starter: false }, unmoved(rolling(CRAWL), ahead()));
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('drives astern in reverse gear, as the game asks it with a positive weight', () => {
    const powertrain = powertrainOf(2);
    powertrain.shift(REVERSE_GEAR, rolling(0));
    const { gear, torques } = powertrain.step(THROTTLE, unmoved(rolling(0), ahead()));
    expect(gear).toBe(REVERSE_GEAR);
    expect(powertrain.astern).toBe(true);
    expect(torques.every((torque) => torque < 0)).toBe(true);
  });

  it('drives the two sides of a build against each other when their shares run opposite ways', () => {
    const [left, right] = powertrainOf(2).step(THROTTLE, unmoved(rolling(0), [1, -1])).torques;
    expect(left).toBeGreaterThan(0);
    expect(right).toBe(-left!);
  });

  it('gives a wheel on no leg none of the drive', () => {
    const plan = drivePlanOf(admitted(rearDrive()))!;
    const { torques } = new Powertrain(plan, [0, undefined], STEP).step(THROTTLE, unmoved(rolling(5), ahead()));
    expect(torques[0]).toBeGreaterThan(0);
    expect(torques[1]).toBe(0);
  });

  it.each([
    { box: 'manual', gearbox: MANUAL },
    { box: 'automatic', gearbox: GEARBOX },
  ])('runs an engine that turns no wheel free to its redline, past the $box box’s slip time', ({ gearbox }) => {
    const plan = drivePlanOf(admitted(rearDrive([], gearbox)))!;
    const powertrain = new Powertrain(plan, [undefined, undefined], STEP);
    let reading = powertrain.step(THROTTLE, unmoved(rolling(0), [0, 0]));
    for (let step = 0; step * STEP < 2 * MANUAL.slipSimSeconds; step++) {
      reading = powertrain.step(THROTTLE, unmoved(rolling(0), [0, 0]));
    }
    expect(reading).toMatchObject({ stopped: false, revs: ENGINE.redlineRevs, gear: 1, torques: [0, 0] });
  });

  it('takes no gear without a gearbox, and holds a saved one, reverse too, in neutral', () => {
    const plan = drivePlanOf(admitted(rearDrive(['gearbox']), rearDrive()))!;
    const saved = new Powertrain(drivePlanOf(admitted(rearDrive()))!, [0, 0], STEP);
    expect(saved.shift(REVERSE_GEAR, rolling(0))).toBe(true);
    const powertrain = new Powertrain(plan, [undefined, undefined], STEP, saved.state());
    for (const gear of [1, REVERSE_GEAR, NEUTRAL_GEAR]) {
      expect(powertrain.shift(gear, rolling(0))).toBe(false);
    }
    expect(powertrain.changeRange(rolling(0))).toBe(false);
    expect(powertrain.selected).toMatchObject({ gear: NEUTRAL_GEAR, clutchEngagement: 1 });
  });

  // No work in play fits a gearbox, so the saved state is carried into the other plan by hand.
  it('saves an engine started without a gearbox with a clutch that a manual box then pulls away on', () => {
    const bare = drivePlanOf(admitted(rearDrive(['gearbox']), rearDrive()))!;
    const started = new Powertrain(bare, [undefined, undefined], STEP, { running: false });
    for (let step = 0; step * STEP < 2 * ENGINE.startSimSeconds; step++) {
      started.step(STARTER, unmoved(rolling(0), [0, 0]));
    }
    expect(started.stopped).toBe(false);

    const manual = drivePlanOf(admitted(rearDrive([], MANUAL)))!;
    const powertrain = new Powertrain(manual, [0, 0], STEP, started.state());
    expect(powertrain.shift(1, rolling(0))).toBe(true);
    let [metresPerSecond, stalled] = [0, false];
    for (let step = 0; step * STEP < 2 * MANUAL.slipSimSeconds; step++) {
      const reading = powertrain.step(THROTTLE, unmoved(rolling(metresPerSecond), ahead()));
      const force = reading.torques.reduce((sum, torque) => sum + torque / WHEEL_RADIUS, 0);
      metresPerSecond += (force / 1200) * STEP;
      stalled ||= reading.stopped;
    }
    expect(stalled).toBe(false);
    expect(metresPerSecond).toBeGreaterThan(0);
  });
});

describe('what a coupled case passes between its axles', () => {
  const [inertia, stepSeconds] = [1.5, STEP];
  /** Wheels 0 and 1 on the front axle, 2 and 3 on the rear. */
  const Legs = [0, 0, 1, 1];
  const plan = drivePlanOf(admitted(fourWheelDrive({ coupled: true })))!;
  const coupled = couplingsOf(plan, Legs)!;
  const drivenAt = (speeds: readonly number[]) =>
    new Powertrain(plan, Legs, STEP).step(THROTTLE, unmoved(speeds, ahead(4))).torques;
  /** Wheels in the air: each turns by its own inertia alone. */
  const inAir = (speeds: readonly number[]) => (wheel: number, torque: number) =>
    speeds[wheel]! + (torque * stepSeconds) / inertia;
  const axleSpeeds = (speeds: readonly number[]) => [(speeds[0]! + speeds[1]!) / 2, (speeds[2]! + speeds[3]!) / 2];
  const total = (torques: readonly number[]) => torques.reduce((sum, torque) => sum + torque, 0);

  it('is nothing on a build whose case is open, or once a coupled case has one axle left with wheels', () => {
    expect(couplingsOf(drivePlanOf(admitted(fourWheelDrive()))!, Legs)).toBeUndefined();
    expect(couplingsOf(plan, [0, 0, undefined, undefined])).toBeUndefined();
  });

  it('brings a front axle that races and a rear one that stands to one speed in a step, which the drive alone leaves apart', () => {
    const speeds = [40, 40, 0, 0];
    const [driven, turned] = [drivenAt(speeds), inAir(speeds)];
    const [front, rear] = axleSpeeds(coupled(driven, turned).map((torque, wheel) => turned(wheel, torque)));
    expect(front).toBeCloseTo(rear!, 6);
    const [openFront, openRear] = axleSpeeds(driven.map((torque, wheel) => turned(wheel, torque)));
    expect(openFront! - openRear!).toBeGreaterThan(30);
  });

  it('passes on only what one axle gives up, so the wheels together get the torque the engine sent', () => {
    const speeds = [40, 40, 0, 0];
    const driven = drivenAt(speeds);
    const passed = coupled(driven, inAir(speeds));
    expect(total(passed)).toBeCloseTo(total(driven), 6);
    expect(passed[2]).toBeGreaterThan(driven[2]!);
  });

  it('leaves the two wheels of one axle to its open differential: one may race while the other stands', () => {
    const speeds = [40, 0, 20, 20];
    const passed = coupled(drivenAt(speeds), inAir(speeds));
    expect(passed[0]).toBeCloseTo(passed[1]!, 9);
  });

  it('gives an axle the ground holds what an axle in the air cannot use, and so keeps the lifted wheels from racing', () => {
    // The rear wheels grip ground that stands, so they turn as if they had the car's mass to move.
    const onGround = (rates: readonly number[]) => (wheel: number, torque: number) =>
      rates[wheel]! + (torque * stepSeconds) / (wheel > 1 ? 400 * inertia : inertia);
    let front = [0, 0];
    for (let tick = 0; tick < 5 / stepSeconds; tick++) {
      // The ground takes the rear wheels' torque, so they stay with it: at rest.
      const turned = onGround([...front, 0, 0]);
      const driven = drivenAt([...front, 0, 0]);
      const passed = coupled(driven, turned);
      front = [turned(0, passed[0]!), turned(1, passed[1]!)];
      expect(passed[2]! + passed[3]!, 'the rear axle takes nearly all of the drive').toBeGreaterThan(
        0.9 * total(driven),
      );
    }
    expect(Math.abs(front[0]!)).toBeLessThan(rolling(0.5, 1)[0]!);
  });

  it('brings the other axle to the speed of one its brakes hold fast, which takes what the other gives up', () => {
    const speeds = [0, 0, 30, 30];
    const heldFront = (wheel: number, torque: number) => (wheel < 2 ? 0 : inAir(speeds)(wheel, torque));
    const driven = drivenAt(speeds);
    const passed = coupled(driven, heldFront);
    expect(heldFront(2, passed[2]!)).toBeCloseTo(0, 6);
    expect(total(passed)).toBeCloseTo(total(driven), 6);
  });
});

describe('the energy a coupling leaves in the wheels', () => {
  const [stepSeconds, racing, inertia] = [STEP, 40, 1.5];
  /**
   * A wheel that races in the air, or one at rest on ground that stands: its tyre holds it against a torque up to
   * `gripNewtonMetres`, giving by `slack` of a free wheel's turn, and lets go past it.
   */
  interface Wheel {
    readonly leg: number;
    readonly inertia: number;
    readonly gripNewtonMetres: number | undefined;
  }
  interface Case {
    readonly name: string;
    readonly plan: DrivePlan;
    readonly wheels: readonly Wheel[];
    readonly driven: readonly number[];
    readonly slack: number;
  }
  const turnedOf =
    ({ wheels, slack }: Case) =>
    (wheel: number, torque: number): number => {
      const { inertia: own, gripNewtonMetres } = wheels[wheel]!;
      const free = (newtonMetres: number) => (newtonMetres * stepSeconds) / own;
      if (gripNewtonMetres === undefined) {
        return racing + free(torque);
      }
      const held = Math.sign(torque) * Math.min(Math.abs(torque), gripNewtonMetres);
      return slack * free(held) + free(torque - held);
    };
  /** Held fast, as by a brake, or giving a little, as a tyre that moves the car's mass. */
  const slacks = [0, 1 / 400];

  /** Builds under the throttle with two equal wheels an axle, the first of `axles` on the ground. */
  const builds = [
    { name: 'a coupled case', placed: fourWheelDrive({ coupled: true }), axles: ['rear_axle', 'front_axle'] },
    {
      name: 'a coupled case and tandem',
      placed: fourWheelDrive({ coupled: true, tandem: { coupled: true } }),
      axles: ['rear_axle', 'front_axle', 'last_axle'],
    },
  ].flatMap(({ name, placed, axles }): Case[] => {
    const plan = drivePlanOf(admitted(placed))!;
    const legs = axles.flatMap((axle) => {
      const leg = plan.legs.findIndex(({ fittingId }) => fittingId === axle);
      return [leg, leg];
    });
    const speeds = legs.map((_, wheel) => (wheel < 2 ? 0 : racing));
    const driven = new Powertrain(plan, legs, STEP).step(THROTTLE, unmoved(speeds, ahead(legs.length))).torques;
    const holding = Math.max(...driven.map(Math.abs));
    // A tyre that holds whatever it is given, one that the coupling's torque breaks loose, and one already sliding.
    return [1000, 2, 0.5].flatMap((grip) =>
      slacks.map((slack) => ({
        name: `${name}, grip ${grip} of the drive, slack ${slack}`,
        plan,
        wheels: legs.map((leg, wheel) => ({
          leg,
          inertia,
          gripNewtonMetres: wheel < 2 ? grip * holding : undefined,
        })),
        driven,
        slack,
      })),
    );
  });

  /**
   * Three shafts of one wheel each with no drive on them: the first races in the air and the other two stand on the
   * ground, where one tyre lets go under little and the other holds a share of what the racing shaft gives up, but not
   * all of it. The shafts on the ground answer faster to torque than the racing one where `ratio` or `lightness` is
   * more than one.
   */
  const unequal = [
    { name: 'equal shafts', ratio: 1, lightness: 1 },
    { name: 'light wheels on the ground', ratio: 1, lightness: 15 },
    { name: 'a higher ratio on the ground', ratio: 4, lightness: 1 },
  ].flatMap(({ name, ratio, lightness }): Case[] => {
    const plan: DrivePlan = {
      engine: ENGINE,
      gearbox: GEARBOX,
      legs: [1, ratio, ratio].map((finalDrive, leg) => ({
        fittingId: `axle_${leg}`,
        share: 1 / 3,
        finalDrive,
        carries: new Set<string>(),
      })),
      couplings: [{ outputs: [[0], [1], [2]] }],
    };
    /** The torque that stops the racing wheel in one step. */
    const stopping = (racing * inertia) / stepSeconds;
    const grips = Array.from({ length: 24 }, (_, at) => (stopping * ratio * (at + 1)) / 12);
    return grips.flatMap((grip) =>
      slacks.map((slack) => ({
        name: `${name}, holding ${grip} N m, slack ${slack}`,
        plan,
        wheels: [
          { leg: 0, inertia, gripNewtonMetres: undefined },
          { leg: 1, inertia: inertia / lightness, gripNewtonMetres: grip },
          { leg: 2, inertia: inertia / lightness, gripNewtonMetres: stopping / 100 },
        ],
        driven: [0, 0, 0],
        slack,
      })),
    );
  });

  /** Each wheel's rate at the end of the step without the coupling and with it, and the torque the coupling added. */
  const stepped = (run: Case) => {
    const turned = turnedOf(run);
    const legs = run.wheels.map(({ leg }) => leg);
    const coupled = couplingsOf(run.plan, legs)!(run.driven, turned);
    return run.wheels.map((wheel, at) => ({
      wheel,
      open: turned(at, run.driven[at]!),
      coupled: turned(at, coupled[at]!),
      added: coupled[at]! - run.driven[at]!,
    }));
  };

  // The open drive's step already holds what the engine put in, so the coupling may only take energy out.
  it('is no more than the open drive leaves, though a tyre lets go under what the coupling gives it', () => {
    const energyOf = (rates: readonly { wheel: Wheel; rate: number }[]) =>
      rates.reduce((sum, { wheel, rate }) => sum + (wheel.inertia * rate * rate) / 2, 0);
    for (const run of [...builds, ...unequal]) {
      const wheels = stepped(run);
      expect(energyOf(wheels.map(({ wheel, coupled }) => ({ wheel, rate: coupled }))), run.name).toBeLessThanOrEqual(
        energyOf(wheels.map(({ wheel, open }) => ({ wheel, rate: open }))),
      );
    }
  });

  it('stays so because no shaft the coupling speeds up ends the step faster than one it slows', () => {
    for (const run of [...builds, ...unequal]) {
      const shafts = stepped(run).map(({ wheel, coupled, added }) => ({
        speed: run.plan.legs[wheel.leg]!.finalDrive * coupled,
        added,
      }));
      const sped = shafts.filter(({ added }) => added > 0).map(({ speed }) => speed);
      const slowed = shafts.filter(({ added }) => added < 0).map(({ speed }) => speed);
      expect(Math.max(...sped), run.name).toBeLessThanOrEqual(Math.min(...slowed));
    }
  });
});

const LOW_RANGE = 2.5;
/** Front wheels on the first leg and rear wheels on the second, as a case feeds them. */
const FOUR_WHEEL_LEGS = [0, 0, 1, 1];
/** Fast enough that first gear turns the engine above its idle in the high range, and below its redline in the low. */
const ROLLING = 3;

describe('a low range', () => {
  /** A four-wheel-drive build shifted by hand, whose case has a low range or, `plain`, has none. */
  const build = (range: { lowRange?: number }) =>
    new Powertrain(
      drivePlanOf(admitted(fourWheelDrive({ coupled: true, gearbox: MANUAL, ...range })))!,
      FOUR_WHEEL_LEGS,
      STEP,
    );
  const ranged = () => build({ lowRange: LOW_RANGE });
  const plain = () => build({});
  /** `powertrain` in its low range, with the open drive of the change behind it. */
  const inLow = (powertrain: Powertrain): Powertrain => {
    powertrain.changeRange(rolling(0, 4));
    for (let tick = 0; tick < (2 * MANUAL.shiftSimSeconds) / STEP; tick++) {
      powertrain.step(LIFTED, unmoved(rolling(0, 4), ahead(4)));
    }
    return powertrain;
  };

  it('reads the road speed its driven wheels turn the shaft at, a spinning or a locked wheel too, in either range', () => {
    const radii = Array.from({ length: 4 }, () => WHEEL_RADIUS);
    for (const powertrain of [ranged(), inLow(ranged())]) {
      expect(powertrain.roadSpeed(rolling(10, 4), radii), 'rolling').toBeCloseTo(10, 9);
      expect(powertrain.roadSpeed(rolling(-10, 4), radii), 'astern').toBeCloseTo(-10, 9);
      const [spinning, locked] = [
        [30, 10, 10, 10],
        [0, 10, 10, 10],
      ].map((speeds) =>
        powertrain.roadSpeed(
          rolling(1, 4).map((rate, wheel) => rate * speeds[wheel]!),
          radii,
        ),
      );
      expect(spinning, 'a wheel spinning').toBeGreaterThan(10);
      expect(locked, 'a wheel locked').toBeLessThan(10);
      const bigRears = [WHEEL_RADIUS, WHEEL_RADIUS, 1.5 * WHEEL_RADIUS, 1.5 * WHEEL_RADIUS];
      const rollingOnBigRears = bigRears.map((radius) => 10 / radius);
      expect(powertrain.roadSpeed(rollingOnBigRears, bigRears), 'larger rear wheels').toBeCloseTo(10, 9);
    }
  });

  it('gears the whole drive down: every wheel is driven harder by its ratio, and the engine turns faster by it', () => {
    const [high, low] = [ranged(), inLow(ranged())];
    const pulling = (powertrain: Powertrain) => powertrain.step(THROTTLE, unmoved(rolling(CRAWL, 4), ahead(4)));
    const [highPull, lowPull] = [pulling(high), pulling(low)];
    expect(highPull.torques.every((torque) => torque > 0)).toBe(true);
    lowPull.torques.forEach((torque, wheel) => {
      expect(torque / highPull.torques[wheel]!, `wheel ${wheel}`).toBeCloseTo(LOW_RANGE, 9);
    });
    const turning = (powertrain: Powertrain) => powertrain.step(LIFTED, unmoved(rolling(ROLLING, 4), ahead(4))).revs;
    expect(turning(low) / turning(high)).toBeCloseTo(LOW_RANGE, 9);
  });

  it('is refused at speed and taken near a standstill, either way', () => {
    const powertrain = ranged();
    expect(powertrain.changeRange(rolling(ROLLING, 4)), 'into low at speed').toBe(false);
    expect(powertrain.step(LIFTED, unmoved(rolling(ROLLING, 4), ahead(4))).range).toBe('high');
    expect(powertrain.changeRange(rolling(-ROLLING, 4)), 'into low rolling back').toBe(false);
    expect(powertrain.changeRange(rolling(0, 4)), 'into low at a standstill').toBe(true);
    expect(powertrain.step(LIFTED, unmoved(rolling(0, 4), ahead(4))).range).toBe('low');
    expect(powertrain.changeRange(rolling(ROLLING, 4)), 'out of low at speed').toBe(false);
    expect(powertrain.step(LIFTED, unmoved(rolling(ROLLING, 4), ahead(4))).range).toBe('low');
    expect(powertrain.changeRange(rolling(0, 4)), 'out of low at a standstill').toBe(true);
    expect(powertrain.step(LIFTED, unmoved(rolling(0, 4), ahead(4))).range).toBe('high');
  });

  it('leaves the drive of a box shifted by hand open while the range changes', () => {
    const powertrain = ranged();
    powertrain.changeRange(rolling(0, 4));
    expect(powertrain.step(THROTTLE, unmoved(rolling(0, 4), ahead(4))).torques).toEqual([0, 0, 0, 0]);
  });

  it('drives a build in its high range exactly as one whose case has none', () => {
    const [withLow, without] = [ranged(), plain()];
    for (const metresPerSecond of [0, CRAWL, ROLLING, 20]) {
      const [high, only] = [withLow, without].map((powertrain) =>
        powertrain.step(THROTTLE, unmoved(rolling(metresPerSecond, 4), ahead(4))),
      );
      expect(high!.torques).toEqual(only!.torques);
      expect(high!.revs).toBe(only!.revs);
    }
  });

  it('is not there to change to on a build with no part that offers one', () => {
    const powertrain = plain();
    expect(powertrain.changeRange(rolling(0, 4))).toBe(false);
    expect(powertrain.step(LIFTED, unmoved(rolling(0, 4), ahead(4))).range).toBeUndefined();
  });
});

describe('an automatic box as a selector', () => {
  it('gives no drive in neutral and takes any forward gear as drive', () => {
    const powertrain = powertrainOf(2);
    powertrain.shift(NEUTRAL_GEAR, rolling(0));
    expect(powertrain.step(THROTTLE, unmoved(rolling(0), ahead())).torques).toEqual([0, 0]);
    expect(powertrain.shift(TOP_GEAR, rolling(0))).toBe(true);
    const { gear, torques } = powertrain.step(THROTTLE, unmoved(rolling(0), ahead()));
    expect(gear).toBe(1);
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('refuses reverse while the car rolls forward, and drive while it rolls back', () => {
    const powertrain = powertrainOf(2);
    expect(powertrain.shift(REVERSE_GEAR, rolling(10))).toBe(false);
    expect(powertrain.astern).toBe(false);
    powertrain.shift(REVERSE_GEAR, rolling(0));
    expect(powertrain.shift(1, rolling(-10))).toBe(false);
    expect(powertrain.astern).toBe(true);
  });

  it('never stalls, however long it is held still under the throttle', () => {
    const powertrain = powertrainOf(2);
    let reading = powertrain.step(THROTTLE, unmoved(rolling(0), ahead()));
    for (let tick = 0; tick < 10 / STEP; tick++) {
      reading = powertrain.step(THROTTLE, unmoved(rolling(0), ahead()));
    }
    expect(reading.stopped).toBe(false);
    expect(reading.torques.every((torque) => torque > 0)).toBe(true);
  });
});

describe('the redline', () => {
  /** How fast the wheels turn the engine in first gear, in revolutions a minute. */
  const revsOf = (speeds: readonly number[]) =>
    (speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length) * RATIOS.ratios[0]! * FINAL_DRIVE * REVS_PER_RADIAN;
  /** Each wheel's speed for the wheels to turn the engine at `revs` in first gear. */
  const turningAt = (revs: number) =>
    rolling(0, 2).map(() => revs / (RATIOS.ratios[0]! * FINAL_DRIVE * REVS_PER_RADIAN));
  /** Wheels of `inertia` that the drive spins up, after their tyres have taken them to `from` of their speed. */
  const spunUp =
    (speeds: readonly number[], inertia: number, from = 1) =>
    (torques: readonly number[]) =>
      speeds.map((speed, wheel) => speed * from + (torques[wheel]! * STEP) / inertia);
  const LightWheel = 1;
  const closedIn = () => powertrainOf(2, MANUAL);

  it('passes the share of the drive that ends the step with the engine at its redline, where all of it would pass it', () => {
    const speeds = turningAt(ENGINE.redlineRevs * 0.95);
    const answer = spunUp(speeds, LightWheel);
    const whole = closedIn().step(THROTTLE, unmoved(speeds, ahead())).torques;
    expect(revsOf(answer(whole)), 'the whole drive would pass the redline').toBeGreaterThan(ENGINE.redlineRevs);
    const { torques, revs } = closedIn().step(THROTTLE, { speeds, weights: ahead(), answer });
    const ended = revsOf(answer(torques));
    expect(ended).toBeLessThanOrEqual(ENGINE.redlineRevs);
    expect(ENGINE.redlineRevs - ended, 'short of the redline').toBeLessThan(
      (revsOf(answer(whole)) - revsOf(speeds)) / 100,
    );
    expect(torques[0]).toBeLessThan(whole[0]!);
    expect(revs, 'the engine is on its limiter').toBe(ENGINE.redlineRevs);
  });

  it('drives wheels that start past the redline where their tyres would take them back below it', () => {
    const speeds = turningAt(ENGINE.redlineRevs * 1.1);
    const answer = spunUp(speeds, LightWheel, 1 / 2);
    const { torques } = closedIn().step(THROTTLE, { speeds, weights: ahead(), answer });
    expect(torques.every((torque) => torque > 0)).toBe(true);
    expect(revsOf(answer(torques))).toBeLessThanOrEqual(ENGINE.redlineRevs);
  });

  it('lets an automatic box shift up as its car speeds up, however hard its engine brakes and however far its throttle is open', () => {
    const massKg = 1200;
    /** Gripping wheels on a car of `massKg`: the drive's pull speeds the car, and the wheels roll with it. */
    const rollingWith = (from: readonly number[]) => (torques: readonly number[]) => {
      const pull = torques.reduce((sum, torque) => sum + torque / WHEEL_RADIUS, 0);
      return from.map((speed) => speed + (pull / massKg / WHEEL_RADIUS) * STEP);
    };
    const plan = drivePlanOf(admitted(rearDrive()))!;
    // The harder the engine brakes, the more of the drive the limiter passes to outweigh that braking, though a gear it
    // holds at the redline still pulls no more than holds the wheels there. A part-open throttle brakes with the rest of
    // the pedal, more in a gear that turns the engine faster, so the car can settle short of the redline in first.
    const [, redlineTorque] = ENGINE.torqueCurve.at(-1)!;
    const cases = [
      { brakingNm: ENGINE.brakingNm, throttle: 1 },
      { brakingNm: 10 * redlineTorque, throttle: 1 },
      { brakingNm: ENGINE.brakingNm, throttle: 0.3 },
    ];
    for (const { brakingNm, throttle } of cases) {
      const powertrain = new Powertrain({ ...plan, engine: { ...plan.engine, brakingNm } }, [0, 0], STEP);
      let speeds = rolling(0);
      let gear = 1;
      for (let tick = 0; tick < 30 / STEP && gear === 1; tick++) {
        const demand = { ...THROTTLE, throttle };
        const reading = powertrain.step(demand, { speeds, weights: ahead(), answer: rollingWith(speeds) });
        speeds = [...rollingWith(speeds)(reading.torques)];
        ({ gear } = reading);
      }
      expect(gear, `braking ${brakingNm} Nm, throttle ${throttle}`).toBe(2);
    }
  });

  it('holds an automatic box at the redline in a gear where the gear above cannot hold the wheels, not hunting', () => {
    const powertrain = powertrainOf(2);
    const launching = powertrain.step(THROTTLE, unmoved(rolling(0), ahead())).torques[0]!;
    const peak = Math.max(...ENGINE.torqueCurve.map(([, torque]) => torque));
    const firstAtRedline = (launching * ENGINE.torqueCurve.at(-1)![1]) / peak;
    const secondAtLaunch = (launching * RATIOS.ratios[1]!) / RATIOS.ratios[0]!;
    // The wheels are held back, by a grade or by tyres that spin, with less torque than first gear puts on them even at
    // the redline, and more than second puts on them at its strongest.
    const held = (firstAtRedline + secondAtLaunch) / 2;
    const gripping = (from: readonly number[]) => (torques: readonly number[]) =>
      from.map((speed, wheel) => Math.max(0, speed + ((torques[wheel]! - held) * STEP) / LightWheel));
    let speeds = rolling(0);
    const gears = new Set<number>();
    for (let tick = 0; tick < 4 / STEP; tick++) {
      const reading = powertrain.step(THROTTLE, { speeds, weights: ahead(), answer: gripping(speeds) });
      speeds = [...gripping(speeds)(reading.torques)];
      if (tick >= 2 / STEP) {
        gears.add(reading.gear);
      }
    }
    expect(revsOf(speeds), 'the tyres spin at the redline').toBeCloseTo(ENGINE.redlineRevs, -2);
    expect([...gears]).toEqual([1]);
  });

  it('drags with the closed engine wheels that would end past the redline without drive', () => {
    const speeds = turningAt(ENGINE.redlineRevs * 1.1);
    const { torques, revs } = closedIn().step(THROTTLE, {
      speeds,
      weights: ahead(),
      answer: spunUp(speeds, LightWheel),
    });
    for (const torque of torques) {
      expect(torque).toBeLessThan(0);
    }
    expect(revs).toBe(ENGINE.redlineRevs);
  });
});

describe('a manual box', () => {
  const manual = () => powertrainOf(2, MANUAL);
  /** Steps `powertrain` for `seconds` with the wheels at one speed, and returns the last reading. */
  const held = (powertrain: Powertrain, demand: typeof THROTTLE, metresPerSecond: number, seconds: number) => {
    let reading = powertrain.step(demand, unmoved(rolling(metresPerSecond), ahead()));
    for (let tick = 1; tick < seconds / STEP; tick++) {
      reading = powertrain.step(demand, unmoved(rolling(metresPerSecond), ahead()));
    }
    return reading;
  };
  /** Twice as long as a shift leaves the drive open. */
  const PastShift = 2 * MANUAL.shiftSimSeconds;

  it('stays in the gear the driver chose, whatever the speed', () => {
    const powertrain = manual();
    for (const metresPerSecond of [0, 5, 10]) {
      expect(powertrain.step(LIFTED, unmoved(rolling(metresPerSecond), ahead())).gear).toBe(1);
    }
    powertrain.shift(3, rolling(10));
    expect(powertrain.step(LIFTED, unmoved(rolling(2), ahead())).gear).toBe(3);
  });

  it('leaves the drive open while a shift lasts and takes it up after', () => {
    const powertrain = manual();
    expect(powertrain.shift(2, rolling(10))).toBe(true);
    expect(powertrain.step(THROTTLE, unmoved(rolling(10), ahead())).torques).toEqual([0, 0]);
    const { torques } = held(powertrain, THROTTLE, 10, PastShift);
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('gives neither drive nor engine braking in neutral', () => {
    const powertrain = manual();
    powertrain.shift(NEUTRAL_GEAR, rolling(10));
    expect(powertrain.step(THROTTLE, unmoved(rolling(10), ahead())).torques).toEqual([0, 0]);
    expect(powertrain.step(LIFTED, unmoved(rolling(10), ahead())).torques).toEqual([0, 0]);
  });

  it('refuses a gear the box lacks, one past the redline, and one against the roll', () => {
    const powertrain = manual();
    expect(powertrain.shift(TOP_GEAR + 1, rolling(0)), 'a gear it lacks').toBe(false);
    powertrain.shift(TOP_GEAR, rolling(30));
    expect(powertrain.shift(1, rolling(30)), 'first at speed').toBe(false);
    expect(powertrain.shift(REVERSE_GEAR, rolling(30)), 'reverse while rolling forward').toBe(false);
    expect(powertrain.step(LIFTED, unmoved(rolling(30), ahead())).gear).toBe(TOP_GEAR);
    expect(powertrain.shift(REVERSE_GEAR, rolling(0)), 'reverse at a standstill').toBe(true);
  });

  it('pulls a car away in first without stalling', () => {
    const [powertrain, massKg] = [manual(), 1200];
    let [metresPerSecond, stalled] = [0, false];
    for (let tick = 0; tick < 5 / STEP; tick++) {
      const reading = powertrain.step(THROTTLE, unmoved(rolling(metresPerSecond), ahead()));
      const force = reading.torques.reduce((sum, torque) => sum + torque / WHEEL_RADIUS, 0);
      metresPerSecond += (force / massKg) * STEP;
      stalled ||= reading.stopped;
    }
    expect(stalled).toBe(false);
    expect(metresPerSecond).toBeGreaterThan(5);
  });

  describe('pulling away', () => {
    const peakRevs = peakRevsOf(ENGINE);
    /** The road speed at which the wheels turn the engine at `revs` in `gear`. */
    const speedFor = (revs: number, gear = 1) =>
      (revs / (REVS_PER_RADIAN * RATIOS.ratios[gear - 1]! * FINAL_DRIVE)) * WHEEL_RADIUS;
    /** Between idle and the peak torque's revs: where the clutch bites decides how fast the engine turns there. */
    const lugging = (ENGINE.idleRevs + peakRevs) / 2;
    const revsAt = (powertrain: Powertrain, revs: number, gear = 1, demand = THROTTLE) =>
      powertrain.step(demand, unmoved(rolling(speedFor(revs, gear)), ahead())).revs;

    it('lets the clutch in only once the wheels turn the engine at its peak torque, and slips again below idle', () => {
      const powertrain = manual();
      expect(revsAt(powertrain, 0), 'at a standstill').toBe(peakRevs);
      expect(revsAt(powertrain, lugging), 'past idle, short of the peak').toBe(peakRevs);
      expect(revsAt(powertrain, peakRevs * 1.1), 'past the peak').toBeCloseTo(peakRevs * 1.1, 6);
      expect(revsAt(powertrain, lugging), 'lugged back below the peak').toBeCloseTo(lugging, 6);
      expect(revsAt(powertrain, ENGINE.idleRevs / 2), 'lugged below idle').toBe(peakRevs);
      expect(revsAt(powertrain, lugging), 'pulling away again').toBe(peakRevs);
    });

    it('holds the engine only as high as a part-open pedal asks, and lets the clutch in there', () => {
      const powertrain = manual();
      const halfOpen = { throttle: 0.5, starter: false };
      const asked = (ENGINE.idleRevs + peakRevs) / 2;
      expect(revsAt(powertrain, 0, 1, halfOpen), 'at a standstill').toBeCloseTo(asked, 6);
      expect(revsAt(powertrain, asked * 1.1, 1, halfOpen), 'past the revs asked for').toBeCloseTo(asked * 1.1, 6);
    });

    it('lets the clutch in at the speed above idle the wheels turn the engine once the driver shifts', () => {
      const powertrain = manual();
      revsAt(powertrain, 0);
      expect(revsAt(powertrain, lugging), 'still pulling away').toBe(peakRevs);
      const speed = speedFor(lugging);
      expect(powertrain.shift(2, rolling(speed))).toBe(true);
      const { revs } = held(powertrain, THROTTLE, speed, PastShift);
      expect(revs).toBeGreaterThan(ENGINE.idleRevs);
      expect(revs).toBeCloseTo((lugging * RATIOS.ratios[1]!) / RATIOS.ratios[0]!, 6);
    });

    it('lets the clutch in at the speed the wheels turn the engine once the driver lifts, and brakes on it', () => {
      const powertrain = manual();
      revsAt(powertrain, 0);
      expect(revsAt(powertrain, lugging), 'still pulling away').toBe(peakRevs);
      const lifted = powertrain.step(LIFTED, unmoved(rolling(speedFor(lugging)), ahead()));
      expect(lifted.revs).toBeCloseTo(lugging, 6);
      expect(lifted.torques.every((torque) => torque < 0)).toBe(true);
      expect(revsAt(powertrain, lugging), 'the throttle again').toBeCloseTo(lugging, 6);
    });

    it('reads its clutch out through a shift, in as far as the wheels catch up pulling away, out stopped or stalled', () => {
      const engagementAt = (stepped: Powertrain, revs: number, demand = THROTTLE) =>
        stepped.step(demand, unmoved(rolling(speedFor(revs)), ahead())).clutchEngagement;
      const powertrain = manual();
      expect(engagementAt(powertrain, 0), 'pulling away from a standstill').toBe(0);
      expect(engagementAt(powertrain, lugging), 'catching up').toBeCloseTo(lugging / peakRevs, 6);
      expect(engagementAt(powertrain, peakRevs * 1.1), 'caught up').toBe(1);
      powertrain.shift(2, rolling(speedFor(peakRevs * 1.1)));
      expect(engagementAt(powertrain, peakRevs * 1.1), 'shifting').toBe(0);
      expect(held(powertrain, THROTTLE, speedFor(peakRevs * 1.1), PastShift).clutchEngagement, 'in second').toBe(1);
      expect(held(manual(), LIFTED, 0, 1).clutchEngagement, 'stopped in gear').toBe(0);
      expect(held(manual(), THROTTLE, 0, 2 * MANUAL.slipSimSeconds)).toMatchObject({
        stopped: true,
        clutchEngagement: 0,
      });
    });

    it('ends pulling away on a lift below idle, so the clutch goes in at the wheels’ speed once they pass idle', () => {
      const powertrain = manual();
      expect(revsAt(powertrain, ENGINE.idleRevs / 2), 'pulling away below idle').toBe(peakRevs);
      revsAt(powertrain, ENGINE.idleRevs / 2, 1, LIFTED);
      expect(revsAt(powertrain, lugging), 'the throttle again past idle').toBeCloseTo(lugging, 6);
    });
  });

  it('stalls when held still under the throttle for longer than its clutch may slip, and not before', () => {
    const powertrain = manual();
    powertrain.shift(TOP_GEAR, rolling(0));
    const slipping = held(powertrain, THROTTLE, 0, MANUAL.shiftSimSeconds + MANUAL.slipSimSeconds / 2);
    expect(slipping.stopped).toBe(false);
    expect(slipping.torques.every((torque) => torque > 0)).toBe(true);
    const stalled = held(powertrain, THROTTLE, 0, MANUAL.slipSimSeconds);
    expect(stalled).toMatchObject({ stopped: true, revs: 0, torques: [0, 0] });
  });

  it('does not stall when the car stops in gear with the throttle closed', () => {
    const { stopped, revs } = held(manual(), LIFTED, 0, 4 * MANUAL.slipSimSeconds);
    expect(stopped).toBe(false);
    expect(revs).toBe(ENGINE.idleRevs);
  });

  it('starts a stalled engine only once the starter has been held for its start time without a break', () => {
    const powertrain = manual();
    held(powertrain, THROTTLE, 0, 2 * MANUAL.slipSimSeconds);
    expect(held(powertrain, THROTTLE, 0, 1).stopped, 'the throttle alone').toBe(true);
    held(powertrain, STARTER, 0, ENGINE.startSimSeconds * 0.6);
    held(powertrain, LIFTED, 0, STEP);
    expect(held(powertrain, STARTER, 0, ENGINE.startSimSeconds * 0.6).stopped, 'two short holds').toBe(true);
    expect(held(powertrain, STARTER, 0, ENGINE.startSimSeconds).stopped, 'one full hold').toBe(false);
    expect(held(powertrain, THROTTLE, 0, PastShift).torques.every((torque) => torque > 0)).toBe(true);
  });
});

describe('the starter', () => {
  const stoppedOne = (gearbox?: VehicleGearbox) => {
    const plan = drivePlanOf(admitted(rearDrive([], gearbox ?? GEARBOX)))!;
    return new Powertrain(plan, [0, 0], STEP, { running: false });
  };
  const held = (powertrain: Powertrain, demand: typeof THROTTLE, seconds: number) => {
    let reading = powertrain.step(demand, unmoved(rolling(0), ahead()));
    for (let tick = 1; tick < seconds / STEP; tick++) {
      reading = powertrain.step(demand, unmoved(rolling(0), ahead()));
    }
    return reading;
  };
  const Past = 2 * ENGINE.startSimSeconds;

  it('gets no drive from an automatic box with its engine stopped, and drive once it has started', () => {
    const powertrain = stoppedOne();
    expect(held(powertrain, THROTTLE, 1)).toMatchObject({ stopped: true, revs: 0, torques: [0, 0] });

    held(powertrain, STARTER, Past);

    const driving = held(powertrain, THROTTLE, STEP);
    expect(driving.stopped).toBe(false);
    expect(driving.torques.every((torque) => torque > 0)).toBe(true);
  });

  it('held on past a start leaves the engine running, and held afresh stops it', () => {
    for (const gearbox of [GEARBOX, MANUAL]) {
      const powertrain = stoppedOne(gearbox);
      expect(held(powertrain, STARTER, 4 * Past).stopped, gearbox.shift).toBe(false);

      held(powertrain, LIFTED, STEP);
      expect(held(powertrain, STARTER, ENGINE.startSimSeconds / 2).stopped, gearbox.shift).toBe(false);
      expect(held(powertrain, STARTER, ENGINE.startSimSeconds).stopped, gearbox.shift).toBe(true);
      expect(held(powertrain, STARTER, 4 * Past).stopped, `${gearbox.shift} held on`).toBe(true);
    }
  });
});

describe('what a step of work burns', () => {
  const flat: VehicleEngine = {
    ...ENGINE,
    torqueCurve: [
      [800, 100],
      [6000, 100],
    ],
  };
  const plan = drivePlanOf(
    admitted(
      rearDrive([], MANUAL).map((fitting) => (fitting.id === 'engine' ? { ...fitting, engine: flat } : fitting)),
    ),
  )!;
  /** The wheel speeds that turn the engine at `revs` in first gear. */
  const turningAt = (revs: number) => ahead().map(() => revs / REVS_PER_RADIAN / (FINAL_DRIVE * RATIOS.ratios[0]!));
  /** The formula by hand: idle burn by the revs and the share firing, and each kilowatt hour at the crank. */
  const microlitres = (revs: number, firing: number, crankNm: number) => {
    const kilowatts = (crankNm * revs * 2 * Math.PI) / 60 / 1000;
    const litresPerHour = 1 * (revs / 800) * firing + 0.3 * kilowatts;
    return (litresPerHour * 1_000_000 * STEP) / 3600;
  };
  const owed = (powertrain: Powertrain) => fuelOwed(flat, powertrain.takeWork()!, STEP);
  const driving = () => new Powertrain(plan, [0, 0], STEP);

  it('is the crank work and the turning over of a step that drives, taken once', () => {
    const powertrain = driving();
    powertrain.step(THROTTLE, unmoved(turningAt(3000), [0.5, 0.5]));
    expect(owed(powertrain)).toBeCloseTo(microlitres(3000, 1, 100), 6);
    expect(powertrain.takeWork()).toBeUndefined();
  });

  it('is at the redline for the share of a step the limiter lets through', () => {
    const powertrain = driving();
    // Half the drive holds the redline and more would pass it: the two wheels' torques sum to 700 Nm with the whole of
    // the drive through and -560 Nm with none, so to 70 Nm with half.
    powertrain.step(THROTTLE, {
      speeds: turningAt(5900),
      weights: [0.5, 0.5],
      answer: (torques) => turningAt(torques[0]! + torques[1]! > 70.001 ? 6100 : 5900),
    });
    expect(owed(powertrain)).toBeCloseTo(microlitres(6000, 0.5, 0.5 * 100), 4);
  });

  it('is nothing on the overrun', () => {
    const powertrain = driving();
    powertrain.step(LIFTED, unmoved(turningAt(3000), [0.5, 0.5]));
    expect(owed(powertrain)).toBe(0);
  });
});
