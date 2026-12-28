import type { VehicleFittingDef } from '@skelly/engine/internal/core/schema.ts';
import { loadVehicleBlueprint, placedAsBuilt, placeFitting } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

describe('the placed geometry a blueprint shares', () => {
  const registry = baseRegistry();
  const [blueprint] = registry.vehicleBlueprints.values();
  const fitted: VehicleFittingDef = blueprint!.fittings[0]!;
  const shared = () => loadVehicleBlueprint(registry, blueprint!.id).fittings[0]!;
  const otherPart = blueprint!.fittings.find(({ part }) => part !== fitted.part)!.part;

  it('is that of the blueprint an id names now, not of one it named before', () => {
    const renamed = { ...registry, vehicleBlueprints: new Map(registry.vehicleBlueprints) };
    const whole = loadVehicleBlueprint(renamed, blueprint!.id);
    renamed.vehicleBlueprints.set(blueprint!.id, { ...blueprint!, fittings: [fitted] });
    expect(loadVehicleBlueprint(renamed, blueprint!.id).fittings.length).toBeLessThan(whole.fittings.length);
  });

  it('goes to a fitting still as the blueprint has it, and to each load of the blueprint', () => {
    const placed = shared();
    expect(placedAsBuilt(registry, { ...fitted })).toBe(placed);
    expect(shared()).toBe(placed);
  });

  it.each<[string, Partial<VehicleFittingDef>]>([
    ['name', { id: `${fitted.id}_spare` }],
    ['part', { part: otherPart }],
    ['place', { at: [fitted.at[0], fitted.at[1] + 1, fitted.at[2]] }],
    ['side', { mirror: fitted.mirror ? undefined : true }],
    ['supports', { supportedBy: [...fitted.supportedBy, 'another'] }],
    ['drive', { drive: { from: 'another' } }],
    ['cargo size', { cargo: [2, 2, 2] }],
  ])('is not given to a fitting of another %s', (_field, changed) => {
    const placed = shared();
    const refitted = { ...fitted, ...changed };
    const got = placedAsBuilt(registry, refitted);
    expect(got).not.toBe(placed);
    expect(got).toEqual(placeFitting(registry, refitted));
  });
});
