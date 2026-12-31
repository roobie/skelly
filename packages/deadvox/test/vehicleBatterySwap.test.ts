// biome-ignore-all lint/suspicious/noMisplacedAssertion: the swap and refusal helpers are called only by tests.
/**
 * A car's battery taken out and put into another car by the player's own jobs, and the bonnet that keeps it out of
 * reach while shut (`packages/deadvox/docs/vehicles.md`, "A battery from another car").
 */

import type { Registry } from '@skelly/engine/content';
import { batteryCapacityMicrojoules, batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { ORIGIN, registry } from './vehicleDriveReplaySupport.ts';
import { fleet } from './vehicleFleetSupport.ts';
import { beside, type CarGame, carGame, FLAT, job, planFor, run, startEngine } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

const LIST_INDEX = /\[\d+\]/;
const INDEX = /\d+/;
/** The first name a content message quotes. */
const QUOTED = /"([^"]+)"/;

const capacityOf = (content: Registry): number =>
  content.items.get('car_battery')!.consumable!.rechargeable!.microjoulesPerCharge;

const capabilitiesOf = (content: Registry, part: string) => content.items.get(part)!.vehicle!.capabilities;

/** The build's battery and, where one lies over it, the bonnet. */
const placesOf = (content: Registry, blueprint: string) => {
  const { fittings } = content.vehicleBlueprints.get(blueprint)!;
  const battery = fittings.find(({ part }) => capabilitiesOf(content, part).includes('battery'))!;
  return { battery, bonnet: fittings.find(({ id }) => id === battery.behind) };
};

/** A second car in the same game, parked off the first one's near side, with the cell a player stands at to work it. */
const park = (game: CarGame, blueprint: string, content: Registry, absent: readonly string[] = []) => {
  const origin: Vec3 = [ORIGIN[0] - 24, ORIGIN[1], ORIGIN[2]];
  const id = registerFuelled(game.inventory, { blueprint, placementKey: 'second', origin, facing: 'n' }, { absent });
  return { game: { ...game, id }, at: beside(content, blueprint, origin, FLAT) };
};

/** One game with a car of each blueprint; `from` is the car the player stands at. */
const twoCars = (
  from: string,
  to: string,
  content: Registry,
  { charge = 0.5, absent = [] as readonly string[] } = {},
) => {
  const { battery } = placesOf(content, from);
  const game = carGame(from, FLAT, { charge: { [battery.id]: charge } }, content);
  const first = { game, at: [...game.session.body.pos] as Vec3 };
  return { first, second: park(game, to, content, absent) };
};
type Car = ReturnType<typeof twoCars>['first' | 'second'];

/** Walks to `car` and puts the tools down beside it. */
const goTo = ({ game, at }: Car): CarGame => {
  game.session.body.pos = [...at];
  game.layTools();
  return game;
};

const vehicleOf = (game: CarGame) => game.inventory.vehicles.get(game.id)!;
const itemAt = (game: CarGame, fittingId: string): Item | undefined =>
  vehicleOf(game).fittings.find(({ id }) => id === fittingId)?.item;
const openState = (game: CarGame, fittingId: string): boolean =>
  vehicleOf(game).fittings.find(({ id }) => id === fittingId)?.open === true;

/** Opens or shuts a part by the player's own handling. */
const operate = (game: CarGame, fittingId: string, open: boolean): void => {
  run(game, () => game.inventory.vehicles.stands(game.id));
  const refusal = game.session.operateVehiclePart(game.id, fittingId);
  if (refusal !== undefined) {
    throw new Error(refusal);
  }
  run(game, () => openState(game, fittingId) === open);
};

/** Lifts the bonnet over the battery, or takes it off where it has no hinge; nothing to do where none lies over. */
const uncover = (game: CarGame, content: Registry, blueprint: string): void => {
  const { bonnet } = placesOf(content, blueprint);
  if (!bonnet) {
    return;
  }
  if (content.items.get(bonnet.part)!.vehicle!.opening) {
    operate(game, bonnet.id, true);
  } else {
    job(game, bonnet.id);
  }
};

const hold = (game: CarGame, item: Item): void => {
  if (game.inventory.hands.right !== item && !game.inventory.move(item, { kind: 'hand', side: 'right' }).ok) {
    throw new Error(`Fixture ${item.type} could not be picked up`);
  }
};

