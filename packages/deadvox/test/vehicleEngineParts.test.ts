/**
 * An engine short of a part loses the job that part does (`packages/deadvox/docs/vehicles.md`, "A car starts on its
 * battery").
 */

import { batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { batteriesOf, startMicrojoules } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { engineStep } from '@skelly/engine/internal/core/vehicleEngineStep.ts';
import { engineOf, fuelHeld, tanksFor } from '@skelly/engine/internal/core/vehicleFuel.ts';
import { claimed, Inventory } from '@skelly/engine/inventory';
import { fillText } from '@skelly/engine/text';
import { vehicleSiteName } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import { parkVehicles } from './parkVehicles.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { type CarGame, carGame, putOn, takeOff } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

beforeAll(async () => void (await loadSolver()));

/** A build whose engine carries its accessories in the open, so no lid stands over a job on them. */
const CAR = 'cab_over_field_car';
const text = claimed(registry.ui, 'interface')!.screenText.vehicle;
const blueprint = registry.vehicleBlueprints.get(CAR)!;
const battery = blueprint.fittings.find(({ part }) =>
  registry.items.get(part)!.vehicle!.capabilities.includes('battery'),
)!.id;

const vehicleOf = (game: CarGame) => game.inventory.vehicles.get(game.id)!;
const running = (game: CarGame): boolean => game.inventory.vehicles.driven(game.id)?.powertrain?.running === true;
const placeName = (game: CarGame, id: string): string =>
  vehicleSiteName(registry, vehicleOf(game).sites.find((site) => site.id === id)!.site!);
const statusOf = (game: CarGame) => listedVehicle(game.inventory, game.id).status;
const noStart = (game: CarGame, id: string) =>
  coreMessage(registry, 'missingStartParts', { parts: placeName(game, id) });
const charge = (game: CarGame): number =>
  batteriesOf(registry, vehicleOf(game)).reduce((sum, { item }) => sum + batteryEnergy(registry, item), 0);

const promptOf = (game: CarGame) => {
  game.driver.advance();
  return game.driver.prompt;
};
const sit = (game: CarGame): void => {
  if (game.session.seat.sit(game.id) !== 'seated') {
    throw new Error('The fixture could not seat the driver');
  }
  game.frames(2);
};
/** Gets out through the driver's own door and walks back to where the jobs are worked from. */
const getOut = (game: CarGame, home: CarGame['session']['body']['pos']): void => {
  const doorway = ownDoorway(game.session);
  if (game.session.seat.door(doorway) !== 'operating') {
    throw new Error('The fixture door did not open');
  }
  game.frames(180);
  if (game.session.seat.leave(doorway) !== 'left') {
    throw new Error('The fixture driver did not get out');
  }
  game.session.body.pos = [...home];
};
/** Holds the starter long enough to catch, or to stop a running engine. */
const holdStarter = (game: CarGame): void => {
  game.press('drive.starter');
  game.frames(120);
  game.release('drive.starter');
  game.frames(2);
};

/**
 * One step of a running engine, by the rule's owner, in a parked field car short of `part`: the player's own jobs
 * can't take an accessory off a running engine.
 */
const stepWithout = (part: string) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const filled = 20_000_000;
  const parked = {
    blueprint: CAR,
    placementKey: 'short',
    position: [0, 1, 0] as [number, number, number],
    facing: 'n' as const,
    liquids: Object.fromEntries([['fuel_tank', { liquid: 'gasoline', volumeMicrolitres: filled }]]),
    removed: [part],
  };
  parkVehicles(inventory, [parked], 0.5);
  const vehicle = inventory.vehicles.get(inventory.vehicles.idForPlacementKey(parked.placementKey)!)!;
  const engine = engineOf(registry, vehicle)!;
  const step = engineStep(registry, vehicle, {
    engine,
    stepSimSeconds: 1,
    fuelRemainder: 0,
    chargeRemainder: 0,
    work: undefined,
    caught: false,
    conditionRevision: 0,
  });
  const fuel = fuelHeld(tanksFor(registry, vehicle, engine.fuel), engine.fuel);
  return { vehicle, step, burnt: filled - fuel };
};

describe('an engine missing a part', () => {
  it.each(['starter_motor', 'fuel_pump'])('is refused a start without its %s, naming it', (part) => {
    const game = carGame(CAR);
    takeOff(game, [part]);
    sit(game);
    expect(promptOf(game)).toBe('missingStartParts');
    expect(statusOf(game)).toContain(noStart(game, part));
    holdStarter(game);
    expect(game.notices.at(-1)).toBe(noStart(game, part));
    expect(running(game)).toBe(false);
  });

  it('runs on without its starter', () => {
    const { step, burnt } = stepWithout('starter_motor');
    expect(step.why).toBeUndefined();
    expect(burnt).toBeGreaterThan(0);
  });

  it('stops without its fuel pump, and says it is the pump', () => {
    const { vehicle, step, burnt } = stepWithout('fuel_pump');
    const pump = vehicle.sites.find(({ id }) => id === 'fuel_pump')!.site!;
    expect(step.why).toBe(coreMessage(registry, 'missingRunParts', { parts: vehicleSiteName(registry, pump) }));
    expect(burnt).toBe(0);
  });

  it.each(['alternator', 'drive_belt'])(
    'gains its batteries nothing without its %s, and gains again with it back, with no lump',
    (part) => {
      const game = carGame(CAR, undefined, { charge: { [battery]: 0.5 } });
      const engine = engineOf(registry, vehicleOf(game))!;
      const home: CarGame['session']['body']['pos'] = [...game.session.body.pos];
      const taken = takeOff(game, [part]);
      sit(game);
      holdStarter(game);
      const idle = charge(game);
      // Running without it for longer than the restart below takes, so charge saved up here would show there.
      game.frames(180);
      expect(running(game)).toBe(true);
      expect(charge(game)).toBe(idle);
      expect(game.inventory.vehicles.driven(game.id)?.chargeRemainder ?? 0).toBe(0);
      expect(statusOf(game)).toContain(fillText(text.noCharging, { parts: placeName(game, part) }));
      holdStarter(game);
      expect(running(game)).toBe(false);

      getOut(game, home);
      putOn(game, [part], taken);
      sit(game);
      const [from, since] = [charge(game), game.session.sim.time];
      holdStarter(game);
      const gained = charge(game) - from + startMicrojoules(engine);
      expect(gained).toBeGreaterThan(0);
      // No more than the engine gives in the time it ran, so nothing was saved up while the part was off.
      expect(gained).toBeLessThanOrEqual(engine.chargingWatts * (game.session.sim.time - since) * 1_000_000 + 1);
    },
  );

  it('starts and charges in a build with no places for those parts', () => {
    const bare = new Set(['alternator', 'starter_motor', 'fuel_pump', 'drive_belt']);
    const content = {
      ...registry,
      vehicleBlueprints: new Map(registry.vehicleBlueprints).set(CAR, {
        ...blueprint,
        fittings: blueprint.fittings.filter(({ id }) => !bare.has(id)),
      }),
    };
    const game = carGame(CAR, undefined, { charge: { [battery]: 0.5 } }, content);
    sit(game);
    holdStarter(game);
    const from = charge(game);
    game.frames(120);
    expect(running(game)).toBe(true);
    expect(charge(game)).toBeGreaterThan(from);
    expect(statusOf(game)).toEqual([]);
  });
});
