/** What "Work on" says is missing for a build to drive, against what the car model drives. */

import type { Registry } from '@skelly/engine/content';
import { carModelOf, type MissingForDrive, missingForDrive } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { createRuntime } from './snapshotTestSupport.ts';
import { drivesWheels, GROUND_BLOCK, sharedRegistry } from './vehicleTestSupport.ts';

type Fitting = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>['fittings'][number];

/** The fittings named and all that rests on them, as a build can leave none behind. */
const withDependants = (fittings: readonly Fitting[], ids: readonly string[]): string[] => {
  const all = [...ids];
  for (const id of all) {
    all.push(...fittings.filter((each) => each.supportedBy.includes(id) && !all.includes(each.id)).map((f) => f.id));
  }
  return all;
};

/** Builds of `content`, each parked without the fittings named. */
const parker = (content: Registry) => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
  let parked = 0;
  return (blueprint: string, absent: readonly string[]) => {
    parked += 1;
    const id = inventory.registerVehicle(
      { placementKey: `gaps.${parked}`, blueprint, origin: [0, GROUND_BLOCK + 1, 0], facing: 'n' },
      absent,
    );
    return { inventory, id, vehicle: () => inventory.vehicles.get(id)! };
  };
};

/** The sets of places that each complete the report: the shared ones with one of the alternatives, if there are any. */
const routesOf = ({ shared, alternatives }: MissingForDrive): string[][] =>
  (alternatives.length === 0 ? [undefined] : alternatives).map((end) => [
    ...shared.map(({ id }) => id),
    ...(end ? [end.id] : []),
  ]);

/** A factory build's running gear and tracks, and ways of leaving parts off it that bear on whether it drives. */
const lackingCases = (content: Registry, fittings: readonly Fitting[]) => {
  const partOf = ({ part }: Fitting) => content.items.get(part)!.vehicle!;
  const has = (capability: 'wheel' | 'track') => (each: Fitting) => partOf(each).capabilities.includes(capability);
  const gear = fittings.filter((each) => has('wheel')(each) || has('track')(each));
  const tracks = gear.filter(has('track'));
  const driveParts = fittings.filter((each) => {
    const { engine, gearbox } = partOf(each);
    return each.drive || engine || gearbox || tracks.some(({ supportedBy }) => supportedBy.includes(each.id));
  });
  const ids = (parts: readonly Fitting[]) => parts.map(({ id }) => id);
  // One part of each kind: parts that can do the same are alike here, and every build is parked afresh.
  const kinds = new Map([...driveParts, ...gear].map((each) => [partOf(each).capabilities.join(), each.id]));
  return {
    tracks,
    cases: [
      [],
      ...[...kinds.values()].map((id) => [id]),
      ids(gear),
      ids(gear.slice(1)),
      ...driveParts.filter((each) => partOf(each).gearbox).map(({ id }) => [id, ...ids(gear)]),
    ],
  };
};

/** One blueprint of each shape of drive train, as variants of one car differ only in what bears on nothing here. */
const oneOfEachDrive = (content: Registry) => [
  ...new Map(
    [...content.vehicleBlueprints].map((entry) => [
      JSON.stringify(entry[1].fittings.filter(({ drive }) => drive).map(({ id, drive }) => [id, drive])),
      entry,
    ]),
  ).values(),
];

/**
 * One engine and gearbox branching to two struts, each with a wheel, all under this test's own names. The box divides
 * the drive by outputs, so a strut that takes it nowhere is still one a build can hold.
 */
const branchedFittings = (factory: readonly Fitting[], boxPart: string): Fitting[] => {
  const branch = (id: string, from: string, supportedBy: string[], drive?: Fitting['drive']): Fitting => {
    const { part, at, mirror } = factory.find((each) => each.id === from)!;
    return { id, part, at, supportedBy, ...(mirror ? { mirror } : {}), ...(drive ? { drive } : {}) };
  };
  return [
    branch('shell', 'shell', []),
    branch('engine', 'engine', ['shell']),
    { ...branch('box', 'gearbox', ['engine'], { from: 'engine' }), part: boxPart },
    branch('strutA', 'front_strut_near', ['shell'], { from: 'box', output: 'a' }),
    branch('strutB', 'front_strut_far', ['shell'], { from: 'box', output: 'b' }),
    branch('wheelA', 'front_wheel_near', ['strutA']),
    branch('wheelB', 'front_wheel_far', ['strutB']),
  ];
};

