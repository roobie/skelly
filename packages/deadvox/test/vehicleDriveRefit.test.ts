import type { Registry } from '@skelly/engine/content';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { carModelOf } from '../src/debug/driveSpike/carModel.ts';
import { GROUND_BLOCK } from './driveSpikeSupport.ts';
import { capture, createRuntime, registry } from './snapshotTestSupport.ts';

const pile = { kind: 'pile' as const, pos: [0, GROUND_BLOCK + 1, 0] as [number, number, number] };

type Inventory = ReturnType<typeof createRuntime>['inventory'];

const drivenWheels = (content: Registry, inventory: Inventory, id: number) =>
  carModelOf(content, inventory.vehicles.get(id)!).wheels.filter(({ leg }) => leg !== undefined).length;

describe('refitting a drive part', () => {
  it('drives a wheel again once its stripped strut is fitted back', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const id = inventory.registerVehicle({
      placementKey: 'refit.hatchback',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const vehicle = () => inventory.vehicles.get(id)!;
    const driven = drivenWheels(registry, inventory, id);
    expect(driven).toBeGreaterThan(0);

    const strut = vehicle().fittings.find(
      (fitting) => fitting.drive !== undefined && fitting.item.type.includes('strut'),
    )!;
    // Everything that rests on the strut, nearest the strut last, so each part comes out before what holds it.
    const parts = [strut];
    for (const held of parts) {
      parts.push(...vehicle().fittings.filter(({ supportedBy }) => supportedBy.includes(held.id)));
    }
    parts.reverse();
    for (const fitted of parts) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      expect(inventory.vehicleTransfer({ ...request, kind: 'remove', output: pile })).toBeUndefined();
    }
    expect(drivenWheels(registry, inventory, id)).toBeLessThan(driven);

    for (const fitted of parts.toReversed()) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      expect(inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    }
    expect(drivenWheels(registry, inventory, id)).toBe(driven);
  });
});

/**
 * Content with a four-wheel-drive hatchback whose gearbox is a serviceable part that divides the drive: its front
 * struts take the `front` output. A plain gearbox of the same mount has no outputs to give them.
 */
const SPLIT_BOX = 'fixture_split_gearbox';
const PLAIN_BOX = 'fixture_plain_gearbox';
const fourWheelRegistry = (): Registry => {
  const Mount = 'fixture_gearbox';
  const gearbox = registry.items.get('hatchback_gearbox')!;
  const factory = registry.vehicleBlueprints.get('hatchback')!;
  return {
    ...registry,
    items: new Map(registry.items)
      .set(SPLIT_BOX, {
        ...gearbox,
        id: SPLIT_BOX,
        vehicle: { ...gearbox.vehicle!, mount: Mount, split: { front: 0.5, rear: 0.5 } },
      })
      .set(PLAIN_BOX, { ...gearbox, id: PLAIN_BOX, vehicle: { ...gearbox.vehicle!, mount: Mount } }),
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set('fixture_4wd', {
      ...factory,
      id: 'fixture_4wd',
      fittings: factory.fittings.map((fitting) => {
        if (fitting.id === 'gearbox') {
          // A root, so its site needs no part to provide it.
          const service = { mount: Mount, durationSimSeconds: simSeconds(1), qualities: {} };
          return { ...fitting, part: SPLIT_BOX, supportedBy: [], service };
        }
        return fitting.drive?.from === 'gearbox'
          ? { ...fitting, drive: { from: 'gearbox', output: 'front' } }
          : fitting;
      }),
    }),
  };
};

describe('swapping a part that divides the drive', () => {
  it('cuts the drive when the part is taken off and refuses a part that lacks the outputs its site feeds', () => {
    const content = fourWheelRegistry();
    const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
    const id = inventory.registerVehicle({
      placementKey: 'swap.4wd',
      blueprint: 'fixture_4wd',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const driven = drivenWheels(content, inventory, id);
    expect(driven).toBeGreaterThan(0);
    const box = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === 'gearbox')!;
    const placement = copyVehicleWorkPlacement(box);
    const transfer = (kind: 'install' | 'remove', itemUid: number) =>
      inventory.vehicleTransfer({
        kind,
        vehicleId: id,
        fittingId: box.id,
        itemUid,
        placement,
        ...(kind === 'remove' ? { output: pile } : {}),
      });

    expect(transfer('remove', box.item.uid)).toBeUndefined();
    expect(drivenWheels(content, inventory, id)).toBe(0);

    const plain = inventory.create(PLAIN_BOX);
    expect(inventory.add(plain, pile)).toBe(true);
    const doesNotFit = coreMessage(content, 'partDoesNotFit');
    expect(inventory.vehiclePlacementRefusal(id, { ...placement, id: box.id }, plain.uid)).toBe(doesNotFit);
    expect(transfer('install', plain.uid)).toBe(doesNotFit);
    expect(inventory.vehicles.get(id)!.fittings.some((fitting) => fitting.id === box.id)).toBe(false);
    expect(inventory.locate(plain)).toMatchObject({ kind: 'pile' });

    expect(transfer('install', box.item.uid)).toBeUndefined();
    expect(drivenWheels(content, inventory, id)).toBe(driven);
  });
});

describe('restoring a saved drive', () => {
  const saved = () => {
    const runtime = createRuntime();
    runtime.inventory.registerVehicle({
      placementKey: 'restore.hatchback',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    return structuredClone(capture(runtime));
  };
  /** Wires the saved build's front struts, site and fitting alike, by `drive`. */
  const rewired = (snapshot: SaveSnapshot, drive: (id: string) => { from: string; output?: string }) => {
    const { vehicle } = snapshot.world.vehicles.instances[0]!;
    for (const placement of [...vehicle.sites, ...vehicle.fittings]) {
      if (placement.id.startsWith('front_strut_')) {
        placement.drive = drive(placement.id);
      }
    }
  };

  it('refuses a save whose drive links run round a loop', () => {
    const looped = saved();
    rewired(looped, (id) => ({ from: id === 'front_strut_near' ? 'front_strut_far' : 'front_strut_near' }));
    expect(() => createRuntime(looped)).toThrow('Invalid vehicle drive');
  });

  it('refuses a save whose drive link names an output its part does not have', () => {
    const unsplit = saved();
    rewired(unsplit, () => ({ from: 'gearbox', output: 'front' }));
    expect(() => createRuntime(unsplit)).toThrow('Invalid vehicle drive');
  });

  it('refuses a save whose part is wired other than its site', () => {
    const miswired = saved();
    const { vehicle } = miswired.world.vehicles.instances[0]!;
    vehicle.fittings.find((fitting) => fitting.id === 'front_strut_near')!.drive = { from: 'engine' };
    expect(() => createRuntime(miswired)).toThrow('Invalid vehicle drive');
  });
});
