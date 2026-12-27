/**
 * What every part of a kind asks, on every vehicle: validation holds the work there, a mount says where a wheel goes,
 * and a part too heavy by hand is refused (`packages/deadvox/docs/vehicles.md`, "Every part of a kind comes off").
 */

import type { Registry } from '@skelly/engine/content';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { needsLiftingGear, vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { vehicleSiteName } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntime } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { fleet } from './vehicleFleetSupport.ts';
import { carGame, planFor, run, takeOff, wheelSites } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { GROUND_BLOCK } from './vehicleTestSupport.ts';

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
    expect(issues.map(({ path }) => path)).toEqual([at('.service')]);
  });

  it('refuses a place that asks for a mount its wheel does not have', () => {
    const issues = issuesOf(
      changed((fitting) => ({ ...fitting, service: { ...fitting.service!, mount: 'hub_5x165' } })),
    );
    expect(issues.map(({ path }) => path)).toContain(at('.service.mount'));
  });

  it('refuses a wheel under a part that can never come off', () => {
    const cap: Fitting = { id: 'hub_cap', part: 'car_headlamp', at: wheel.at, supportedBy: [wheel.id] };
    expect(issuesOf([...hatchback.fittings, cap]).map(({ path }) => path)).toEqual([at('')]);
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

  it('asks lifting gear for nothing it lets a player take off but a track', () => {
    const heavy = builds.flatMap(({ blueprint, content }) =>
      content.vehicleBlueprints
        .get(blueprint)!
        .fittings.flatMap(({ part, service }) =>
          service &&
          needsLiftingGear(content, part) &&
          !content.items.get(part)!.vehicle!.capabilities.includes('track')
            ? [`${blueprint}: ${part}`]
            : [],
        ),
    );
    expect(heavy).toEqual([]);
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
    const job = vehicle().work!;
    game.frames(20);
    expect(game.session.sim.actions.job?.stopped).toBe(false);
    content.vehiclePartKinds.get('wheel')!.handKilograms = 1;
    run(game, () => game.notices.includes(needsLifting));
    expect(vehicle().work).toBe(job);
    expect(game.session.crafting.act(job.uid, 'continue')).toBe(needsLifting);
    expect(vehicle().fittings.length).toBe(fitted);
  });
});
