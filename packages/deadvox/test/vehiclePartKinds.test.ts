/**
 * What every part of a kind asks, on every vehicle: validation holds the work there, a mount says where a wheel goes,
 * and a part too heavy by hand is refused (`packages/deadvox/docs/vehicles.md`, "Every part of a kind comes off").
 */

import type { Registry } from '@skelly/engine/content';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { needsLiftingGear, vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { buildProblem } from '@skelly/engine/internal/core/vehicleInstances.ts';
import type { Item } from '@skelly/engine/inventory';
import { carModelOf, vehicleSiteName } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { createRuntime } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { fleet } from './vehicleFleetSupport.ts';
import {
  type CarGame,
  carGame,
  getOut,
  job,
  loaded,
  planFor,
  putOn,
  run,
  sit,
  startEngine,
  takeOff,
  wheelSites,
} from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { drivesWheels, GROUND_BLOCK } from './vehicleTestSupport.ts';

beforeAll(async () => void (await loadSolver()));

type Blueprint = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
type Fitting = Blueprint['fittings'][number];

const hatchback = registry.vehicleBlueprints.get('hatchback')!;
const wheel = hatchback.fittings.find(({ id }) => id === 'front_wheel_near')!;

/** The content issues of the hatchback built of `fittings` instead. */
const issuesOf = (fittings: readonly Fitting[], content: Registry = registry) =>
  vehicleContentIssues({
    ...content,
    vehicleBlueprints: new Map([['hatchback', { ...hatchback, fittings: [...fittings] }]]),
  });
const changed = (change: (fitting: Fitting) => Fitting): Fitting[] =>
  hatchback.fittings.map((fitting) => (fitting.id === wheel.id ? change(fitting) : fitting));
const at = (field: string): string => `.fittings[${hatchback.fittings.indexOf(wheel)}]${field}`;

describe('validation of a part of a kind', () => {
  it('passes the build as shipped, so each refusal below is its own', () => {
    expect(issuesOf(hatchback.fittings)).toEqual([]);
  });

  it('refuses a wheel with no work to take it off', () => {
    const issues = issuesOf(changed(({ service: _service, site: _site, ...fitting }) => fitting));
    expect(issues.map(({ path }) => path)).toContain(at('.service'));
  });

  it('refuses a place that asks for a mount its wheel does not have', () => {
    const issues = issuesOf(
      changed((fitting) => ({ ...fitting, service: { ...fitting.service!, mount: 'hub_5x165' } })),
    );
    expect(issues.map(({ path }) => path)).toContain(at('.service.mount'));
  });

  it('asks no work of another part a wheel also rests on, which provides it no place', () => {
    expect(
      issuesOf(changed((fitting) => ({ ...fitting, supportedBy: [...fitting.supportedBy, 'dash_beam'] }))),
    ).toEqual([]);
  });

  it.each([
    { where: 'on the body', root: false },
    { where: 'on nothing', root: true },
  ])('refuses the part that provides a wheel’s place $where, naming no kind and no work', ({ root }) => {
    const strut = hatchback.fittings.findIndex(({ id }) => id === 'front_strut_near');
    const { capabilities, ...part } = registry.items.get(hatchback.fittings[strut]!.part)!.vehicle!;
    const bare = { ...registry.items.get(hatchback.fittings[strut]!.part)!, id: 'bare_strut' };
    const items = new Map(registry.items).set(bare.id, {
      ...bare,
      vehicle: { ...part, capabilities: capabilities.filter((capability) => capability !== 'strut') },
    });
    const fittings = hatchback.fittings.map((fitting, i) => {
      const { service: _service, site: _site, ...rest } = fitting;
      return i === strut ? { ...rest, part: bare.id, ...(root && { supportedBy: [] }) } : fitting;
    });
    expect(issuesOf(fittings, { ...registry, items }).map(({ path }) => path)).toContain(`.fittings[${strut}].service`);
  });

  it('refuses a part whose brakes need a place no part provides', () => {
    const part = registry.items.get('twist_beam')!;
    const brake = { ...part.vehicle!.brake!, needs: [{ key: 'brake_band' }] };
    const items = new Map(registry.items).set(part.id, { ...part, vehicle: { ...part.vehicle!, brake } });
    expect(issuesOf(hatchback.fittings, { ...registry, items }).map(({ id, path }) => [id, path])).toEqual([
      [part.id, '.vehicle.brake.needs'],
    ]);
  });

  it('refuses a wheel under a part that can never come off', () => {
    const cap: Fitting = { id: 'hub_cap', part: 'car_headlamp', at: wheel.at, supportedBy: [wheel.id] };
    expect(issuesOf([...hatchback.fittings, cap]).map(({ path }) => path)).toContain(at(''));
  });

  it('refuses a part of the drive that no kind of work names', () => {
    const engine = hatchback.fittings.findIndex(({ id }) => id === 'engine');
    const item = registry.items.get(hatchback.fittings[engine]!.part)!;
    const items = new Map(registry.items).set(item.id, {
      ...item,
      vehicle: { ...item.vehicle!, capabilities: [] },
    });
    expect(issuesOf(hatchback.fittings, { ...registry, items }).map(({ path }) => path)).toContain(
      `.fittings[${engine}]`,
    );
  });

  it('refuses a battery that holds no charge', () => {
    const { consumable: _consumable, ...bare } = registry.items.get('car_battery')!;
    const items = new Map(registry.items).set(bare.id, bare);
    expect(issuesOf(hatchback.fittings, { ...registry, items }).map(({ id, path }) => [id, path])).toEqual([
      [bare.id, '.consumable'],
    ]);
  });

  it('refuses a track with no tyre on a track mount', () => {
    const [track] = [...registry.items.values()].filter(({ vehicle }) => vehicle?.capabilities.includes('track'));
    const { tyre: _tyre, ...bare } = track!.vehicle!;
    const items = new Map(registry.items).set(track!.id, { ...track!, vehicle: bare });
    expect(issuesOf(hatchback.fittings, { ...registry, items }).map(({ id, path }) => [id, path])).toEqual([
      [track!.id, '.vehicle.tyre'],
    ]);
  });
});

describe('every vehicle of every pack', () => {
  const builds = fleet();

  it('names each of its wheel and track places differently', () => {
    const alike = builds.flatMap(({ blueprint, content }) => {
      const names = content.vehicleBlueprints
        .get(blueprint)!
        .fittings.flatMap(({ site }) => (site ? [vehicleSiteName(content, site)] : []));
      return names.filter((name, i) => names.indexOf(name) !== i).map((name) => `${blueprint}: ${name}`);
    });
    expect(alike).toEqual([]);
  });

  it('asks lifting gear for nothing it lets a player take off but a track, an axle or a heavy part of the drive', () => {
    const mayBeHeavy = new Set(['track', 'transmission', 'sprocket', 'axle', 'strut', 'power']);
    const heavy = builds.flatMap(({ blueprint, content }) =>
      content.vehicleBlueprints
        .get(blueprint)!
        .fittings.flatMap(({ part, service }) =>
          service &&
          needsLiftingGear(content, part) &&
          !content.items.get(part)!.vehicle!.capabilities.some((capability) => mayBeHeavy.has(capability))
            ? [`${blueprint}: ${part}`]
            : [],
        ),
    );
    expect(heavy).toEqual([]);
  });

  it('keeps every build sound with a drive part exchanged for any other that goes on its mount', () => {
    const driveParts = new Set([
      'transmission',
      'shaft',
      'sprocket',
      'strut',
      'axle',
      'power',
      'engine_accessory',
      'exhaust',
    ]);
    const swapped: string[] = [];
    const unsound = builds.flatMap(({ blueprint, content }) => {
      const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
      const id = inventory.registerVehicle({
        placementKey: 'swap',
        blueprint,
        origin: [0, GROUND_BLOCK + 1, 0],
        facing: 'n',
      });
      const build = inventory.vehicles.get(id)!;
      return build.fittings.flatMap((fitting) => {
        const part = content.items.get(fitting.item.type)!.vehicle!;
        if (part.mount === undefined || !part.capabilities.some((capability) => driveParts.has(capability))) {
          return [];
        }
        const others = [...content.items.values()].filter(
          (item) => item.id !== fitting.item.type && item.vehicle?.mount === part.mount,
        );
        return others.flatMap((other) => {
          swapped.push(other.id);
          const problem = buildProblem(content, {
            ...build,
            fittings: build.fittings.map((each) =>
              each === fitting ? { ...each, item: { ...each.item, type: other.id } } : each,
            ),
          });
          return problem === undefined ? [] : [`${blueprint} ${fitting.id} as ${other.id}: ${problem}`];
        });
      });
    });

    expect(swapped).not.toEqual([]);
    expect(unsound).toEqual([]);
  });

  it('gives every engine, gearbox, transfer case, drive sprocket, strut and axle to both hands', () => {
    const bulky = new Set(['power', 'transmission', 'sprocket', 'strut', 'axle']);
    const oneHanded = builds.flatMap(({ content }) =>
      [...content.items.values()]
        .filter(({ vehicle }) => vehicle?.capabilities.some((capability) => bulky.has(capability)))
        .filter(({ twoHanded }) => !twoHanded)
        .map(({ id }) => id),
    );
    expect(oneHanded).toEqual([]);
  });

  it('carries as each spare a wheel of the type its own hubs carry', () => {
    const spares = builds.flatMap(({ blueprint, content }) => {
      const { fittings } = content.vehicleBlueprints.get(blueprint)!;
      const onHubs = new Set(
        fittings
          .filter(({ part }) => content.items.get(part)!.vehicle!.capabilities.includes('wheel'))
          .map(({ part }) => part),
      );
      return fittings
        .filter(({ id }) => id === 'spare_wheel')
        .map(({ stowed }) => ({ blueprint, carried: Object.values(stowed ?? {}), onHubs }));
    });

    expect(spares).not.toEqual([]);
    expect(
      spares
        .filter(({ carried, onHubs }) => !(carried.length === 1 && onHubs.has(carried[0]!)))
        .map((s) => s.blueprint),
    ).toEqual([]);
  });
});

describe('a wheel on another vehicle', () => {
  it('goes on where the mounts agree and nowhere else', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const id = inventory.registerVehicle(
      { placementKey: 'mounts', blueprint: 'hatchback', origin: [0, GROUND_BLOCK + 1, 0], facing: 'n' },
      [wheel.id],
    );
    const wheels = [...registry.items.values()].filter(({ vehicle }) => vehicle?.capabilities.includes('wheel'));
    const goes = wheels.filter(({ id: type }, i) => {
      const item = inventory.create(type);
      if (!inventory.add(item, { kind: 'pile', pos: [i, GROUND_BLOCK + 1, -20] })) {
        throw new Error(`Fixture ${type} did not lie down`);
      }
      return inventory.vehicleMountRefusal(id, wheel, item.uid) === undefined;
    });
    expect(goes).toEqual(wheels.filter(({ vehicle }) => vehicle!.mount === wheel.service!.mount));
    // The saloon's wheel is among them.
    expect(goes.map(({ id: type }) => type)).toContain('wheel_205_55r16');
  });
});