/** Takes `from`'s battery, carries it in a bag to `to`, whose site is empty, fits it and starts `to`. */
const carryOver = (content: Registry, from: string, to: string): void => {
  const source = placesOf(content, from).battery;
  const target = placesOf(content, to).battery;
  const cars = twoCars(from, to, content, { absent: [target.id] });
  const { inventory } = cars.first.game;
  const bag = inventory.create('school_backpack');
  expect(inventory.add(bag, { kind: 'worn' })).toBe(true);
  const charged = capacityOf(content) / 2;

  const donor = goTo(cars.first);
  uncover(donor, content, from);
  const battery = itemAt(donor, source.id)!;
  expect(battery.batteryMicrojoules).toBe(charged);
  job(donor, source.id);
  expect(itemAt(donor, source.id)).toBeUndefined();
  expect(inventory.move(battery, { kind: 'pocket', owner: bag, pocket: 0 }).ok).toBe(true);

  const receiver = goTo(cars.second);
  uncover(receiver, content, to);
  hold(receiver, battery);
  expect(battery.batteryMicrojoules).toBe(charged);
  job(receiver, target.id, battery);
  expect(itemAt(receiver, target.id)).toBe(battery);
  expect(battery.batteryMicrojoules).toBe(charged);

  expect(receiver.session.seat.sit(receiver.id)).toBe('seated');
  receiver.frames(2);
  startEngine(receiver);
  expect(receiver.inventory.vehicles.driven(receiver.id)?.powertrain?.running).toBe(true);
  expect(battery.batteryMicrojoules).toBeLessThan(charged);
  const afterStart = battery.batteryMicrojoules!;
  receiver.frames(120);
  expect(battery.batteryMicrojoules).toBeGreaterThan(afterStart);
};

const shutAway = coreMessage(registry, 'shutAway');

/** Both jobs on a covered site, the battery in it or out, each refused at Start. */
const refusedWhileShut = (content: Registry, blueprint: string): void => {
  const { battery, bonnet } = placesOf(content, blueprint);
  const full = carGame(blueprint, FLAT, undefined, content);
  const { actions } = full.session.sim;
  expect(refusalText(actions.beginCraft(planFor(full, battery.id))!)).toBe(shutAway);
  const empty = park(full, blueprint, content, [battery.id]);
  const car = goTo(empty);
  const spare = car.inHand(battery.part);
  expect(refusalText(actions.beginCraft(planFor(car, battery.id, spare))!)).toBe(shutAway);
  // A bonnet with no hinge comes off with both hands free.
  expect(car.inventory.move(spare, { kind: 'pile', pos: car.inventory.dropFeet()! }).ok).toBe(true);
  uncover(car, content, blueprint);
  hold(car, spare);
  job(car, battery.id, spare);
  expect(itemAt(car, battery.id)).toBe(spare);
  // A hinged bonnet shut again hides the site again; one that came off stays off.
  if (content.items.get(bonnet!.part)!.vehicle!.opening) {
    operate(car, bonnet!.id, false);
    expect(refusalText(actions.beginCraft(planFor(car, battery.id))!)).toBe(shutAway);
  }
};

/** A job begun with the bonnet up is refused at its next resume and at its end once the bonnet is shut. */
const refusedHalfWay = (blueprint: string, fit: boolean): void => {
  const { battery, bonnet } = placesOf(registry, blueprint);
  const game = carGame(blueprint);
  if (fit) {
    uncover(game, registry, blueprint);
    job(game, battery.id);
  } else {
    uncover(game, registry, blueprint);
  }
  const spare = fit ? game.inHand(battery.part) : undefined;
  const fitted = vehicleOf(game).fittings.length;
  const { actions } = game.session.sim;
  expect(actions.beginCraft(planFor(game, battery.id, spare))).toBeUndefined();
  const { uid, work } = vehicleOf(game).work!;
  game.frames(20);
  // Walking off stops the job; back at the car the player drops the bonnet and takes the job up again.
  const home: Vec3 = [...game.session.body.pos];
  game.session.body.pos = [home[0] - 30, home[1], home[2]];
  run(game, () => game.session.sim.actions.job === undefined || game.session.sim.actions.job.stopped);
  game.session.body.pos = home;
  operate(game, bonnet!.id, false);
  expect(game.session.crafting.act(uid, 'continue')).toBe(shutAway);
  // The job's owner as the clock drives it, with no tick between that asks after a running job.
  const craft = actions.craft!;
  craft.advance(uid, work!.duration);
  expect(() => craft.finish(uid)).toThrow(shutAway);
  expect(vehicleOf(game).fittings.length).toBe(fitted);
};

