import type { ItemDef, Registry } from '@skelly/engine/content';
import {
  addItemToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { partNeedsLiftingGear } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const NO_OBSTRUCTION = { sight: false, light: 0, sound: false, combat: false } as const;

const addItem = (reg: Registry, id: string, extra: Partial<ItemDef> = {}): void => {
  reg.items.set(id, {
    id,
    workInProgress: false,
    name: id,
    category: 'material',
    weight: 1,
    size: [1, 1],
    ...extra,
  });
};

const findHeavyVehiclePart = (reg: Registry): ItemDef => {
  for (const item of reg.items.values()) {
    if (partNeedsLiftingGear(reg, item.id)) {
      return item;
    }
  }
  throw new Error('Expected at least one vehicle part requiring lifting gear in baseRegistry');
};

describe('capability vehicles: cargo, covers, supports, grouped wreck losses, and lifting gear', () => {
  it('extracts stowed cargo when accessible and respects state.kit === 0', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_medkit');
    addItem(reg, 'fx_trunk', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_lid', {
      vehicle: {
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        opening: { handlingSimSeconds: simSeconds(1), verbs: { open: 'Open', close: 'Close' } },
      },
    });
    reg.vehicleBlueprints.set('fx_cargo_car', {
      id: 'fx_cargo_car',
      name: 'Cargo Car',
      fittings: [
        { id: 'lid', part: 'fx_lid', at: [0, 0, 0], supportedBy: [] },
        { id: 'trunk', part: 'fx_trunk', at: [0, 0, 0], supportedBy: [], behind: 'lid', stowed: { kit: 'fx_medkit' } },
      ],
    });
    reg.vehicleStates.set('fx_stripped_kit', {
      id: 'fx_stripped_kit',
      severitySwing: 0,
      groups: { body: { gone: 0 } },
      mustTake: ['body'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 0.5, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });

    const bounds = createWorldBounds();
    addVehicleToBounds(bounds, { blueprint: 'fx_cargo_car' }, 1);
    const res = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    expect(res.presentItems.has('fx_medkit')).toBe(true);

    const strippedBounds = createWorldBounds();
    addVehicleToBounds(strippedBounds, { blueprint: 'fx_cargo_car', state: 'fx_stripped_kit' }, 1);
    const strippedRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: strippedBounds }));
    expect(strippedRes.presentItems.has('fx_medkit')).toBe(false);
  });

  it('rejects part removal when grouped wreck losses force the target to fall with its blocker', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const heavySample = findHeavyVehiclePart(reg);
    addItem(reg, 'fx_target_part', {
      vehicle: { capabilities: [], group: 'gCoupled', obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_heavy_blocker', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        group: 'gCoupled',
        obstruction: NO_OBSTRUCTION,
      },
    });
    addItem(reg, 'fx_independent_blocker', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        group: 'gIndep',
        obstruction: NO_OBSTRUCTION,
      },
    });
    expect(partNeedsLiftingGear(reg, 'fx_heavy_blocker')).toBe(true);
    expect(partNeedsLiftingGear(reg, 'fx_independent_blocker')).toBe(true);

    addItem(reg, 'fx_decoy', {
      vehicle: { capabilities: [], group: 'gIndep', obstruction: NO_OBSTRUCTION },
    });
    // Coupled blueprint: heavy_blocker sits on target_part, and both belong to a `together: true` group.
    // Decoy satisfies `mustTake` independently so target_part is NOT `surelyGone`, yet heavy_blocker still
    // cannot be removed by wreck loss without taking target_part along with it!
    reg.vehicleBlueprints.set('fx_coupled_wreck', {
      id: 'fx_coupled_wreck',
      name: 'Coupled Wreck',
      fittings: [
        { id: 'decoy', part: 'fx_decoy', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'target',
          part: 'fx_target_part',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'blocker', part: 'fx_heavy_blocker', at: [0, 0, 0], supportedBy: ['target'] },
      ],
    });
    // Control blueprint: blocker is in an independent group that can be absent while target stays present.
    reg.vehicleBlueprints.set('fx_indep_wreck', {
      id: 'fx_indep_wreck',
      name: 'Independent Wreck',
      fittings: [
        {
          id: 'target',
          part: 'fx_target_part',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'blocker', part: 'fx_independent_blocker', at: [0, 0, 0], supportedBy: ['target'] },
      ],
    });
    reg.vehicleStates.set('fx_wreck_state', {
      id: 'fx_wreck_state',
      severitySwing: 0,
      groups: {
        gCoupled: { gone: 0.5, together: true },
        gIndep: { gone: 0.5 },
      },
      mustTake: ['gCoupled', 'gIndep'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 0.5, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 1,
    });

    const coupledBounds = createWorldBounds();
    addVehicleToBounds(coupledBounds, { blueprint: 'fx_coupled_wreck', state: 'fx_wreck_state' }, 1);
    const coupledRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: coupledBounds }));
    expect(coupledRes.presentItems.has('fx_target_part')).toBe(false);

    const indepBounds = createWorldBounds();
    addVehicleToBounds(indepBounds, { blueprint: 'fx_indep_wreck', state: 'fx_wreck_state' }, 1);
    const indepRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: indepBounds }));
    expect(indepRes.presentItems.has('fx_target_part')).toBe(true);
  });

  it('refuses lifting-gear parts, enforces cover and support qualities, and multiplies repeated vehicles', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const heavySample = findHeavyVehiclePart(reg);
    addItem(reg, 'fx_wrench', { tool: { qualities: { fxUnbolt: 1 } } });
    addItem(reg, 'fx_heavy_engine', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        obstruction: NO_OBSTRUCTION,
      },
    });
    expect(partNeedsLiftingGear(reg, 'fx_heavy_engine')).toBe(true);
    addItem(reg, 'fx_cover', {
      vehicle: {
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        service: { mount: 'fx_mount', qualities: { fxUnbolt: 1 }, timeGameMinutes: gameMinutes(2) },
      },
    });
    addItem(reg, 'fx_alternator', {
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_fixed_trim', {
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_service_car', {
      id: 'fx_service_car',
      name: 'Service Car',
      fittings: [
        {
          id: 'cover',
          part: 'fx_cover',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: { fxUnbolt: 1 }, timeGameMinutes: gameMinutes(2) },
        },
        {
          id: 'alt',
          part: 'fx_alternator',
          at: [0, 0, 0],
          supportedBy: [],
          behind: 'cover',
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'heavy',
          part: 'fx_heavy_engine',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'trim', part: 'fx_fixed_trim', at: [0, 0, 0], supportedBy: [] },
      ],
    });

    // Without fx_wrench, cover cannot be removed so alternator is blocked; heavy engine and unserviceable trim are never removable.
    const noToolBounds = createWorldBounds();
    addVehicleToBounds(noToolBounds, { blueprint: 'fx_service_car' }, 1);
    const noToolRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: noToolBounds }));
    expect(noToolRes.presentItems.has('fx_alternator')).toBe(false);
    expect(noToolRes.presentItems.has('fx_heavy_engine')).toBe(false);
    expect(noToolRes.presentItems.has('fx_fixed_trim')).toBe(false);

    // With fx_wrench and 1 vehicle -> 1 alternator (mayHaveTwo false); heavy engine and unserviceable trim still refused.
    const oneVehBounds = createWorldBounds();
    addVehicleToBounds(oneVehBounds, { blueprint: 'fx_service_car' }, 1);
    addItemToBounds(oneVehBounds, { type: 'fx_wrench', count: 1, origin: 'test' });
    const oneVehRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: oneVehBounds }));
    expect(oneVehRes.presentItems.has('fx_alternator')).toBe(true);
    expect(oneVehRes.mayHaveTwo('fx_alternator')).toBe(false);
    expect(oneVehRes.presentItems.has('fx_heavy_engine')).toBe(false);
    expect(oneVehRes.presentItems.has('fx_fixed_trim')).toBe(false);

    // With 2 identical vehicles -> mayHaveTwo('fx_alternator') flips true.
    const twoVehBounds = createWorldBounds();
    addVehicleToBounds(twoVehBounds, { blueprint: 'fx_service_car' }, 2);
    addItemToBounds(twoVehBounds, { type: 'fx_wrench', count: 1, origin: 'test' });
    const twoVehRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: twoVehBounds }));
    expect(twoVehRes.mayHaveTwo('fx_alternator')).toBe(true);
  });
});
