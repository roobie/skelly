/**
 * A car going down onto its belly: the parts under it, the loose things about it and the last wheel
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { dropTarget } from '@skelly/engine/internal/core/options.ts';
import type { Item } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import { scale } from './snapshotTestSupport.ts';
import {
  begin,
  belly,
  boundsOf,
  climb,
  FLOOR_ROW,
  fitted,
  LAST,
  lyingStage,
  oneWheelLeft,
  put,
  type Stage,
  under,
  work,
} from './vehicleLyingSupport.ts';
import {
  corners,
  finish,
  gap,
  LEVEL,
  lean,
  leftAs,
  misses,
  putOn,
  reloaded,
  TOUCHING,
  takeOff,
} from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

describe('taking a car off its wheels and putting it back', () => {
  it('lies on its belly short of a strut and an axle, stays so through a save and goes together again', async () => {
    const stood = leftAs('saloon', 'flat');
    const wheels = takeOff(stood.game, stood.ids);
    const parts = [
      'front_wheel_brake_disc_near',
      'front_wheel_caliper_near',
      'front_strut_near',
      'rear_wheel_brake_disc_near',
      'rear_wheel_brake_disc_far',
      'rear_wheel_caliper_near',
      'rear_wheel_caliper_far',
      'rear_axle',
    ];
    const taken = takeOff(stood.game, parts);
    const later = await reloaded({ ...stood, wheels: new Map([...wheels, ...taken]) }, 'saloon');
    later.game.until(() => later.game.inventory.vehicles.stands(later.game.id), 1200);
    expect(Math.abs(gap(corners(later.game), later.ground))).toBeLessThanOrEqual(TOUCHING);
    expect(lean(later.game, later.ground)).toBeLessThanOrEqual(LEVEL);
    putOn(later.game, parts.toReversed(), later.wheels);
    expect(misses(finish(later))).toEqual([]);
  });
});

/** The player climbs onto the car, lets a thing drop as the game's own menu does, and climbs off. */
const dropFromRoof = (stage: Stage) => {
  const { runtime, inventory } = stage;
  const from = [...runtime.session.body.pos] as Vec3;
  const thing = inventory.create('wrench');
  if (!inventory.add(thing, { kind: 'hand', side: 'right' })) {
    throw new Error('Fixture thing did not fit the hand');
  }
  climb(stage);
  const { target } = dropTarget(inventory, thing, inventory.dropFeet()!);
  const dropped = inventory.move(thing, target).ok;
  const pile = [...inventory.piles.values()].find(({ items }) => items.some(({ item }) => item === thing));
  // It lies up on the car, not on the floor beside it.
  if (!(dropped && pile && pile.pos[1] > FLOOR_ROW + 1)) {
    throw new Error('Fixture thing did not land on the roof');
  }
  runtime.session.body.pos = from;
  return thing;
};

/**
 * Those of `things` that are not laid beside the car: gone, changed, in more than one place, where the car is or out
 * of reach. `things` holds each as it was before the car moved.
 */
const notBeside = (stage: Stage, things: readonly { item: Item; was: string }[]) => {
  const [x, , z] = boundsOf(stage);
  const reach = dropSpots(stage.inventory.dropFeet()!);
  return things.filter(({ item, was }) => {
    const piles = [...stage.inventory.piles.values()].filter(({ items }) =>
      items.some((placed) => placed.item === item || placed.item.uid === item.uid),
    );
    const [pile] = piles;
    if (piles.length !== 1 || !pile || JSON.stringify(item) !== was) {
      return true;
    }
    const [across, , along] = pile.pos.map((value) => (value + 0.5) * scale.blockSize) as Vec3;
    const inCar = across > x.min && across < x.max && along > z.min && along < z.max;
    return inCar || !reach.some((spot) => spot[0] === pile.pos[0] && spot[2] === pile.pos[2]);
  });
};

const asItIs = (item: Item) => ({ item, was: JSON.stringify(item) });

describe('loose things on or under a car that moves', () => {
  it('are laid beside it, in reach and as they were, as it comes down with its wheel laid among them', () => {
    const stage = oneWheelLeft();
    const [x, y, z] = under(stage);
    const wheel = stage.inventory.vehicles.get(stage.id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    const things = [dropFromRoof(stage), put(stage, [x, y, z]), put(stage, [x, y, z]), put(stage, [x, y, z + 2])]
      .map((item) => {
        item.condition = 0.5;
        return item;
      })
      .map(asItIs);
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeUndefined();
    expect(belly(stage)).toBeCloseTo(0, 3);
    expect(notBeside(stage, [...things, asItIs(wheel)])).toEqual([]);
  });

  it('are laid beside it as it goes up onto its first wheel', () => {
    const { stage, wheel } = lyingStage();
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 0.5);
    const things = [asItIs(dropFromRoof(stage))];
    const roof = boundsOf(stage)[1].max;
    work(stage, 1);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeUndefined();
    expect(boundsOf(stage)[1].max).toBeGreaterThan(roof);
    expect(notBeside(stage, things)).toEqual([]);
  });
});

describe('the wheel that comes off the last hub', () => {
  it('lands where it can be picked up, the pile at the feet being full', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    const feet = inventory.dropFeet()!;
    while (inventory.add(inventory.create('scissor_jack'), { kind: 'pile', pos: feet })) {
      // Fills the pile.
    }
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
    expect(inventory.move(wheel, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });

  it('is not put down a deep hole beside the full feet, out of reach', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = fitted(stage, LAST)!;
    const feet = inventory.dropFeet()!;
    while (inventory.add(inventory.create('scissor_jack'), { kind: 'pile', pos: feet })) {
      // Fills the pile.
    }
    // The next place the game lays a thing.
    const [x, , z] = dropSpots(feet)[1]!;
    stage.runtime.world.setBlock(x, FLOOR_ROW, z, 0);
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
    expect(inventory.move(wheel, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });
});