describe('a battery from another car', () => {
  it.each([
    { from: 'saloon', to: 'hoist' },
    { from: 'hoist', to: 'saloon' },
  ])('goes from the $from into the $to by hand and bag, keeping its charge, and starts it', ({ from, to }) => {
    carryOver(registry, from, to);
  });

  it('keeps its charge through a save and a load while it is half fitted', async () => {
    const { id } = placesOf(registry, 'saloon').battery;
    const game = carGame('saloon', FLAT, { charge: { [id]: 0.5 } });
    uncover(game, registry, 'saloon');
    const battery = itemAt(game, id)!;
    const charged = batteryEnergy(registry, battery);
    expect(charged).toBeGreaterThan(0);
    expect(charged).toBeLessThan(batteryCapacityMicrojoules(registry, battery.type)!);
    job(game, id);
    hold(game, battery);
    expect(game.session.sim.actions.beginCraft(planFor(game, id, battery))).toBeUndefined();
    game.frames(20);
    expect(itemAt(game, id)).toBeUndefined();
    const { snapshot } = await decodeSave(await encodeFixture(game.capture()), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });

    const loaded = carGame('saloon', FLAT, { restore: snapshot as SaveSnapshot });
    // Half way, the job goes on by itself.
    expect(vehicleOf(loaded).work).toBeDefined();
    run(loaded, () => vehicleOf(loaded).work === undefined, 40_000);
    expect(itemAt(loaded, id)?.uid).toBe(battery.uid);
    expect(batteryEnergy(registry, itemAt(loaded, id)!)).toBe(charged);
  });

  it('is out of reach for both jobs while the bonnet is shut', () => {
    refusedWhileShut(registry, 'saloon');
  });

  it.each([false, true])('stops a job under way when the bonnet is shut (fitting: %s)', (fit) => {
    refusedHalfWay('saloon', fit);
  });
});

describe('validation of what a battery is behind', () => {
  const issuesOf = (blueprint: string, behind: string | undefined) => {
    const build = registry.vehicleBlueprints.get(blueprint)!;
    const { battery } = placesOf(registry, blueprint);
    const fittings = build.fittings.map((fitting) => {
      if (fitting !== battery) {
        return fitting;
      }
      const { behind: _behind, ...bare } = fitting;
      return behind === undefined ? bare : { ...bare, behind };
    });
    return vehicleContentIssues({
      ...registry,
      vehicleBlueprints: new Map([[blueprint, { ...build, fittings }]]),
    }).map(({ path }) => path.replace(LIST_INDEX, ''));
  };

  it('refuses a battery under a bonnet that is not behind it', () => {
    expect(issuesOf('saloon', undefined)).toEqual(['.fittings.behind']);
  });

  it('refuses a battery behind a part that does not lie over it', () => {
    expect(issuesOf('saloon', 'front_door_near')).toEqual(['.fittings.behind']);
  });

  it('refuses a battery behind a bonnet that lies elsewhere', () => {
    expect(issuesOf('military_cargo_truck', 'bonnet')).toEqual(['.fittings.behind']);
  });
});

type FittingDef = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>['fittings'][number];

/** The content issues of `blueprint` with some of its fittings changed, by id, and others added. */
const issuesWith = (
  blueprint: string,
  changes: Readonly<Record<string, (fitting: FittingDef) => FittingDef>>,
  added: (fittings: readonly FittingDef[]) => readonly FittingDef[] = () => [],
  content: Registry = registry,
) => {
  const build = content.vehicleBlueprints.get(blueprint)!;
  const unknown = Object.keys(changes).filter((id) => !build.fittings.some((fitting) => fitting.id === id));
  if (unknown.length > 0) {
    throw new Error(`Fixture changes no fitting of ${blueprint}: ${unknown.join(', ')}`);
  }
  const fittings = build.fittings.map((fitting) => changes[fitting.id]?.(fitting) ?? fitting);
  return vehicleContentIssues({
    ...content,
    vehicleBlueprints: new Map([[blueprint, { ...build, fittings: [...fittings, ...added(fittings)] }]]),
  }).map(({ path, message }) => ({ at: Number(INDEX.exec(path)?.[0]), path: path.replace(LIST_INDEX, ''), message }));
};
const indexOf = (blueprint: string, id: string): number =>
  registry.vehicleBlueprints.get(blueprint)!.fittings.findIndex((fitting) => fitting.id === id);

