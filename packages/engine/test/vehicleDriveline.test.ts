import { describe, expect, it } from 'vitest';
import type { VehicleEngine, VehicleGearbox } from '../src/core/schema.ts';
import { simSeconds } from '../src/core/time.ts';
import { driveLinkIssues, drivePlanOf, NEUTRAL_GEAR, Powertrain, REVERSE_GEAR } from '../src/core/vehicleDriveline.ts';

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
  const plan = drivePlanOf(rearDrive([], gearbox))!;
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

describe('the drive links', () => {
  it('reach the wheels from the engine through the gearbox, shaft and axle', () => {
    const plan = drivePlanOf(rearDrive());
    expect(plan?.legs).toHaveLength(1);
    expect(plan?.legs[0]?.carries.has('wheel_near')).toBe(true);
    expect(plan?.legs[0]?.carries.has('wheel_far')).toBe(true);
  });

  it('leave the wheels undriven once a shaft on the way is stripped', () => {
    expect(drivePlanOf(rearDrive(['shaft']))).toBeUndefined();
    expect(drivePlanOf(rearDrive(['gearbox']))).toBeUndefined();
    expect(drivePlanOf(rearDrive(['engine']))).toBeUndefined();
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
    const shares = drivePlanOf(placed)!.legs.map(({ share }) => share);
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
    const shares = drivePlanOf(placed)!.legs.map(({ share }) => share);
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
    expect(drivePlanOf(placed)!.legs.map(({ share }) => share)).toEqual([1]);
  });
});

describe('the drive link issues', () => {
  const dividedBy = (split?: Record<string, number>) => [
    { id: 'engine', supportedBy: [], engine: ENGINE },
    { id: 'gearbox', supportedBy: [], gearbox: GEARBOX, drive: { from: 'engine' }, ...(split ? { split } : {}) },
    { id: 'front', supportedBy: [], drive: { from: 'gearbox', ...(split ? { output: 'front' } : {}) } },
    { id: 'rear', supportedBy: [], drive: { from: 'gearbox', ...(split ? { output: 'rear' } : {}) } },
  ];

  it('refuse a part that divides the drive between shafts without saying how', () => {
    expect(driveLinkIssues(dividedBy()).map(([id]) => id)).toEqual(['gearbox']);
    expect(driveLinkIssues(dividedBy({ front: 0.5, rear: 0.5 }))).toEqual([]);
  });

  it('leave the two wheel ends of an axle to its open differential', () => {
    const ends = [
      { id: 'gearbox', gearbox: GEARBOX },
      { id: 'near', finalDrive: 4, drive: { from: 'gearbox' } },
      { id: 'far', finalDrive: 4, drive: { from: 'gearbox' } },
    ];
    expect(driveLinkIssues(ends)).toEqual([]);
  });
});