describe('what is missing for a factory build to drive', () => {
  it('is named only when the car model drives nothing, and fitting one named route drives it', () => {
    const content = sharedRegistry();
    const park = parker(content);
    const drivesAs = (blueprint: string, absent: readonly string[]) =>
      drivesWheels(carModelOf(content, park(blueprint, absent).vehicle()));
    // A build the factory makes no drive for, such as one with no drive links, has nothing that could be missing.
    const driving = oneOfEachDrive(content).filter(([blueprint]) => drivesAs(blueprint, []));
    const answers = driving.flatMap(([blueprint, { fittings }]) => {
      const { tracks, cases } = lackingCases(content, fittings);
      return cases.map((lacking) => {
        const absent = withDependants(fittings, lacking);
        const missing = missingForDrive(content, park(blueprint, absent).vehicle());
        expect(missing === undefined, `${blueprint} without ${lacking.join()}`).toBe(drivesAs(blueprint, absent));
        const routes = missing ? routesOf(missing) : [];
        for (const route of routes) {
          const left = absent.filter((id) => !route.includes(id));
          expect(drivesAs(blueprint, left), `${blueprint} given ${route.join()}`).toBe(true);
        }
        const tracksGone = tracks.filter(({ id }) => absent.includes(id)).length;
        return { routes: routes.length, tracks: tracks.length, tracksGone };
      });
    });
    // Each must happen somewhere in the shipped builds, or the agreement above shows nothing.
    expect(answers.some(({ routes }) => routes === 0)).toBe(true);
    expect(answers.some(({ routes }) => routes > 1)).toBe(true);
    expect(answers.some(({ routes, tracksGone }) => routes === 0 && tracksGone === 1)).toBe(true);
    expect(answers.some(({ routes, tracks, tracksGone }) => routes > 0 && tracks > 0 && tracksGone === tracks)).toBe(
      true,
    );
  });

  it('keeps one wheel driven when the hatchback lacks one half shaft, and none when it lacks both', () => {
    const content = sharedRegistry();
    const park = parker(content);
    const driven = (absent: readonly string[]) =>
      carModelOf(content, park('hatchback', absent).vehicle())
        .wheels.filter(({ leg }) => leg !== undefined)
        .map(({ fittingId }) => fittingId);

    expect(driven([])).toEqual(expect.arrayContaining(['front_wheel_near', 'front_wheel_far']));
    expect(driven(['half_shaft_near'])).toEqual(['front_wheel_far']);
    expect(driven(['half_shaft_far'])).toEqual(['front_wheel_near']);
    expect(driven(['half_shaft_near', 'half_shaft_far'])).toEqual([]);
  });

  it('walks no route over a build whose drive links admission refuses, as they may loop', () => {
    const content = sharedRegistry();
    const build = parker(content)('hatchback', ['front_wheel_near', 'front_wheel_far']).vehicle();
    // The walk back to the engine never ends on a loop, and no timeout stops it, so the link counts who reads it.
    let reads = 0;
    const looped = build.sites.map((site) =>
      site.id === 'gearbox'
        ? {
            ...site,
            drive: {
              ...site.drive!,
              get from(): string {
                reads += 1;
                if (reads > 10_000) {
                  throw new Error('The walk went round the loop');
                }
                return 'front_strut_near';
              },
            },
          }
        : site,
    );
    expect(missingForDrive(content, { ...build, sites: looped })).toBeUndefined();
  });

  it('names the shortest way, its wheels as alternatives, and otherwise the first in site order', () => {
    const base = sharedRegistry();
    const factory = base.vehicleBlueprints.get('hatchback')!;
    const fittings = branchedFittings(factory.fittings, 'splitBox');
    const box = base.items.get(factory.fittings.find(({ id }) => id === 'gearbox')!.part)!;
    const strut = base.items.get(fittings.find(({ id }) => id === 'strutA')!.part)!;
    const { finalDrive: _, ...undriving } = strut.vehicle!;
    const content: Registry = {
      ...base,
      items: new Map(base.items)
        .set('splitBox', { ...box, id: 'splitBox', vehicle: { ...box.vehicle!, split: { a: 0.5, b: 0.5 } } })
        .set('deadStrut', { ...strut, id: 'deadStrut', vehicle: undriving }),
      vehicleBlueprints: new Map(base.vehicleBlueprints).set('branched', { ...factory, id: 'branched', fittings }),
    };
    const park = parker(content);
    const found = (lacking: readonly string[]) => {
      const missing = missingForDrive(content, park('branched', withDependants(fittings, lacking)).vehicle())!;
      return [missing.shared.map(({ id }) => id), missing.alternatives.map(({ id }) => id)];
    };

    expect(found(['box', 'wheelA', 'wheelB'])).toEqual([['box'], ['wheelA', 'wheelB']]);
    expect(found(['box', 'strutA', 'wheelB'])).toEqual([['box', 'wheelB'], []]);
    expect(found(['strutA', 'strutB'])).toEqual([['strutA', 'wheelA'], []]);

    // A part that would not drive makes its own way no way, and hides nothing of the other.
    const build = park('branched', ['wheelA', 'wheelB']);
    build.inventory.vehicles.replace(content, build.id, {
      ...build.vehicle(),
      fittings: build
        .vehicle()
        .fittings.map((each) => (each.id === 'strutA' ? { ...each, item: build.inventory.create('deadStrut') } : each)),
    });
    expect(missingForDrive(content, build.vehicle())).toEqual({
      shared: [{ id: 'wheelB', part: fittings.at(-1)!.part }],
      alternatives: [],
    });
  });
});
