/**
 * How far a running engine carries to the dead is a property of the build (`packages/deadvox/docs/vehicles.md`,
 * "The dead hear a running engine").
 */
import type { Registry } from '@skelly/engine/content';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { IDLE_EFFORT } from '@skelly/engine/internal/core/vehicleInstances.ts';
import { engineRadiusMetres, runsOpen } from '@skelly/engine/internal/core/vehicleNoise.ts';
import { Inventory } from '@skelly/engine/inventory';
import { BlockEntities } from '@skelly/engine/world';
import { readDrawnCar } from '@skelly/presentation/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';
import { parkVehicles } from './parkVehicles.ts';
import { ORIGIN, registry } from './vehicleDriveReplaySupport.ts';
import { type CarGame, carGame, driveFor, getOut, loaded, sit, startEngine, stop } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

/** The starter held until the engine of the car sat in runs. */
const turnKey = (game: CarGame): void => {
  game.frames(2);
  game.press('drive.starter');
  game.frames(120);
  game.release('drive.starter');
  game.frames(2);
};

/** The build as parked, short of the fittings named. */
const build = (blueprint: string, removed: string[] = []) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  parkVehicles(inventory, [{ blueprint, placementKey: 'heard', position: [0, 1, 0], facing: 'n', removed }], 0.5);
  return inventory.vehicles.get(inventory.vehicles.idForPlacementKey('heard')!)!;
};
const radius = (blueprint: string, removed?: string[], effort = IDLE_EFFORT): number =>
  engineRadiusMetres(registry, build(blueprint, removed), effort)!;

describe("a running engine's noise", () => {
  it.each([
    ['the silencer of a saloon', 'saloon', ['exhaust_tailpipe', 'muffler']],
    ['a one-piece exhaust', 'hatchback', ['exhaust']],
    ['the downpipe ahead of a silencer', 'cab_over_field_car', ['exhaust', 'downpipe']],
    ['one of a pair of exhausts', 'muscle_car', ['exhaust_far']],
  ])('carries farther without %s', (_what, blueprint, removed) => {
    expect(runsOpen(registry, build(blueprint))).toBe(false);
    expect(radius(blueprint, removed)).toBeGreaterThan(radius(blueprint));
  });

  it('stays damped with only the pipe behind the silencer gone', () => {
    expect(radius('saloon', ['exhaust_tailpipe'])).toBe(radius('saloon'));
  });

  it('carries farther the faster it turns and the harder it works, silenced or not', () => {
    for (const removed of [[], ['exhaust']]) {
      const idle = radius('hatchback', removed);
      expect(radius('hatchback', removed, { revShare: 1, load: 0 })).toBeGreaterThan(idle);
      expect(radius('hatchback', removed, { revShare: 0, load: 1 })).toBeGreaterThan(idle);
    }
  });

  it("sounds the player an open exhaust once the build's silencer is off", () => {
    const voiced = (removed: string[]) => readDrawnCar(registry, build('saloon', removed), 0.5).voices.engine!.open;
    expect([voiced([]), voiced(['exhaust_tailpipe', 'muffler'])]).toEqual([false, true]);
  });

  it('sounds from a running car, anew at each start, as its drive left it, and through a save', async () => {
    const game = carGame('hatchback');
    const heard = () => game.session.drive.engineSounds();
    sit(game);
    expect(heard()).toEqual([]);
    startEngine(game);
    const [first] = heard();
    expect(first).toBeDefined();
    driveFor(game, { metres: 8, seconds: 20 });
    const [moving] = heard();
    expect(moving!.start).toBe(first!.start);
    expect(moving!.pos).not.toEqual(first!.pos);
    stop(game);
    const [parked] = heard();
    const resumed = carGame('hatchback', undefined, { restore: await loaded(game.capture()) });
    resumed.frames(1);
    expect(resumed.session.drive.engineSounds()[0]).toMatchObject({
      start: parked!.start,
      pos: parked!.pos,
      radiusMetres: parked!.radiusMetres,
    });
    // The key held again switches a running engine off.
    game.press('drive.starter');
    game.frames(120);
    game.release('drive.starter');
    game.frames(2);
    expect(heard()).toEqual([]);
    startEngine(game);
    expect(heard()[0]!.start).not.toBe(first!.start);
  });

  // Of two heard equally well the first one wins, so their order has to outlive a save.
  it('sounds two running cars in the same order with a save as without', async () => {
    const game = carGame('hatchback');
    const origin: [number, number, number] = [ORIGIN[0], ORIGIN[1], ORIGIN[2] + 20];
    const second = registerFuelled(game.inventory, {
      blueprint: 'hatchback',
      placementKey: 'second',
      origin,
      facing: 'n',
    });
    // The one placed second is started first, so the order they are started in is not the order of their ids.
    expect(game.session.seat.sit(second)).toBe('seated');
    turnKey(game);
    // The car comes to rest before it can be left.
    game.until(() => game.session.drive.engineSounds().length === 1, 600);
    game.frames(120);
    getOut(game);
    sit(game);
    turnKey(game);
    const resumed = carGame('hatchback', undefined, { restore: await loaded(game.capture()) });
    resumed.frames(1);
    const order = (played: typeof resumed) => played.session.drive.engineSounds().map(({ key }) => key);
    expect(order(game)).toHaveLength(2);
    expect(order(resumed)).toEqual(order(game));
  });

  it('refuses a build with no place for part of its silencer, which would silence it for good', () => {
    const saloon = registry.vehicleBlueprints.get('saloon')!;
    const without = {
      ...saloon,
      fittings: saloon.fittings.filter(({ id }) => id !== 'muffler' && id !== 'exhaust_tailpipe'),
    };
    const issues = vehicleContentIssues({
      ...registry,
      vehicleBlueprints: new Map([[without.id, without]]),
    } as Registry);
    expect(issues.map(({ message }) => message)).toEqual([
      expect.stringContaining('no place "muffler" for this engine\'s silencer'),
    ]);
  });
});