describe('the powertrain', () => {
  it('keeps the engine between idle and its redline, at a standstill and far past the speed it can drive at', () => {
    const powertrain = powertrainOf(2);
    for (const metresPerSecond of [0, 0.5, 5, 20, 60, 400]) {
      const { revs } = powertrain.step(THROTTLE, rolling(metresPerSecond), ahead());
      expect(revs).toBeGreaterThanOrEqual(ENGINE.idleRevs);
      expect(revs).toBeLessThanOrEqual(ENGINE.redlineRevs);
    }
  });

  it('shifts up as the car speeds up and never drops a gear on the way', () => {
    const powertrain = powertrainOf(2);
    const gears: number[] = [];
    for (let metresPerSecond = 0; metresPerSecond <= 60; metresPerSecond += 0.5) {
      gears.push(powertrain.step(THROTTLE, rolling(metresPerSecond), ahead()).gear);
    }
    expect(gears[0]).toBe(1);
    expect(gears.at(-1)).toBeGreaterThan(1);
    expect(gears.every((gear, index) => index === 0 || gear >= gears[index - 1]!)).toBe(true);
  });

  it('gives a wheel in the air the torque its differential gives the wheel on the ground', () => {
    const powertrain = powertrainOf(2);
    const grounded = 8 / WHEEL_RADIUS;
    const [onGround, inAir] = powertrain.step(THROTTLE, [grounded, 1.2 * grounded], ahead()).torques;
    expect(onGround).toBeGreaterThan(0);
    expect(inAir).toBe(onGround);
  });

  it('keeps its gear while a wheel in the air spins up and the ground speed stays low, though the revs race', () => {
    const [crawl, onNear] = [rolling(CRAWL, 1)[0]!, (wheel: number) => wheel === 0];
    const held = powertrainOf(2).step(THROTTLE, [crawl, crawl], ahead(), onNear);
    for (const metresPerSecond of [20, 40, 80]) {
      const spun = powertrainOf(2).step(THROTTLE, [crawl, rolling(metresPerSecond, 1)[0]!], ahead(), onNear);
      expect(spun.gear, `wheel in the air at ${metresPerSecond} m/s`).toBe(held.gear);
      expect(spun.revs).toBeGreaterThan(held.revs);
    }
  });

  it('holds a higher gear while no driven wheel is on the ground', () => {
    const powertrain = powertrainOf(2);
    let cruising = 0;
    for (let step = 0; step < 6; step++) {
      cruising = powertrain.step(THROTTLE, rolling(15), ahead()).gear;
    }
    expect(cruising, 'a gear above the first').toBeGreaterThan(1);
    expect(powertrain.step(THROTTLE, [0, 0], ahead(), () => false).gear).toBe(cruising);
  });

  it('lets a wheel in the air take in no more energy than the engine makes, however long the other wheel holds still', () => {
    const [inertia, seconds, step] = [1, 10, 1 / 60];
    const powertrain = powertrainOf(2);
    const peakWatts = Math.max(...ENGINE.torqueCurve.map(([revs, torque]) => (torque * revs * 2 * Math.PI) / 60));
    let rate = 0;
    for (let tick = 0; tick < seconds / step; tick++) {
      const { torques } = powertrain.step(THROTTLE, [0, rate], ahead(), (wheel) => wheel === 0);
      rate += (torques[1]! * step) / inertia;
    }
    expect((inertia * rate * rate) / 2).toBeLessThanOrEqual(peakWatts * seconds);
  });

  it('holds the car back off the throttle, as the engine drags against the wheels', () => {
    const powertrain = powertrainOf(2);
    for (const metresPerSecond of [10, 25]) {
      const forward = powertrain.step(LIFTED, rolling(metresPerSecond), ahead());
      expect(forward.torques.every((torque) => torque < 0)).toBe(true);
      expect(powertrain.shift(REVERSE_GEAR, rolling(-metresPerSecond))).toBe(true);
      const backward = powertrain.step(LIFTED, rolling(-metresPerSecond), ahead());
      expect(backward.torques.every((torque) => torque > 0)).toBe(true);
      expect(powertrain.shift(1, rolling(metresPerSecond))).toBe(true);
    }
  });

  it('fades its drag away as the car crawls, so it does not creep backwards and forwards', () => {
    const { torques } = powertrainOf(2).step(LIFTED, rolling(CRAWL), ahead());
    for (const torque of torques) {
      expect(torque).toBeCloseTo(0, 6);
    }
  });

  it('pulls the car on at a crawl under a light throttle, as a slipping clutch passes no engine braking', () => {
    const { torques } = powertrainOf(2).step({ throttle: 0.05, starter: false }, rolling(CRAWL), ahead());
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('drives astern in reverse gear, as the game asks it with a positive weight', () => {
    const powertrain = powertrainOf(2);
    powertrain.shift(REVERSE_GEAR, rolling(0));
    const { gear, torques } = powertrain.step(THROTTLE, rolling(0), ahead());
    expect(gear).toBe(REVERSE_GEAR);
    expect(powertrain.astern).toBe(true);
    expect(torques.every((torque) => torque < 0)).toBe(true);
  });

  it('drives the two sides of a build against each other when their shares run opposite ways', () => {
    const [left, right] = powertrainOf(2).step(THROTTLE, rolling(0), [1, -1]).torques;
    expect(left).toBeGreaterThan(0);
    expect(right).toBe(-left!);
  });

  it('gives a wheel on no leg none of the drive', () => {
    const plan = drivePlanOf(rearDrive())!;
    const { torques } = new Powertrain(plan, [0, undefined], STEP).step(THROTTLE, rolling(5), ahead());
    expect(torques[0]).toBeGreaterThan(0);
    expect(torques[1]).toBe(0);
  });
});

describe('an automatic box as a selector', () => {
  it('gives no drive in neutral and takes any forward gear as drive', () => {
    const powertrain = powertrainOf(2);
    powertrain.shift(NEUTRAL_GEAR, rolling(0));
    expect(powertrain.step(THROTTLE, rolling(0), ahead()).torques).toEqual([0, 0]);
    expect(powertrain.shift(TOP_GEAR, rolling(0))).toBe(true);
    const { gear, torques } = powertrain.step(THROTTLE, rolling(0), ahead());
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
    let reading = powertrain.step(THROTTLE, rolling(0), ahead());
    for (let tick = 0; tick < 10 / STEP; tick++) {
      reading = powertrain.step(THROTTLE, rolling(0), ahead());
    }
    expect(reading.stalled).toBe(false);
    expect(reading.torques.every((torque) => torque > 0)).toBe(true);
  });
});

describe('a manual box', () => {
  const manual = () => powertrainOf(2, MANUAL);
  /** Steps `powertrain` for `seconds` with the wheels at one speed, and returns the last reading. */
  const held = (powertrain: Powertrain, demand: typeof THROTTLE, metresPerSecond: number, seconds: number) => {
    let reading = powertrain.step(demand, rolling(metresPerSecond), ahead());
    for (let tick = 1; tick < seconds / STEP; tick++) {
      reading = powertrain.step(demand, rolling(metresPerSecond), ahead());
    }
    return reading;
  };
  /** Twice as long as a shift leaves the drive open. */
  const PastShift = 2 * MANUAL.shiftSimSeconds;

  it('stays in the gear the driver chose, whatever the speed', () => {
    const powertrain = manual();
    for (const metresPerSecond of [0, 5, 10]) {
      expect(powertrain.step(LIFTED, rolling(metresPerSecond), ahead()).gear).toBe(1);
    }
    powertrain.shift(3, rolling(10));
    expect(powertrain.step(LIFTED, rolling(2), ahead()).gear).toBe(3);
  });

  it('leaves the drive open while a shift lasts and takes it up after', () => {
    const powertrain = manual();
    expect(powertrain.shift(2, rolling(10))).toBe(true);
    expect(powertrain.step(THROTTLE, rolling(10), ahead()).torques).toEqual([0, 0]);
    const { torques } = held(powertrain, THROTTLE, 10, PastShift);
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('gives neither drive nor engine braking in neutral', () => {
    const powertrain = manual();
    powertrain.shift(NEUTRAL_GEAR, rolling(10));
    expect(powertrain.step(THROTTLE, rolling(10), ahead()).torques).toEqual([0, 0]);
    expect(powertrain.step(LIFTED, rolling(10), ahead()).torques).toEqual([0, 0]);
  });

  it('refuses a gear the box lacks, one past the redline, and one against the roll', () => {
    const powertrain = manual();
    expect(powertrain.shift(TOP_GEAR + 1, rolling(0)), 'a gear it lacks').toBe(false);
    powertrain.shift(TOP_GEAR, rolling(30));
    expect(powertrain.shift(1, rolling(30)), 'first at speed').toBe(false);
    expect(powertrain.shift(REVERSE_GEAR, rolling(30)), 'reverse while rolling forward').toBe(false);
    expect(powertrain.step(LIFTED, rolling(30), ahead()).gear).toBe(TOP_GEAR);
    expect(powertrain.shift(REVERSE_GEAR, rolling(0)), 'reverse at a standstill').toBe(true);
  });

  it('pulls a car away in first without stalling', () => {
    const [powertrain, massKg] = [manual(), 1200];
    let [metresPerSecond, stalled] = [0, false];
    for (let tick = 0; tick < 5 / STEP; tick++) {
      const reading = powertrain.step(THROTTLE, rolling(metresPerSecond), ahead());
      const force = reading.torques.reduce((sum, torque) => sum + torque / WHEEL_RADIUS, 0);
      metresPerSecond += (force / massKg) * STEP;
      stalled ||= reading.stalled;
    }
    expect(stalled).toBe(false);
    expect(metresPerSecond).toBeGreaterThan(5);
  });

  it('stalls when held still under the throttle for longer than its clutch may slip, and not before', () => {
    const powertrain = manual();
    powertrain.shift(TOP_GEAR, rolling(0));
    const slipping = held(powertrain, THROTTLE, 0, MANUAL.shiftSimSeconds + MANUAL.slipSimSeconds / 2);
    expect(slipping.stalled).toBe(false);
    expect(slipping.torques.every((torque) => torque > 0)).toBe(true);
    const stalled = held(powertrain, THROTTLE, 0, MANUAL.slipSimSeconds);
    expect(stalled).toMatchObject({ stalled: true, revs: 0, torques: [0, 0] });
  });

  it('does not stall when the car stops in gear with the throttle closed', () => {
    const { stalled, revs } = held(manual(), LIFTED, 0, 4 * MANUAL.slipSimSeconds);
    expect(stalled).toBe(false);
    expect(revs).toBe(ENGINE.idleRevs);
  });

  it('starts a stalled engine only once the starter has been held for its start time without a break', () => {
    const powertrain = manual();
    held(powertrain, THROTTLE, 0, 2 * MANUAL.slipSimSeconds);
    expect(held(powertrain, THROTTLE, 0, 1).stalled, 'the throttle alone').toBe(true);
    held(powertrain, STARTER, 0, ENGINE.startSimSeconds * 0.6);
    held(powertrain, LIFTED, 0, STEP);
    expect(held(powertrain, STARTER, 0, ENGINE.startSimSeconds * 0.6).stalled, 'two short holds').toBe(true);
    expect(held(powertrain, STARTER, 0, ENGINE.startSimSeconds).stalled, 'one full hold').toBe(false);
    expect(held(powertrain, THROTTLE, 0, PastShift).torques.every((torque) => torque > 0)).toBe(true);
  });
});
