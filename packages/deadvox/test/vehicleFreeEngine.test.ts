/**
 * An engine starts whatever its car stands on: the player's own keys and jobs on the game's own physics
 * (`packages/deadvox/docs/vehicles.md`, "An engine burns its car's fuel").
 */

import type { ItemDef } from '@skelly/engine/content';
import { batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { batteriesOf } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { engineOf, fuelOwed } from '@skelly/engine/internal/core/vehicleFuel.ts';
import { VehicleMotion } from '@skelly/engine/internal/game/vehicleMotion.ts';
import { PHYSICS_RATE } from '@skelly/engine/session';
import { carModelOf } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { type DriveGame, driveGame, registry, scale } from './vehicleDriveReplaySupport.ts';
import {
  carGame,
  carried,
  corners,
  FLAT,
  getOut,
  middle,
  putOn,
  SLOPE,
  SLOPE_ALONG,
  sit,
  speed,
  startEngine,
  stop,
  takeOff,
  wheelSites,
} from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

type Part = NonNullable<ItemDef['vehicle']>;

const fittingsOf = (blueprint: string, test: (part: Part) => boolean): string[] => {
  const ids = registry.vehicleBlueprints
    .get(blueprint)!
    .fittings.filter(({ part }) => test(registry.items.get(part)!.vehicle!))
    .map(({ id }) => id);
  if (ids.length === 0) {
    throw new Error(`The fixture build ${blueprint} has no such part`);
  }
  return ids;
};

/** The fittings and all that rests on them, as a build can leave none behind. */
const withAllThatRests = (blueprint: string, ids: readonly string[]): string[] => {
  const all = [...ids];
  const { fittings } = registry.vehicleBlueprints.get(blueprint)!;
  for (const id of all) {
    all.push(...fittings.filter((each) => each.supportedBy.includes(id) && !all.includes(each.id)).map((f) => f.id));
  }
  return all;
};

const wheelsOf = (blueprint: string): string[] =>
  fittingsOf(blueprint, ({ capabilities }) => capabilities.includes('wheel'));
const gearboxOf = (blueprint: string): string[] =>
  withAllThatRests(
    blueprint,
    fittingsOf(blueprint, ({ gearbox }) => gearbox !== undefined),
  );
/** What the gearbox feeds, and all that rests on it: here the front struts, with their wheels. */
const behindGearboxOf = (blueprint: string): string[] =>
  withAllThatRests(
    blueprint,
    registry.vehicleBlueprints
      .get(blueprint)!
      .fittings.filter(({ drive }) => drive?.from === 'gearbox')
      .map(({ id }) => id),
  );
/** The wheels the whole build's engine turns. */
const drivenWheelsOf = (blueprint: string): string[] => {
  const game = driveGame({ blueprint });
  const car = carModelOf(registry, game.inventory.vehicles.get(game.id)!);
  return car.wheels.flatMap(({ leg, fittingId }) => (leg === undefined || !fittingId ? [] : [fittingId]));
};

const vehicleOf = (game: Pick<DriveGame, 'inventory' | 'id'>) => game.inventory.vehicles.get(game.id)!;
const engineFor = (game: Pick<DriveGame, 'inventory' | 'id'>) => engineOf(registry, vehicleOf(game))!;
const powertrain = (game: DriveGame) => game.inventory.vehicles.driven(game.id)?.powertrain;
const running = (game: DriveGame): boolean => powertrain(game)?.running === true;
const reading = (game: DriveGame) => game.session.drive.view(game.id)!.reading!;
const startFrames = (game: DriveGame): number => Math.ceil(engineFor(game).startSimSeconds * PHYSICS_RATE);

const holdStarter = (game: DriveGame, frames = 2 * startFrames(game)): void => {
  game.press('drive.starter');
  game.frames(frames);
  game.release('drive.starter');
  game.frames(2);
};

/** Longer than the slip any hand-shifted box allows before its engine stalls, and than the pedal takes to go down. */
const PAST_SLIP_FRAMES =
  4 *
  PHYSICS_RATE *
  Math.max(
    ...[...registry.items.values()].map(({ vehicle }) =>
      vehicle?.gearbox?.shift === 'manual' ? vehicle.gearbox.slipSimSeconds : 0,
    ),
  );

const revsAtFullPedal = (game: DriveGame, gear: string): number => {
  game.tap(gear);
  game.press('drive.throttle');
  game.frames(PAST_SLIP_FRAMES);
  return reading(game).revs;
};

/** Lays the jack and wrench by where the driver got out, clear of the car. */
const layToolsBy = (game: ReturnType<typeof carGame>): void => {
  const feet = game.inventory.dropFeet()![2] * scale.blockSize;
  game.layTools(feet < middle(game)[1] ? -2 : 2);
};

/** What a car's body shows of itself: where it stands, to the last bit. */
const standing = (game: DriveGame) => JSON.stringify([corners(game), carried(game)]);

describe('an engine that turns no wheel', () => {
  it.each([
    { box: 'manual', blueprint: 'hatchback', without: 'its wheels', absent: wheelsOf },
    { box: 'manual', blueprint: 'hatchback', without: 'its gearbox', absent: gearboxOf },
    { box: 'manual', blueprint: 'hatchback', without: 'what its gearbox feeds', absent: behindGearboxOf },
    { box: 'automatic', blueprint: 'police_car', without: 'its wheels', absent: wheelsOf },
    { box: 'automatic', blueprint: 'police_car', without: 'what its gearbox feeds', absent: behindGearboxOf },
  ])('starts and revs to its redline with a $box box, $without gone', ({ blueprint, absent }) => {
    const game = driveGame({ blueprint, absent: absent(blueprint) });
    const car = carModelOf(registry, vehicleOf(game));
    expect(car.wheels.filter(({ leg }) => leg !== undefined)).toEqual([]);
    sit(game);
    holdStarter(game);
    expect(running(game)).toBe(true);
    expect(revsAtFullPedal(game, 'drive.gear.1')).toBe(engineFor(game).redlineRevs);
    expect(running(game)).toBe(true);
    expect(game.notices).toEqual([]);
  });

  it.each([
    { box: 'manual', blueprint: 'hatchback', gear: 'drive.gear.1' },
    { box: 'manual', blueprint: 'hatchback', gear: 'drive.gear-reverse' },
    { box: 'automatic', blueprint: 'police_car', gear: 'drive.gear.1' },
    { box: 'automatic', blueprint: 'police_car', gear: 'drive.gear-reverse' },
  ])('revs to its redline in $gear with both driven wheels gone and the others on, $box', ({ blueprint, gear }) => {
    const game = driveGame({ blueprint, absent: drivenWheelsOf(blueprint) });
    const car = carModelOf(registry, vehicleOf(game));
    expect(car.wheels.length).toBeGreaterThan(0);
    expect(car.drive!.legs.length).toBeGreaterThan(0);
    sit(game);
    holdStarter(game);
    expect(revsAtFullPedal(game, gear)).toBe(engineFor(game).redlineRevs);
    expect(running(game)).toBe(true);
  });

  it('hears its starter and its gears with no body awake, and drops a start let go or walked away from', () => {
    const game = driveGame({ blueprint: 'hatchback', absent: wheelsOf('hatchback') });
    sit(game);
    game.tap('drive.gear.3');
    game.frames(2);
    expect(powertrain(game)?.gear).toBe(3);
    const most = Math.ceil(startFrames(game) * 0.7);
    holdStarter(game, most);
    holdStarter(game, most);
    expect(running(game)).toBe(false);

    const driver = game.session.seat.occupied!.fittingId;
    const other = 'front_seat_far';
    game.press('drive.starter');
    game.frames(most);
    expect(game.session.seat.move(game.id, driver, other)).toBeUndefined();
    game.release('drive.starter');
    game.frames(2);
    expect(powertrain(game)?.starterHeld).toBe(0);
    expect(game.session.seat.move(game.id, other, driver)).toBeUndefined();
    holdStarter(game, most);
    expect(running(game)).toBe(false);

    holdStarter(game);
    expect(running(game)).toBe(true);
    expect(powertrain(game)?.gear).toBe(3);
    holdStarter(game);
    expect(running(game)).toBe(false);
  });

  it('bills every step as free revs, and keeps its voice there, as its body wakes and parks again', () => {
    const [batteryId] = fittingsOf('hatchback', ({ capabilities }) => capabilities.includes('battery'));
    const game = driveGame({
      blueprint: 'hatchback',
      absent: gearboxOf('hatchback'),
      litres: 10,
      charge: { [batteryId!]: 0.5 },
    });
    sit(game);
    holdStarter(game);
    game.tap('drive.handbrake');
    game.press('drive.throttle');
    // Until the pedal is down as far as it goes.
    game.frames(2 * PHYSICS_RATE);
    const engine = engineFor(game);
    const owed = fuelOwed(engine, { revs: engine.redlineRevs, firing: 1, crankNewtonMetres: 0 }, 1 / PHYSICS_RATE);
    const tank = () => {
      const [fuel] = vehicleOf(game).fittings.flatMap(({ item }) =>
        item.liquidContents?.kind === 'filled' ? [item.liquidContents.volumeMicrolitres] : [],
      );
      return fuel! - (game.inventory.vehicles.driven(game.id)?.fuelRemainder ?? 0);
    };
    const ticks = vi.spyOn(VehicleMotion.prototype, 'tick');
    onTestFinished(() => ticks.mockRestore());
    const charge = () => {
      const [battery] = batteriesOf(registry, vehicleOf(game));
      return batteryEnergy(registry, battery!.item) + (game.inventory.vehicles.driven(game.id)?.chargeRemainder ?? 0);
    };
    const [before, charged] = [tank(), charge()];
    const woke = vi.spyOn(game.port, 'activate');
    const voices: number[] = [];
    const listen = (frames: number): void => {
      for (let frame = 0; frame < frames; frame++) {
        game.frame();
        game.driver.advance();
        const [voice] = game.driver.voices;
        voices.push(voice!.params.engine!.revolutionRate / voice!.params.engine!.redlineRate);
      }
    };
    game.tap('drive.handbrake');
    listen(3 * PHYSICS_RATE);
    expect(woke).toHaveBeenCalledTimes(1);
    expect(carried(game)?.moving).toBe(false);
    expect(Math.abs(before - tank() - ticks.mock.calls.length * owed)).toBeLessThan(1);
    // The battery gains for the time alone, however hard the engine revs.
    const gained = (engine.chargingWatts * ticks.mock.calls.length * 1_000_000) / PHYSICS_RATE;
    expect(Math.abs(charge() - charged - gained)).toBeLessThanOrEqual(1);
    expect(Math.min(...voices)).toBeCloseTo(1, 6);
    expect(Math.max(...voices)).toBeCloseTo(1, 6);
  });

  it.each([
    { where: 'lying on its belly on the flat', blueprint: 'hatchback', floor: FLAT },
    { where: 'stripped of its wheels on a slope', blueprint: 'hatchback', floor: SLOPE },
  ])('is moved by no control, and wakes no body, $where', ({ blueprint, floor }) => {
    const game = carGame(blueprint, floor);
    sit(game);
    game.press('drive.brake');
    game.frames(5 * PHYSICS_RATE);
    stop(game);
    getOut(game);
    layToolsBy(game);
    takeOff(
      game,
      wheelSites(game).map(({ id }) => id),
    );
    sit(game);
    const woke = vi.spyOn(game.port, 'activate');
    const before = standing(game);
    holdStarter(game);
    for (const action of ['throttle', 'brake', 'steer-left', 'steer-right']) {
      game.press(`drive.${action}`);
      game.frames(PHYSICS_RATE);
      game.release(`drive.${action}`);
    }
    for (const action of ['handbrake', 'handbrake', 'gear.2', 'gear-reverse', 'gear-neutral', 'range']) {
      game.tap(`drive.${action}`);
      game.frames(10);
    }
    expect(running(game)).toBe(true);
    expect(woke).not.toHaveBeenCalled();
    expect(standing(game)).toBe(before);
  });

  it('holds on a slope under its throttle, rolls when the handbrake is let off, and parks with the throttle held', () => {
    const game = carGame('hatchback', SLOPE_ALONG, { absent: gearboxOf('hatchback') });
    sit(game);
    game.press('drive.brake');
    game.frames(5 * PHYSICS_RATE);
    stop(game);
    startEngine(game);
    expect(running(game)).toBe(true);
    const woke = vi.spyOn(game.port, 'activate');
    const before = standing(game);
    game.press('drive.throttle');
    game.frames(3 * PHYSICS_RATE);
    expect(woke).not.toHaveBeenCalled();
    expect(standing(game)).toBe(before);
    game.tap('drive.handbrake');
    game.until(() => speed(game) > 1, 10 * PHYSICS_RATE);
    game.tap('drive.handbrake');
    game.until(() => carried(game)?.moving === false, 20 * PHYSICS_RATE);
    expect(reading(game).revs).toBe(engineFor(game).redlineRevs);
  });

  it('drives off, never restarted, once its driven wheels are taken off, revved without and fitted again', () => {
    const game = carGame('hatchback');
    sit(game);
    startEngine(game);
    stop(game);
    getOut(game);
    layToolsBy(game);
    const driven = drivenWheelsOf('hatchback');
    const wheels = takeOff(game, driven);
    expect(running(game)).toBe(true);
    sit(game);
    expect(revsAtFullPedal(game, 'drive.gear.1')).toBe(engineFor(game).redlineRevs);
    game.release('drive.throttle');
    game.tap('drive.gear-neutral');
    // The door is as the first time out left it.
    if (game.session.seat.leave(ownDoorway(game.session)) !== 'left') {
      getOut(game);
    }
    putOn(game, driven, wheels);
    sit(game);
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    game.until(() => speed(game) > 1, 10 * PHYSICS_RATE);
    expect(running(game)).toBe(true);
  });

  it('pulls away with a manual box fitted to an engine started without one, gear and throttle at once', () => {
    const game = driveGame({ blueprint: 'hatchback' });
    const whole = vehicleOf(game);
    const without = new Set(gearboxOf('hatchback'));
    game.inventory.vehicles.replace(registry, game.id, {
      ...whole,
      fittings: whole.fittings.filter(({ id }) => !without.has(id)),
    });
    sit(game);
    holdStarter(game);
    expect(running(game)).toBe(true);
    game.inventory.vehicles.replace(registry, game.id, { ...vehicleOf(game), fittings: whole.fittings });
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    game.frames(5 * PHYSICS_RATE);
    expect(running(game)).toBe(true);
    expect(speed(game)).toBeGreaterThan(1);
  });

  it('wakes a body of the new mass once the spare wheel has left its carrier', () => {
    const game = driveGame({ blueprint: 'classic_4x4' });
    const woke = vi.spyOn(game.port, 'activate');
    const brakeAndPark = (): number => {
      sit(game);
      game.press('drive.brake');
      game.frames(PHYSICS_RATE);
      game.release('drive.brake');
      game.until(() => carried(game)?.moving === false, 20 * PHYSICS_RATE);
      return woke.mock.lastCall![0].car.massKg;
    };
    const laden = brakeAndPark();
    getOut(game);
    const spare = vehicleOf(game)
      .fittings.flatMap(({ item }) => item.pockets?.flat() ?? [])
      .map(({ item }) => item)
      .find(({ type }) => registry.items.get(type)!.vehicle?.capabilities.includes('wheel'))!;
    const pile = { kind: 'pile' as const, pos: game.inventory.dropFeet()! };
    expect(game.inventory.move(spare, pile).ok).toBe(true);
    expect(brakeAndPark()).toBeLessThan(laden);
    expect(woke).toHaveBeenCalledTimes(2);
  });
});
