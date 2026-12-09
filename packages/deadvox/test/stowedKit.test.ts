import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { Inventory } from '@skelly/engine/inventory';
import { seatedPose } from '@skelly/engine/vehicles';
import { BLOCK_SIZE, type BlockEntity, type Vec3 } from '@skelly/engine/world';
import type { ItemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import type { ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { vehicleModel } from '@skelly/presentation/internal/render/workshopVehicle.ts';
import { Group, type Object3D, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { scale } from './snapshotTestSupport.ts';
import { far, kitModel, kitType, near, parkedFixture, registry, seat, slot, stowedRack } from './stowedKitSupport.ts';

/** Model copies as empty groups named for their model, so the drawing is read without any file loaded. */
const named = (name: string): Group => Object.assign(new Group(), { name });
const models = {
  version: 0,
  has: () => true,
  part: (id: string) => named(id),
  partLook: (look: ItemLook) => named(look.model),
} as unknown as ModelLibrary;

/** Rounded past arithmetic noise, so where two transforms meet compares equal. */
const rounded = (values: readonly number[]): number[] => values.map((value) => Math.round(value * 1e9) / 1e9 + 0);
const point = (object: Object3D, at: Readonly<Vec3>): number[] =>
  rounded(object.localToWorld(new Vector3(...at)).toArray());
const direction = (object: Object3D, along: Readonly<Vec3>): number[] =>
  rounded(
    object
      .localToWorld(new Vector3(...along))
      .sub(object.localToWorld(new Vector3()))
      .toArray(),
  );
const reversed = (values: readonly number[]): number[] => values.map((value) => -value + 0);
const objectsNamed = (root: Object3D, name: string): Object3D[] => {
  const found: Object3D[] = [];
  root.traverse((object) => {
    if (object.name === name) {
      found.push(object);
    }
  });
  return found;
};

/** The fixture parked, drawn, and a way to find what its rack fitting draws. */
const drawn = () => {
  const { inventory, id, fitting } = parkedFixture();
  const rendered = new VehicleMeshes(registry, models, scale.blockSize);
  /** The rack model and the kit drawn in a fitting's posing group, matrices current. */
  const posedOf = (fittingId: string) => {
    const group = rendered.groupFor(id)!;
    group.updateMatrixWorld(true);
    const index = inventory.vehicles.get(id)!.fittings.findIndex((each) => each.id === fittingId);
    const posed = group.children[index]!;
    return { rack: objectsNamed(posed, 'fixture_rack_model')[0]!, kit: objectsNamed(posed, kitModel) };
  };
  return { inventory, id, rendered, fitting, posedOf };
};

describe('stowed kit', () => {
  it('draws kit with its seat on its slot, and keeps it there as the part holding it swings open', () => {
    const { inventory, id, rendered, posedOf } = drawn();
    rendered.sync(inventory, 0);
    const seatedOn = () => {
      const { rack, kit } = posedOf(near.id);
      expect(kit).toHaveLength(1);
      const [item] = kit as [Object3D];
      expect(point(item, seat.frame.position), 'seat point').toEqual(point(rack, slot.frame.position));
      expect(direction(item, seat.frame.normal), 'seat normal').toEqual(reversed(direction(rack, slot.frame.normal)));
      expect(direction(item, seat.frame.up), 'seat up').toEqual(direction(rack, slot.frame.up));
      return point(item, seat.frame.position);
    };
    const shut = seatedOn();

    inventory.vehicles.setOpen(registry, id, near.id, true);
    rendered.sync(inventory, 0);
    rendered.sync(inventory, 1e3);

    expect(seatedOn()).not.toEqual(shut);
  });

  it('stops drawing kit once it is taken out of its slot', () => {
    const { inventory, rendered, fitting, posedOf } = drawn();
    rendered.sync(inventory, 0);
    expect(posedOf(near.id).kit).toHaveLength(1);

    const [{ item }] = fitting(near.id).item.pockets![0]! as [{ item: Parameters<Inventory['move']>[0] }];
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    rendered.sync(inventory, 0);

    expect(posedOf(near.id).kit).toEqual([]);
    expect(posedOf(far.id).kit).toHaveLength(1);
  });

  it('reads kit again once per inventory change, keeping a build whose kit is unchanged', () => {
    const { inventory, id, rendered, fitting } = drawn();
    const [{ item }] = fitting(near.id).item.pockets![0]! as [{ item: Parameters<Inventory['move']>[0] }];
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    rendered.sync(inventory, 0);
    const group = rendered.groupFor(id);

    // The inventory changes elsewhere: the kit is read again and found unchanged, then left alone until the next change.
    expect(inventory.move(item, { kind: 'hand', side: 'left' }).ok).toBe(true);
    rendered.sync(inventory, 0);
    expect(rendered.groupFor(id)).toBe(group);
    const signed = vi.spyOn(JSON, 'stringify');
    rendered.sync(inventory, 0);
    const reads = signed.mock.calls.length;
    signed.mockRestore();

    expect(reads).toBe(0);
  });

  it("seats a far twin's kit at the reflected slot point, turned half a turn about the vertical, never reflected", () => {
    const { inventory, rendered, posedOf } = drawn();
    rendered.sync(inventory, 0);
    const { rack: farRack, kit } = posedOf(far.id);
    const [item] = kit as [Object3D];
    expect(point(item, seat.frame.position), 'seat point').toEqual(point(farRack, slot.frame.position));
    expect(item.matrixWorld.determinant()).toBeGreaterThan(0);

    const pose = (mirror: boolean) =>
      seatedPose(registry, { owner: stowedRack.part, slot: slot.id, item: kitType, mirror });
    const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = pose(false).rotation;
    expect(rounded(pose(true).rotation)).toEqual(rounded([-r0, -r1, -r2, r3, r4, r5, -r6, -r7, -r8]));
    const [x, y, z] = slot.frame.position;
    expect(rounded(applyPose(pose(true), [...seat.frame.position]))).toEqual(rounded([-x, y, z]));
  });

  /** The fixture blueprint as a vehicle prop, drawn from `library`. */
  const propFrom = (library: ModelLibrary): Object3D => {
    const entity: BlockEntity = {
      uid: 1,
      type: 'fixture_prop',
      origin: [0, 0, 0],
      pos: [0, 0, 0],
      size: [8, 6, 12],
      facing: 'n',
      carried: false,
      searched: false,
      open: false,
    };
    const prop = vehicleModel(
      entity,
      { blueprint: 'fixture_kit', removed: [], solidFill: 0.5 },
      { blockSize: BLOCK_SIZE, content: { registry, models: library } },
    );
    prop.updateMatrixWorld(true);
    return prop;
  };

  it('draws a vehicle prop with its load-out seated at each slot', () => {
    const prop = propFrom(models);
    const racks = objectsNamed(prop, 'fixture_rack_model');
    expect(racks).toHaveLength(2);
    const seats = objectsNamed(prop, kitModel).map((item) => point(item, seat.frame.position));
    for (const drawnRack of racks) {
      expect(seats).toContainEqual(point(drawnRack, slot.frame.position));
    }
  });

  it('draws no prop kit while the part holding it has not loaded', () => {
    const unloadedRack = {
      ...models,
      part: (id: string) => (id === 'fixture_rack_model' ? undefined : named(id)),
    } as unknown as ModelLibrary;
    const prop = propFrom(unloadedRack);
    expect(objectsNamed(prop, 'fixture_rack_model')).toEqual([]);
    expect(objectsNamed(prop, kitModel)).toEqual([]);
  });
});