describe('a pair of dual wheels', () => {
  const [outer, inner] = ['rear_wheel_0_near', 'rear_inner_wheel_0_near'];

  it('gives up the outer first, and takes the inner first', () => {
    const game = carGame('fire_engine');
    const { actions } = game.session.sim;
    expect(refusalText(actions.beginCraft(planFor(game, inner))!)).toBe(coreMessage(registry, 'partSupportsOthers'));
    const taken = takeOff(game, [outer, inner]);
    const spare = game.inHand(taken.get(outer)!.type);
    expect(refusalText(actions.beginCraft(planFor(game, outer, spare))!)).toBe(
      coreMessage(registry, 'partNeedsSupport'),
    );
  });

  it('takes no wider tyre from another hub, which would foul the pair', () => {
    const game = carGame('fire_engine');
    takeOff(game, [outer, inner]);
    const site = game.inventory.vehicles.get(game.id)!.sites.find(({ id }) => id === inner)!;
    const wider = game.inHand('wheel_military_22_5');
    expect(game.inventory.vehicleMountRefusal(game.id, site, wider.uid)).toBeDefined();
  });
});

describe('a part of the drive', () => {
  const running = coreMessage(registry, 'engineRunning');
  const drives = (game: CarGame) => drivesWheels(carModelOf(registry, game.inventory.vehicles.get(game.id)!));
  /** Gets in, does `deed` at the wheel, gets out and walks back to the tools. */
  const atTheWheel = (game: CarGame, deed: () => void) => {
    const { body } = game.session;
    const home: [number, number, number] = [...body.pos];
    sit(game);
    deed();
    // The car rocks a while on its springs, and a driver does not get out of a moving one.
    game.frames(600);
    // The door stays open behind a driver who got out before, where working its handle again would shut it.
    if (game.session.seat.leave(ownDoorway(game.session)) !== 'left') {
      getOut(game);
    }
    body.pos = home;
    game.frames(2);
  };
  /** Holds the starter, which also switches a running engine off. */
  const atTheKey = (game: CarGame, on: boolean) =>
    atTheWheel(game, () => {
      if (on) {
        startEngine(game);
      } else {
        game.press('drive.starter');
        game.frames(120);
        game.release('drive.starter');
        game.frames(2);
      }
      if (game.inventory.vehicles.driven(game.id)?.powertrain?.running !== on) {
        throw new Error(`The fixture engine did not ${on ? 'start' : 'stop'}`);
      }
    });

  it('comes off and goes back as the same part, losing the drive and leaving the box out of gear', () => {
    const game = carGame('hatchback');
    const gear = () => game.inventory.vehicles.driven(game.id)!.powertrain!.gear;
    atTheWheel(game, () => {
      game.tap('drive.gear.1');
      game.frames(60);
    });
    expect(gear()).not.toBe(0);
    const places = ['half_shaft_near', 'half_shaft_far', 'gearbox'];
    const taken = takeOff(game, places);
    expect(drives(game)).toBe(false);
    expect(gear()).toBe(0);
    putOn(game, places.toReversed(), taken);
    expect(places.map((place) => fittedAt(game, place))).toEqual(places.map((place) => taken.get(place)));
    expect(drives(game)).toBe(true);
  });

  it('takes both hands to carry a box, and goes in from them', () => {
    const game = carGame('saloon', undefined, { absent: ['gearbox'] });
    const spare = game.inHand('gearbox_transaxle');
    const rag = game.inventory.create('rag');
    expect(game.inventory.add(rag, { kind: 'pile', pos: game.inventory.dropFeet()! })).toBe(true);
    expect(game.inventory.move(rag, { kind: 'hand', side: 'left' }).ok).toBe(false);
    job(game, 'gearbox', spare);
    expect(fittedAt(game, 'gearbox')).toBe(spare);
  });

  it('starts a box fitted to a car nobody had tried to start in neutral, also after a load', async () => {
    // Nothing on the saloon rests on its gearbox, so a build can stand without one.
    const game = carGame('saloon', undefined, { absent: ['gearbox'] });
    expect(game.inventory.vehicles.driven(game.id)?.powertrain).toBeUndefined();
    const [x, y, z] = game.inventory.dropFeet()!;
    const spare = game.inventory.create('gearbox_transaxle');
    expect(game.inventory.add(spare, { kind: 'pile', pos: [x, y, z] })).toBe(true);
    job(game, 'gearbox', spare);
    const later = carGame('saloon', undefined, { restore: await loaded(game.capture()) });
    run(later, () => later.inventory.vehicles.stands(later.id));
    atTheKey(later, true);
    expect(later.inventory.vehicles.driven(later.id)!.powertrain!.gear).toBe(0);
  });

  it.each([
    { what: 'a part with a link', place: 'half_shaft_near' },
    { what: 'what carries the fumes', place: 'exhaust' },
  ])('is left alone while the engine runs, at the start and on taking the job up again: $what', ({ place }) => {
    const game = carGame('hatchback');
    const { actions } = game.session.sim;
    atTheKey(game, true);
    expect(refusalText(actions.beginCraft(planFor(game, place))!)).toBe(running);
    atTheKey(game, false);
    run(game, () => game.inventory.vehicles.stands(game.id));
    expect(actions.beginCraft(planFor(game, place))).toBeUndefined();
    const { uid } = game.inventory.vehicles.get(game.id)!.work!;
    actions.stop();
    atTheKey(game, true);
    expect(game.session.crafting.act(uid, 'continue')).toBe(running);
    expect(fittedAt(game, place)).toBeDefined();
  });
});

