import { describe, expect, it } from 'vitest';
import {
  bandStep,
  beltHeld,
  groundedTrackMates,
  type WheelGround,
  type WheelSpin,
  wheelStep,
} from '../src/core/vehicleWheel.ts';

const DT = 1 / 60;
const CAR_KG = 300;
const WHEEL: WheelSpin = { rate: 0, inertia: 1, radiusMetres: 0.3 };

/** A tyre that pushes as hard as the slip of its rim on the ground asks, which the step's own cap then holds. */
const onGround = (along: number, push?: WheelGround['push']): WheelGround => ({
  along,
  carMassKg: CAR_KG,
  push: push ?? ((rimSpeed) => (rimSpeed - along) * 1e9),
});

/** Rim speeds, car speeds, and brake and drive torques that between them cover a held wheel's three ranges. */
const RATES = [-60, -5, 0, 5, 60];
const SPEEDS = [-20, -1, 0, 1, 20];
const HELD = [0, 3, 400];
const DRIVES = [0, 150, -150];

const cases = RATES.flatMap((rate) =>
  SPEEDS.flatMap((along) => HELD.flatMap((held) => DRIVES.map((drive) => ({ rate, along, held, drive })))),
);

describe('wheelStep', () => {
  it('turns an airborne driven wheel up past the speed it had, and the brakes only slow it', () => {
    const { rate } = wheelStep({ ...WHEEL, rate: 10 }, { drive: 100, held: 0 }, DT);
    expect(rate).toBeGreaterThan(10);
    for (const start of [-30, 30]) {
      const locked = wheelStep({ ...WHEEL, rate: start }, { drive: 0, held: 1e6 }, DT).rate;
      expect(locked, 'a huge hold stops it, and no more').toBe(0);
      const slowed = wheelStep({ ...WHEEL, rate: start }, { drive: 0, held: 600 }, DT).rate;
      expect(Math.abs(slowed)).toBeLessThan(Math.abs(start));
      expect(slowed * start).toBeGreaterThan(0);
    }
  });

  it('holds a lifted wheel on the belt of its track while a track-mate is grounded, and not once the whole track is lifted', () => {
    const sides = [-1, -1, 1, 1, undefined];
    const onlyFirst = (index: number) => index === 0;
    expect(beltHeld(sides, 0, onlyFirst), 'a grounded wheel').toBe(true);
    expect(beltHeld(sides, 1, onlyFirst), 'a lifted wheel with a grounded track-mate').toBe(true);
    expect(beltHeld(sides, 2, onlyFirst), 'a lifted wheel of a wholly lifted track').toBe(false);
    expect(beltHeld(sides, 4, onlyFirst), 'a lifted wheel of no track').toBe(false);
    expect(groundedTrackMates(sides, 1, onlyFirst)).toEqual([0]);
  });

  // A band rolling at the car's speed over two contacts, one loaded and one that braking has all but lifted: a tyre
  // pushes by its slip, up to the grip its load gives it.
  const Band = { speed: 10, massKg: 10 };
  const contactOf = (gripNewtons: number): WheelGround =>
    onGround(Band.speed, (rimSpeed) => Math.max(-gripNewtons, Math.min(gripNewtons, (rimSpeed - Band.speed) * 1e5)));
  const Loaded = contactOf(10_000);
  const Lifted = contactOf(100);

  it('passes what holds a band to the ground through every contact at one speed, a light one pushing all its grip and a loaded one the rest', () => {
    const held = 5000;
    const { impulses, speed } = bandStep(Band, { drive: 0, held }, DT, [Lifted, Loaded]);
    expect(impulses[0], 'the light contact pushes all its grip').toBeCloseTo(-100 * DT);
    // What the brakes take is what the contacts push and the band's own slowing gives up.
    const pushed = impulses.reduce((sum, impulse) => sum + impulse, 0);
    expect(pushed - Band.massKg * (Band.speed - speed)).toBeCloseTo(-held * DT);
    expect(speed, 'the band still turns').toBeGreaterThan(0);
  });

  it('passes no more than its contacts grip with, each its whole grip, when its brakes hold more', () => {
    const { impulses } = bandStep(Band, { drive: 0, held: 1e6 }, DT, [Lifted, Loaded]);
    expect(impulses[0]).toBeCloseTo(-100 * DT);
    expect(impulses[1]).toBeCloseTo(-10_000 * DT);
  });

  it('never adds energy to the wheel and the car beyond what the drive puts in', () => {
    for (const { rate, along, held, drive } of cases) {
      const wheel = { ...WHEEL, rate };
      const { impulse, rate: after } = wheelStep(wheel, { drive, held }, DT, onGround(along));
      const energy = (spin: number, speed: number) => (WHEEL.inertia * spin * spin + CAR_KG * speed * speed) / 2;
      const put = Math.abs(drive) * Math.abs(rate + (drive * DT) / WHEEL.inertia) * DT + (drive * drive * DT * DT) / 2;
      expect(energy(after, along + impulse / CAR_KG), JSON.stringify({ rate, along, held, drive })).toBeLessThanOrEqual(
        energy(rate, along) + put + 1e-9,
      );
    }
  });

  it('stops the tyre where the rim and the ground reach one speed, however the brakes hold the wheel', () => {
    for (const { rate, along, held } of cases) {
      const { impulse, rate: after } = wheelStep({ ...WHEEL, rate }, { drive: 0, held }, DT, onGround(along));
      const rim = after * WHEEL.radiusMetres;
      const ground = along + impulse / CAR_KG;
      // Either the push closed the gap, or the brake had already taken the wheel past it and the tyre pushed nothing.
      const closed = Math.abs(rim - ground) < 1e-9;
      const alone = impulse === 0;
      expect(closed || alone, JSON.stringify({ rate, along, held, rim, ground })).toBe(true);
    }
  });

  it('does not overshoot the match when the drive spins the rim faster than the ground and the brakes hold it', () => {
    const spinning = { ...WHEEL, rate: 40 };
    const { impulse, rate } = wheelStep(spinning, { drive: 200, held: 60 }, DT, onGround(2));
    expect(rate * WHEEL.radiusMetres).toBeCloseTo(2 + impulse / CAR_KG, 9);
  });

  it('pushes the car no more than the tyre does when the tyre is the limit', () => {
    const { impulse } = wheelStep(
      { ...WHEEL, rate: 40 },
      { drive: 0, held: 0 },
      DT,
      onGround(0, () => 100),
    );
    expect(impulse).toBeCloseTo(100 * DT, 9);
  });

  it('pushes against the slide from a locked wheel that a drive its brake holds turns the other way', () => {
    // A coupling turns the locked wheel back, the way the car slides and faster than it, with less than the brake holds.
    const slide = -0.5;
    const { impulse, rate } = wheelStep(WHEEL, { drive: -150, held: 400 }, DT, onGround(slide));
    expect(impulse, 'the tyre pushes the car against its slide').toBeGreaterThan(0);
    expect(rate, 'and the wheel never turns faster than the ground runs under it').toBeGreaterThanOrEqual(
      (slide + impulse / CAR_KG) / WHEEL.radiusMetres - 1e-9,
    );
  });

  it('brings a car creeping over a locked wheel to rest in one step', () => {
    const { impulse, rate } = wheelStep(WHEEL, { drive: 0, held: 1e6 }, DT, onGround(0.5));
    expect(0.5 + impulse / CAR_KG).toBeCloseTo(0, 9);
    expect(rate).toBe(0);
  });
});
