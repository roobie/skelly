import { coreMessage } from '@skelly/engine/text';
import { describe, expect, it } from 'vitest';
import { DIESEL_CAN, GASOLINE_CAN, pourFixture, volumeOf } from './pourFixture.ts';
import { arrange, base } from './powerCableFixture.ts';

const UNITS_PER_MICROLITRE = 3600;
const capacity = () => pourFixture().session.power!.tank(pourFixture().generatorPiece())!.capacityMicrolitres;

describe('pouring a held can into a generator', () => {
  it('gives a running generator exactly what the can loses, apart from what it burns meanwhile', () => {
    const run = (pouring: boolean) => {
      const f = pourFixture();
      const can = f.holdCan();
      arrange(f.session.powerControl(f.generatorPiece().uid, true), 'start the generator');
      const before = { can: volumeOf(can), units: f.units() };
      if (pouring) {
        arrange(f.press(), 'press at the filler');
      }
      f.seconds(5);
      return { poured: before.can - volumeOf(can), gained: f.units() - before.units };
    };
    const [idle, filled] = [run(false), run(true)];
    expect(filled.poured).toBeGreaterThan(0);
    expect(idle.gained).toBeLessThan(0);
    expect(filled.gained - idle.gained).toBe(filled.poured * UNITS_PER_MICROLITRE);
  });

  it.each([
    ['the tank is full', 20_000_000],
    ['the can is empty', 3_000_000],
  ])('gauges the whole pour into a generator, up to when %s', (_, held) => {
    const f = pourFixture();
    const can = f.holdCan();
    can.liquidContents = { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: held };
    const room = f.session.power!.tank(f.generatorPiece())!.capacityMicrolitres - f.fuel();
    const rate = base.items.get(can.type)!.vessel!.pour!.microlitresPerSimSecond;
    const whole = Math.min(held, room) / rate;
    arrange(f.press(), 'press at the filler');
    for (const at of [0.05, 2.05]) {
      f.seconds(at - (f.session.pours.progress(f.session.queue.jobs[0]!)?.elapsedSimSeconds ?? 0));
      const gauge = f.session.pours.progress(f.session.queue.jobs[0]!)!;
      expect(gauge.elapsedSimSeconds).toBeCloseTo(at);
      expect(gauge.durationSimSeconds).toBeCloseTo(whole);
    }
  });

  it('keeps only the finished steps when the hand lets go in the middle of one', () => {
    const f = pourFixture();
    const can = f.holdCan();
    const total = () => volumeOf(can) + f.fuel();
    const before = total();
    arrange(f.press(), 'press at the filler');
    f.seconds(2.05);
    const held = { can: volumeOf(can), fuel: f.fuel() };
    expect(held.fuel).toBeGreaterThan(0);
    expect(f.session.queue.jobs[0]!.elapsed).toBeGreaterThan(0);
    f.session.pours.releaseUnheld(() => false);
    f.seconds(2);
    expect({ can: volumeOf(can), fuel: f.fuel() }).toEqual(held);
    expect(total()).toBe(before);
  });

  it('moves nothing when another can of the same type is in the hand by the end of a step', () => {
    const f = pourFixture();
    const can = f.holdCan();
    arrange(f.press(), 'press at the filler');
    expect(f.session.inventory.consume(can)).toBe(true);
    const twin = f.holdCan();
    const before = { twin: volumeOf(twin), fuel: f.fuel() };
    f.seconds(2);
    expect({ twin: volumeOf(twin), fuel: f.fuel() }).toEqual(before);
    expect(f.session.queue.busy).toBe(false);
  });

  it('fills to the brim and stops, though a running generator keeps making room', () => {
    const f = pourFixture();
    f.holdCan();
    arrange(f.session.powerControl(f.generatorPiece().uid, true), 'start the generator');
    arrange(f.press(), 'press at the filler');
    // The room left of a 35 L tank takes under half a minute of a 1 L/s pour.
    f.seconds(30);
    expect(capacity() - f.fuel()).toBeLessThan(100_000);
    expect(f.session.queue.busy).toBe(false);
    // Its burn has made a sliver of room, which a press does not take.
    f.seconds(30);
    expect(f.press()).toBe(coreMessage(base, 'liquidReceiverFull'));
  });

  it.each([
    ['diesel', DIESEL_CAN, () => coreMessage(base, 'liquidWrongKind', { liquid: 'diesel' })],
    ['an empty can', GASOLINE_CAN, () => coreMessage(base, 'liquidSourceEmpty')],
  ])('refuses %s with its reason and changes nothing', (what, type, reason) => {
    const f = pourFixture();
    const can = f.holdCan(type);
    if (what === 'an empty can') {
      can.liquidContents = { kind: 'empty' };
    }
    const before = { can: structuredClone(can.liquidContents), units: f.units() };
    expect(f.press()).toBe(reason());
    expect(f.session.queue.busy).toBe(false);
    expect({ can: can.liquidContents, units: f.units() }).toEqual(before);
  });

  it('refuses diesel into a tank that has run dry, where no fuel is left to differ from', () => {
    const f = pourFixture({ thirsty: true });
    const can = f.holdCan(DIESEL_CAN);
    arrange(f.session.powerControl(f.generatorPiece().uid, true), 'start the generator');
    f.seconds(30);
    expect(f.units()).toBe(0);
    const before = volumeOf(can);
    expect(f.press()).toBe(coreMessage(base, 'liquidWrongKind', { liquid: 'diesel' }));
    f.seconds(5);
    expect({ can: volumeOf(can), units: f.units() }).toEqual({ can: before, units: 0 });
  });

  it('stops without moving more when the generator is beyond reach at the end of a step', () => {
    const f = pourFixture();
    const can = f.holdCan();
    arrange(f.press(), 'press at the filler');
    f.seconds(1);
    const moved = f.fuel();
    f.session.inventory.canReachEntity = () => false;
    f.seconds(1);
    expect(f.fuel() - moved).toBe(0);
    expect(f.session.queue.busy).toBe(false);
    expect(volumeOf(can)).toBeGreaterThan(0);
  });

  it('loads a save made mid-pour with every finished step and no pour still running', () => {
    const f = pourFixture();
    const can = f.holdCan();
    arrange(f.press(), 'press at the filler');
    f.seconds(2.05);
    const kept = { can: volumeOf(can), units: f.units() };
    const loaded = pourFixture({ restore: structuredClone(f.snapshot()) });
    expect({ can: volumeOf(loaded.session.inventory.itemByUid(can.uid)!), units: loaded.units() }).toEqual(kept);
    expect(loaded.session.queue.busy).toBe(false);
  });
});