/** The content with its own copy of the kinds, for a case to change the limits of. */
const ownKinds = (): Registry => ({
  ...registry,
  vehiclePartKinds: new Map([...registry.vehiclePartKinds].map(([id, row]) => [id, { ...row }])),
});

describe('a part too heavy to move by hand', () => {
  const needsLifting = coreMessage(registry, 'partNeedsLifting');

  it('is refused at the start, and its wheels are held by it', () => {
    const game = carGame('cv9040');
    const [track] = wheelSites(game);
    const under = wheelSites(game).at(-1)!;
    const { sim } = game.session;
    expect(refusalText(sim.actions.beginCraft(planFor(game, track!.id))!)).toBe(needsLifting);
    expect(refusalText(sim.actions.beginCraft(planFor(game, under.id))!)).toBe(
      coreMessage(registry, 'partSupportsOthers'),
    );
    expect(game.inventory.vehicles.get(game.id)!.work).toBeUndefined();
  });

  it('leaves the accessories of an engine that stays in to come off and go back', () => {
    const game = carGame('cab_over_field_car');
    expect(refusalText(game.session.sim.actions.beginCraft(planFor(game, 'engine'))!)).toBe(needsLifting);
    const taken = takeOff(game, ['alternator']);
    putOn(game, ['alternator'], taken);
    const fitted = game.inventory.vehicles.get(game.id)!.fittings.find(({ id }) => id === 'alternator');
    expect(fitted?.item).toBe(taken.get('alternator'));
  });

  it('is refused a fit', () => {
    const content = ownKinds();
    const game = carGame('hatchback', undefined, undefined, content);
    const [site] = wheelSites(game);
    const taken = takeOff(game, [site!.id]).get(site!.id)!;
    content.vehiclePartKinds.get('wheel')!.handKilograms = 1;
    expect(refusalText(game.session.sim.actions.beginCraft(planFor(game, site!.id, taken))!)).toBe(needsLifting);
  });

  it('is refused as the job ends, though nothing asked while it ran', () => {
    const content = ownKinds();
    const game = carGame('hatchback', undefined, undefined, content);
    const vehicle = () => game.inventory.vehicles.get(game.id)!;
    const fitted = vehicle().fittings.length;
    const [site] = wheelSites(game);
    expect(game.session.sim.actions.beginCraft(planFor(game, site!.id))).toBeUndefined();
    const { uid, work } = vehicle().work!;
    content.vehiclePartKinds.get('wheel')!.handKilograms = 1;
    // The job's owner as the clock drives it, with no tick between that asks after a running job.
    const craft = game.session.sim.actions.craft!;
    expect(craft.advance(uid, work!.duration)).toBe(true);
    expect(() => craft.finish(uid)).toThrow(needsLifting);
    expect(vehicle().fittings.length).toBe(fitted);
  });

  it('stops a job already under way, which is not taken up again either', () => {
    const content = ownKinds();
    const game = carGame('hatchback', undefined, undefined, content);
    const vehicle = () => game.inventory.vehicles.get(game.id)!;
    const fitted = vehicle().fittings.length;
    const [site] = wheelSites(game);
    expect(game.session.sim.actions.beginCraft(planFor(game, site!.id))).toBeUndefined();
    const held = vehicle().work!;
    game.frames(20);
    expect(game.session.sim.actions.job?.stopped).toBe(false);
    content.vehiclePartKinds.get('wheel')!.handKilograms = 1;
    run(game, () => game.notices.includes(needsLifting));
    expect(vehicle().work).toBe(held);
    expect(game.session.crafting.act(held.uid, 'continue')).toBe(needsLifting);
    expect(vehicle().fittings.length).toBe(fitted);
  });
});

