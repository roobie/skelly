import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { livePartBoxes, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { VehicleParts } from '@skelly/engine/vehicles';
import type { ModelBox } from '@skelly/thing-core/schema';
import { expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const S = 0.5;
const EVERYWHERE: ModelBox = { min: [-1e4, -1e4, -1e4], max: [1e4, 1e4, 1e4] };

const boundsOf = (boxes: readonly ModelBox[]): ModelBox => ({
  min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as Vec3,
  max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as Vec3,
});

const meets = (a: ModelBox, b: ModelBox): boolean =>
  a.min.every((value, axis) => value <= b.max[axis]!) && a.max.every((value, axis) => value >= b.min[axis]!);

/** A build beside the origin, the one each trigger acts on, and one far off that no trigger touches. */
const fixture = () => {
  const registry = baseRegistry();
  const inventory = new Inventory(registry);
  const { vehicles } = inventory;
  const register = (placementKey: string, origin: Vec3) =>
    inventory.registerVehicle({ blueprint: 'hatchback', placementKey, origin, facing: 'n' });
  const near = register('parts.near', [0, 0, 0]);
  const far = register('parts.far', [400, 0, 0]);
  const opening = vehicles
    .get(near)!
    .fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening !== undefined)!;
  return { registry, inventory, vehicles, register, near, far, opening };
};
type Fixture = ReturnType<typeof fixture>;

/**
 * A build with what each change needs: a door that carries another part, so that part moves while staying the same
 * fitting, and kit stowed in a slot. It is found by those properties, so no shipped build is named.
 */
const changing = (registry: ReturnType<typeof baseRegistry>) => {
  const opens = (part: string) => registry.items.get(part)?.vehicle?.opening !== undefined;
  const [blueprint, door] = [...registry.vehicleBlueprints.values()].flatMap(({ id, fittings }) => {
    const found = fittings.find(
      (fitting) =>
        opens(fitting.part) &&
        fittings.some(({ supportedBy }) => supportedBy.length === 1 && supportedBy[0] === fitting.id),
    );
    const inTheOpen = fittings.some(({ stowed, behind }) => stowed && behind === undefined);
    return found && inTheOpen ? [[id, found.id] as const] : [];
  })[0]!;
  const inventory = new Inventory(registry);
  const { vehicles } = inventory;
  const id = inventory.registerVehicle({ blueprint, placementKey: 'parts.changing', origin: [0, 0, 0], facing: 'n' });
  const vehicle = () => vehicles.get(id)!;
  const changes: readonly (() => void)[] = [
    () => vehicles.setOpen(registry, id, door, true),
    () => {
      const { fittings } = vehicle();
      const leaf = fittings.find(
        (fitting) => !(fitting.item.pockets || fittings.some(({ supportedBy }) => supportedBy.includes(fitting.id))),
      );
      vehicles.replace(registry, id, { ...vehicle(), fittings: fittings.filter((fitting) => fitting !== leaf) });
    },
    () => {
      const kit = vehicle()
        .fittings.filter(({ behind }) => behind === undefined)
        .flatMap(({ item }) => item.pockets?.flat() ?? [])[0]!.item;
      expect(inventory.move(kit, { kind: 'pile', pos: [-3, 0, 0] }).ok, 'the kit is taken out in place').toBe(true);
    },
    () => vehicles.carry(id, { pose: { ...IDENTITY_POSE, translation: [0, 0, 40] }, moving: true }),
  ];
  const read = () => {
    const parts = VehicleParts.of(registry, vehicles, S);
    return {
      boxes: parts.boxesOf(id),
      hulls: parts.hullsOf(id),
      shape: [...livePartBoxes(registry, vehicle(), new Map())],
    };
  };
  return { changes, read };
};

it('gives a reader the build as it now is once a door opens, a part comes off, kit is restowed and it is carried', () => {
  const registry = baseRegistry();
  const warm = changing(registry);
  let before = warm.read();
  for (const [at, change] of warm.changes.entries()) {
    change();
    // Another of the same build, changed alike and never read until now, so nothing can have been kept for it.
    const cold = changing(registry);
    for (const earlier of cold.changes.slice(0, at + 1)) {
      earlier();
    }
    const now = warm.read();
    expect(now, `after change ${at}`).toEqual(cold.read());
    expect(now, `change ${at} shows`).not.toEqual(before);
    before = now;
  }
});

it.each<{ trigger: string; act: (f: Fixture) => number }>([
  {
    trigger: 'a part swings open',
    act: ({ registry, vehicles, near, opening }) => {
      vehicles.setOpen(registry, near, opening.id, true);
      return near;
    },
  },
  {
    trigger: 'a carried build moves',
    act: ({ vehicles, near }) => {
      vehicles.carry(near, { pose: { ...IDENTITY_POSE, translation: [0, 0, 40] }, moving: true });
      return near;
    },
  },
  { trigger: 'a build is added', act: ({ register }) => register('parts.added', [0, 0, 60]) },
  {
    trigger: 'a build is retired',
    act: ({ vehicles, near }) => {
      vehicles.end(near);
      return near;
    },
  },
])('re-projects only the build $trigger changes, and files it where it now is', ({ act }) => {
  const f = fixture();
  const parts = VehicleParts.of(f.registry, f.vehicles, S);
  parts.near(EVERYWHERE.min, EVERYWHERE.max);
  const before = new Map([...f.vehicles.records].map(([id]) => [id, parts.partsOf(id)]));

  const touched = act(f);
  const ids = [...new Set([...before.keys(), touched])];
  const get = vi.spyOn(f.vehicles, 'get');
  const cached = new Map(ids.map((id) => [id, parts.partsOf(id)]));
  const filed = (box: ModelBox) => parts.near(box.min, box.max);
  const askedFor = get.mock.calls.map(([id]) => id);
  get.mockRestore();

  expect(askedFor, 'the touched build is projected again').toContain(touched);
  expect(askedFor, 'the untouched build is not projected again').not.toContain(f.far);
  const live = new Set([...f.vehicles.records].map(([id]) => id));
  const fresh = (id: number) => (live.has(id) ? projectBuild(f.registry, f.vehicles, S, id) : []);
  expect(fresh(touched), 'the trigger changed what the build projects').not.toEqual(before.get(touched) ?? []);
  for (const id of ids) {
    expect(cached.get(id), `build ${id} as it stands now`).toEqual(fresh(id));
    const now = fresh(id).flatMap((part) => part.boxes);
    for (const box of [before.get(id) ?? [], fresh(id)]
      .filter((list) => list.length > 0)
      .map((list) => boundsOf(list.flatMap((part) => part.boxes)))) {
      expect(filed(box).includes(id), `build ${id} near ${JSON.stringify(box)}`).toBe(
        now.length > 0 && meets(boundsOf(now), box),
      );
    }
  }
});
