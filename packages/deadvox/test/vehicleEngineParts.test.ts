/**
 * An engine short of a part loses the job that part does, through the player's own keys and part jobs
 * (`packages/deadvox/docs/vehicles.md`, "A car starts on its battery").
 */

import { batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { batteriesOf } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { engineOf } from '@skelly/engine/internal/core/vehicleFuel.ts';
import { claimed } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { fillText } from '@skelly/engine/text';
import { vehicleSiteName } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';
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

/** Content whose engines need no part, as a save written before a pack asked for one. */
const unasking = {
  ...registry,
  items: new Map(
    [...registry.items].map(([id, item]) => {
      const car = item.vehicle;
      return [id, car?.engine ? { ...item, vehicle: { ...car, engine: { ...car.engine, needs: undefined } } } : item];
    }),
  ),
};

/**
 * A driver at the wheel of an engine running without `part`: started where nothing needed it, then gone on with from
 * the save under the shipped content.
 */
const runningWithout = async (part: string): Promise<CarGame> => {
  const first = carGame(CAR, undefined, {}, unasking);
  takeOff(first, [part]);
  sit(first);
  holdStarter(first);
  if (!running(first)) {
    throw new Error('The fixture engine did not start');
  }
  const bytes = await encodeFixture(first.capture());
  const { snapshot } = await decodeSave(bytes, { version: formatVersion, contentLookup });
  return carGame(CAR, undefined, { restore: snapshot });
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

  it('runs on without its starter, which Work on still names', async () => {
    const game = await runningWithout('starter_motor');
    game.frames(120);
    expect(running(game)).toBe(true);
    expect(statusOf(game)).toContain(noStart(game, 'starter_motor'));
  });

  it('stops without its fuel pump, and tells the driver it is the pump', async () => {
    const game = await runningWithout('fuel_pump');
    game.frames(2);
    expect(running(game)).toBe(false);
    expect(game.notices).toContain(coreMessage(registry, 'missingRunParts', { parts: placeName(game, 'fuel_pump') }));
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
      game.frames(600);
      expect(running(game)).toBe(true);
      expect(charge(game)).toBe(idle);
      expect(statusOf(game)).toContain(fillText(text.noCharging, { parts: placeName(game, part) }));
      holdStarter(game);
      expect(running(game)).toBe(false);

      getOut(game, home);
      putOn(game, [part], taken);
      sit(game);
      holdStarter(game);
      const [from, since] = [charge(game), game.session.sim.time];
      game.frames(600);
      const gained = charge(game) - from;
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
