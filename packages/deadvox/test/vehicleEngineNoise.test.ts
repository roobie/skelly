/**
 * How far a running engine carries to the dead is a property of the build (`packages/deadvox/docs/vehicles.md`,
 * "The dead hear a running engine").
 */
import type { Registry } from '@skelly/engine/content';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { engineRadiusMetres, IDLE_EFFORT, runsOpen } from '@skelly/engine/internal/core/vehicleNoise.ts';
import { Inventory } from '@skelly/engine/inventory';
import { BlockEntities } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { parkVehicles } from './parkVehicles.ts';
import { registry } from './vehicleDriveReplaySupport.ts';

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