// The light tactical vehicle's bonnet lies over its battery. A bonnet with no hinge can hold one that comes off first,
// so the cases take the hinge off it.
describe('validation of a battery and a bonnet that hold each other', () => {
  const car = 'light_tactical_vehicle';
  const { part } = placesOf(registry, car).bonnet!;
  const item = registry.items.get(part)!;
  const { opening: _opening, ...role } = item.vehicle!;
  const { motion: _motion, ...model } = registry.models.get(item.model!)!;
  const bolted: Registry = {
    ...registry,
    items: new Map(registry.items).set(part, { ...item, vehicle: role }),
    models: new Map(registry.models).set(item.model!, model),
  };
  /** Which parts can never come off, and the part each message names as holding it. */
  const held = (issues: ReturnType<typeof issuesWith>) =>
    issues.filter(({ path }) => path === '.fittings').map(({ at, message }) => [at, QUOTED.exec(message)?.[1]]);
  const each = [
    [indexOf(car, 'bonnet'), 'battery'],
    [indexOf(car, 'battery'), 'bonnet'],
  ].toSorted(([a], [b]) => (a as number) - (b as number));

  it('refuses a bonnet without a hinge that is behind its own battery', () => {
    expect(issuesWith(car, {}, undefined, bolted)).toEqual([]);
    const behind = { bonnet: (fitting: FittingDef) => ({ ...fitting, behind: 'battery' }) };
    // What else lies behind the bonnet is held for good with it.
    expect(held(issuesWith(car, behind, undefined, bolted))).toEqual(expect.arrayContaining(each));
  });

  it('refuses a battery that rests on the bonnet it is behind', () => {
    expect(issuesWith(car, {}, undefined, bolted)).toEqual([]);
    const resting = (fitting: FittingDef) => ({ ...fitting, supportedBy: [...fitting.supportedBy, 'bonnet'] });
    expect(held(issuesWith(car, { battery: resting }, undefined, bolted))).toEqual(expect.arrayContaining(each));
  });
});

describe('validation of the tray a bonnet lies over', () => {
  // The truck's bonnet lies over its engine and not over the battery's tray.
  const truck = 'military_cargo_truck';
  const { battery } = placesOf(registry, truck);
  const braced = (fitting: FittingDef) => ({ ...fitting, supportedBy: [...fitting.supportedBy, 'engine'] });

  it('asks nothing of what else holds the battery down, under a bonnet or not', () => {
    expect(issuesWith(truck, { [battery.id]: braced })).toEqual([]);
  });

  it('asks for that bonnet where the added support is the tray the site names', () => {
    const { part } = registry.vehicleBlueprints.get(truck)!.fittings.find(({ id }) => id === 'engine')!;
    const engine = registry.items.get(part)!;
    const sites = { ...engine.vehicle!.sites, [battery.site!.key]: 'Fixture battery place' };
    const items = new Map(registry.items).set(part, { ...engine, vehicle: { ...engine.vehicle!, sites } });
    const trayed = (fitting: FittingDef) => ({ ...braced(fitting), site: { ...fitting.site!, provider: part } });
    const issues = issuesWith(truck, { [battery.id]: trayed }, undefined, { ...registry, items });
    expect(issues.map(({ at, path }) => [at, path])).toEqual([[indexOf(truck, battery.id), '.fittings.behind']]);
  });

  it('refuses a second bonnet over the same tray, and names both', () => {
    // With no place of its own, since two places in a build may not read alike.
    const issues = issuesWith('saloon', {}, (fittings) => {
      const { service: _service, site: _site, ...bonnet } = fittings.find(({ id }) => id === 'bonnet')!;
      return [{ ...bonnet, id: 'second_bonnet' }];
    });
    const behind = issues.filter(({ path }) => path === '.fittings.behind');
    expect(behind.map(({ at }) => at)).toEqual([indexOf('saloon', 'battery')]);
    expect(behind[0]!.message).toContain('"bonnet"');
    expect(behind[0]!.message).toContain('"second_bonnet"');
  });
});

sweepGroup('the battery of every whole vehicle of every pack', () => {
  const builds = fleet();
  // Each build trades with a saloon, and the saloon with a hatchback: one mount fits all.
  const partnerOf = (blueprint: string) => (blueprint === 'saloon' ? 'hatchback' : 'saloon');

  it.each(builds)('comes out of the $blueprint and starts another car, and back', ({ blueprint, content }) => {
    carryOver(content, blueprint, partnerOf(blueprint));
    carryOver(content, partnerOf(blueprint), blueprint);
  });

  it.each(builds.filter(({ blueprint, content }) => placesOf(content, blueprint).bonnet))(
    'is out of reach in the $blueprint while its bonnet is shut',
    ({ blueprint, content }) => {
      refusedWhileShut(content, blueprint);
    },
  );
});
