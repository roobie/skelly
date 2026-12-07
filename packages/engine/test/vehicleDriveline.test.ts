import { describe, expect, it } from 'vitest';
import type { VehicleEngine, VehicleGearbox } from '../src/core/schema.ts';
import { driveLinkIssues, drivePlanOf, Powertrain, REVERSE_GEAR } from '../src/core/vehicleDriveline.ts';

const ENGINE: VehicleEngine = {
  idleRevs: 800,
  redlineRevs: 6000,
  torqueCurve: [
    [800, 100],
    [3000, 160],
    [6000, 120],
  ],
  brakingNm: 40,
};
const GEARBOX: VehicleGearbox = { ratios: [3.5, 2, 1.3, 0.9], reverseRatio: 3.2, shiftMargin: 0.05 };
const WHEEL_RADIUS = 0.3;
const FINAL_DRIVE = 4;
const THROTTLE = { throttle: 1, reverse: false };
const LIFTED = { throttle: 0, reverse: false };
/** Slow enough that the wheels turn the engine below idle. */
const CRAWL = 0.05;

/** A rear-drive car: engine, gearbox, prop shaft and an axle carrying two wheels. */
const rearDrive = (without: readonly string[] = []) =>
  [
    { id: 'body', supportedBy: [] },
    { id: 'engine', supportedBy: ['body'], engine: ENGINE },
    { id: 'gearbox', supportedBy: ['engine'], gearbox: GEARBOX, drive: { from: 'engine' } },
    { id: 'shaft', supportedBy: ['gearbox', 'axle'], drive: { from: 'gearbox' } },
    { id: 'axle', supportedBy: ['body'], finalDrive: FINAL_DRIVE, drive: { from: 'shaft' } },
    { id: 'wheel_near', supportedBy: ['axle'] },
    { id: 'wheel_far', supportedBy: ['axle'] },
  ].filter(({ id }) => !without.includes(id));

/** A powertrain on a plan with `wheels` wheels on one leg, so its first wheel is wheel 0. */
const powertrainOf = (wheels: number) => {
  const plan = drivePlanOf(rearDrive())!;
  return new Powertrain(
    plan,
    Array.from({ length: wheels }, () => 0),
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
    expect(gears[0]).toBe(0);
    expect(gears.at(-1)).toBeGreaterThan(0);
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
    expect(cruising, 'a gear above the first').toBeGreaterThan(0);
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
      const backward = powertrain.step({ ...LIFTED, reverse: true }, rolling(-metresPerSecond), ahead());
      expect(backward.torques.every((torque) => torque > 0)).toBe(true);
    }
  });

  it('fades its drag away as the car crawls, so it does not creep backwards and forwards', () => {
    const { torques } = powertrainOf(2).step(LIFTED, rolling(CRAWL), ahead());
    for (const torque of torques) {
      expect(torque).toBeCloseTo(0, 6);
    }
  });

  it('pulls the car on at a crawl under a light throttle, as a slipping clutch passes no engine braking', () => {
    const { torques } = powertrainOf(2).step({ throttle: 0.05, reverse: false }, rolling(CRAWL), ahead());
    expect(torques.every((torque) => torque > 0)).toBe(true);
  });

  it('drives astern in reverse gear, as the game asks it with a positive weight', () => {
    const { gear, torques } = powertrainOf(2).step({ throttle: 1, reverse: true }, rolling(0), ahead());
    expect(gear).toBe(REVERSE_GEAR);
    expect(torques.every((torque) => torque < 0)).toBe(true);
  });

  it('drives the two sides of a build against each other when their shares run opposite ways', () => {
    const [left, right] = powertrainOf(2).step(THROTTLE, rolling(0), [1, -1]).torques;
    expect(left).toBeGreaterThan(0);
    expect(right).toBe(-left!);
  });

  it('gives a wheel on no leg none of the drive', () => {
    const plan = drivePlanOf(rearDrive())!;
    const { torques } = new Powertrain(plan, [0, undefined]).step(THROTTLE, rolling(5), ahead());
    expect(torques[0]).toBeGreaterThan(0);
    expect(torques[1]).toBe(0);
  });
});