/** Each shipped build's fittings that work takes off and that hold a part of `capability`. */
const shippedFittings = (capability: 'engine_accessory' | 'exhaust') =>
  fleet()
    .filter(({ content }) => content === registry)
    .flatMap(({ blueprint }) =>
      registry.vehicleBlueprints
        .get(blueprint)!
        .fittings.filter(
          ({ part, service }) => service && registry.items.get(part)!.vehicle!.capabilities.includes(capability),
        )
        .map((fitting) => ({ blueprint, fitting })),
    );
const fittedAt = (game: CarGame, place: string) =>
  game.inventory.vehicles.get(game.id)!.fittings.find(({ id }) => id === place)?.item;
/** What refuses to begin fitting `spare` at `place`, or taking off what is there. */
const refusalOf = (game: CarGame, place: string, spare?: Item): string | undefined => {
  run(game, () => game.inventory.vehicles.stands(game.id));
  const refusal = game.session.sim.actions.beginCraft(planFor(game, place, spare));
  return refusal === undefined ? undefined : refusalText(refusal);
};
const layDown = ({ inventory }: CarGame, item: Item): void => {
  if (!inventory.move(item, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
    throw new Error(`Fixture ${item.type} could not be laid down`);
  }
};

describe('an engine accessory on another vehicle', () => {
  it('goes on where the mounts agree and nowhere else', () => {
    const all = shippedFittings('engine_accessory');
    // The vehicle that receives has the place in the open, so no lid stands between the hand and the refusal.
    const [found] = all
      .filter(({ fitting }) => !fitting.behind)
      .flatMap((into) => {
        const same = all.filter(({ fitting }) => fitting.id === into.fitting.id);
        const agrees = ({ fitting }: (typeof all)[number]) => fitting.service!.mount === into.fitting.service!.mount;
        const from = same.find((other) => other.blueprint !== into.blueprint && agrees(other));
        const stranger = same.find((other) => !agrees(other));
        return from && stranger ? [{ from, to: into, stranger }] : [];
      });
    expect(found).toBeDefined();
    const { from, to, stranger } = found!;
    const place = to.fitting.id;
    const cover = from.fitting.behind ? [from.fitting.behind] : [];
    const donor = carGame(from.blueprint);
    const given = takeOff(donor, [...cover, place]).get(place)!;
    expect(fittedAt(donor, place)).toBeUndefined();
    const lies = donor.inventory.locate(given);
    expect(lies).toBeDefined();
    expect(lies!.kind).not.toBe('vehicle');
    const game = carGame(to.blueprint, undefined, { absent: [place] });
    const mountName = (id: string) => registry.vehicleMounts.get(id)!.name;

    const wrong = game.inHand(stranger.fitting.part);
    expect(refusalOf(game, place, wrong)).toBe(
      coreMessage(registry, 'wrongMount', {
        part: mountName(stranger.fitting.service!.mount),
        place: mountName(to.fitting.service!.mount),
      }),
    );
    layDown(game, wrong);
    const spare = game.inHand(given.type);
    job(game, place, spare);
    expect(fittedAt(game, place)).toBe(spare);
  });
});

describe('an exhaust in sections', () => {
  it('comes off from its far end and goes back from the engine, until the build is whole', () => {
    const exhausts = shippedFittings('exhaust');
    const under = (section: (typeof exhausts)[number]) =>
      exhausts.find(
        (other) => other.blueprint === section.blueprint && section.fitting.supportedBy.includes(other.fitting.id),
      );
    const depth = (section: (typeof exhausts)[number]): number => {
      const holder = under(section);
      return holder ? depth(holder) + 1 : 0;
    };
    const rider = exhausts.find(under);
    expect(rider).toBeDefined();
    const { blueprint } = rider!;
    const places = exhausts
      .filter((section) => section.blueprint === blueprint)
      .sort((a, b) => depth(a) - depth(b))
      .map(({ fitting }) => fitting.id);
    const game = carGame(blueprint);

    expect(refusalOf(game, under(rider!)!.fitting.id)).toBe(coreMessage(registry, 'partSupportsOthers'));
    const taken = takeOff(game, places.toReversed());
    const early = game.inHand(rider!.fitting.part);
    expect(refusalOf(game, rider!.fitting.id, early)).toBe(coreMessage(registry, 'partNeedsSupport'));
    layDown(game, early);
    putOn(game, places, taken);
    expect(places.map((place) => fittedAt(game, place))).toEqual(places.map((place) => taken.get(place)));
  });
});
