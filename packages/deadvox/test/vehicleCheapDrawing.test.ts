import type { Inventory } from '@skelly/engine/inventory';
import type { ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { Group, Matrix4, type Object3D } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { carriedAbout } from './parkedPoseSupport.ts';
import { scale } from './snapshotTestSupport.ts';
import { near, parkedFixture, registry } from './stowedKitSupport.ts';

/** Model copies as empty groups named for their model, so the drawing is read without any file loaded. */
const named = (name: string): Group => Object.assign(new Group(), { name });
const loaded = {
  version: 0,
  has: () => true,
  part: (id: string) => named(id),
  partLook: (look: { model: string }) => named(look.model),
} as unknown as ModelLibrary;

/** Every object a build draws, by name and place, so two drawings of one build can be told apart. */
const drawing = (build: Object3D): string[] => {
  const nodes: string[] = [];
  build.updateMatrixWorld(true);
  build.traverse((node) => {
    nodes.push(`${node.name} ${node.matrixWorld.elements.map((value) => value.toFixed(6)).join()}`);
  });
  return nodes;
};

/** A renderer of the fixture build over columns that `shows` picks by their lowest corner, in blocks. */
const revealing = (shows: (x: number) => boolean) => {
  const fixture = parkedFixture();
  const columns = { revealVersion: 0, shows };
  const rendered = new VehicleMeshes(registry, loaded, scale.blockSize, {
    reveal: {
      get revealVersion() {
        return columns.revealVersion;
      },
      isRevealed: (x) => columns.shows(x),
    },
  });
  const show = (next: (x: number) => boolean) => {
    columns.shows = next;
    columns.revealVersion += 1;
  };
  const inScene = () => rendered.group.children.includes(rendered.groupFor(fixture.id)!);
  return { ...fixture, rendered, show, inScene };
};

/** How a renderer that never hid anything draws `inventory`'s build `id`. */
const freshDrawing = (inventory: Inventory, id: number): string[] => {
  const fresh = new VehicleMeshes(registry, loaded, scale.blockSize);
  fresh.sync(inventory, 1e3);
  return drawing(fresh.groupFor(id)!);
};

const everywhere = () => true;
const nowhere = () => false;

describe('a build no column of which is shown', () => {
  it('comes back drawn as it is now, whatever changed while it was out of the scene', () => {
    const { inventory, id, vehicle, fitting, rendered, show, inScene } = revealing(everywhere);
    rendered.sync(inventory, 0);
    const before = drawing(rendered.groupFor(id)!);

    show(nowhere);
    rendered.sync(inventory, 1);
    expect(inScene(), 'hidden').toBe(false);

    // Kit taken, which changes an item in place and leaves the record; then a part off and a door open.
    const [{ item }] = fitting(near.id).item.pockets![0]! as [{ item: Parameters<Inventory['move']>[0] }];
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    rendered.sync(inventory, 2);
    show(everywhere);
    rendered.sync(inventory, 3);
    expect(drawing(rendered.groupFor(id)!), 'kit taken').toEqual(freshDrawing(inventory, id));

    show(nowhere);
    rendered.sync(inventory, 4);
    const build = vehicle();
    const wheel = build.fittings.findLast((each) => each.id.includes('wheel'))!;
    inventory.vehicles.replace(registry, id, { ...build, fittings: build.fittings.filter((each) => each !== wheel) });
    inventory.vehicles.setOpen(registry, id, near.id, true);
    rendered.sync(inventory, 5);
    show(everywhere);
    rendered.sync(inventory, 1e3);

    expect(inScene(), 'shown again').toBe(true);
    expect(drawing(rendered.groupFor(id)!), 'wheel off, door open').toEqual(freshDrawing(inventory, id));
    expect(drawing(rendered.groupFor(id)!)).not.toEqual(before);
    rendered.dispose();
  });

  it('is not projected again while it stands unchanged', () => {
    const { inventory, rendered } = revealing(nowhere);
    rendered.sync(inventory, 0);
    // A projection reads each fitting's item definition, and so does reading its kit or signing its drawing.
    const read = vi.spyOn(registry.items, 'get');
    try {
      rendered.sync(inventory, 1);
      inventory.version += 1;
      rendered.sync(inventory, 2);

      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      rendered.dispose();
    }
  });

  it('is drawn once it is carried or driven from there into a shown column', () => {
    // The fixture is parked by the world's origin; only columns far east of it show.
    const { inventory, id, rendered, inScene } = revealing((x) => x > 100);
    rendered.sync(inventory, 0);
    expect(rendered.group.children, 'parked out of sight').toHaveLength(0);
    const away = carriedAbout([0, 0, 0], { yaw: 0, by: [100, 0, 0] });

    inventory.vehicles.carry(id, { pose: away, moving: true });
    rendered.sync(inventory, 1);
    expect(inScene(), 'where the simulation drives it').toBe(true);

    inventory.vehicles.carry(id, undefined);
    rendered.sync(inventory, 2);
    expect(inScene(), 'parked again').toBe(false);

    rendered.carry(id, { body: new Matrix4().makeTranslation(100, 0, 0), parts: new Map() });
    rendered.sync(inventory, 3);
    expect(inScene(), 'where a mover draws it').toBe(true);
    rendered.dispose();
  });
});
