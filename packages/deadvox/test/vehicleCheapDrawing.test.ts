import type { Inventory } from '@skelly/engine/inventory';
import { applyItemStateLook, materialLook } from '@skelly/presentation/internal/render/itemStateLook.ts';
import type { ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { VehicleFinishes } from '@skelly/presentation/internal/render/vehicleFinishes.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { BoxGeometry, Group, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { carriedAbout } from './parkedPoseSupport.ts';
import { createRuntime, scale, registry as shipped } from './snapshotTestSupport.ts';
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

  it('is bounded where the simulation has it, though never drawn', () => {
    const { inventory, id, vehicle, rendered } = revealing(nowhere);
    rendered.sync(inventory, 0);
    const bounds = () => rendered.drawnBounds(id, vehicle(), [[0, 0, 0]])!.min;
    const parked = bounds();

    inventory.vehicles.carry(id, { pose: carriedAbout([0, 0, 0], { yaw: 0, by: [100, 0, 0] }), moving: false });

    expect(bounds()[0]).toBeCloseTo(parked[0] + 100);
    rendered.dispose();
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

/** A shipped build with a painted and an unpainted material in every part's model, and its sharing told apart. */
const paintedModels = () => {
  const paint = new MeshStandardMaterial();
  paint.userData = { paintable: 'paint', itemMaterialIndex: 0 };
  const glass = new MeshStandardMaterial();
  glass.userData = { itemMaterialIndex: 0 };
  const scene = new Group().add(new Mesh(new BoxGeometry(), paint), new Mesh(new BoxGeometry(), glass));
  return { has: () => true, part: () => scene.clone() } as never;
};

/** The materials build `id` draws with. */
const materialsOf = (rendered: VehicleMeshes, id: number): Set<Material> => {
  const materials = new Set<Material>();
  rendered.groupFor(id)!.traverse((node) => {
    if (node instanceof Mesh) {
      materials.add(node.material as Material);
    }
  });
  return materials;
};

/** Test-owned builds, one for each paint named, each the shipped hatchback with its bonnet painted so. */
const paintedBuilds = (paints: readonly string[]) => {
  const hatchback = shipped.vehicleBlueprints.get('hatchback')!;
  const [first] = [...shipped.finishes.values()];
  const coat = { amount: 1, roughness: 0.1, metallic: 0 };
  for (const [index, id] of ['fixture_coat_a', 'fixture_coat_b'].entries()) {
    const colour = [index, 0.5, 0.5] as [number, number, number];
    shipped.finishes.set(id, { ...first!, id, colour, finish: { ...first!.finish, clearcoat: coat } });
  }
  const { inventory } = createRuntime();
  const ids = paints.map((paint, index) => {
    const blueprint = `fixture_painted_${index}`;
    shipped.vehicleBlueprints.set(blueprint, {
      ...hatchback,
      id: blueprint,
      fittings: hatchback.fittings.map((fitting) =>
        fitting.id === 'bonnet' ? { ...fitting, finish: paint } : fitting,
      ),
    });
    return inventory.registerVehicle({
      placementKey: `cheap.${index}`,
      blueprint,
      origin: [index * 100, 11, 0],
      facing: 'n',
    });
  });
  return { inventory, ids };
};

describe('first drawings', () => {
  it('of many builds ready at once are spread over syncs', () => {
    const { inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a', 'fixture_coat_a']);
    // One part model heavy enough that a build of it is all a sync takes on.
    const bonnet = shipped.items.get(
      shipped.vehicleBlueprints.get('hatchback')!.fittings.find(({ id }) => id === 'bonnet')!.part,
    )!.model;
    const heavy = new Group().add(new Mesh(new BoxGeometry(1, 1, 1, 60, 60, 60), new MeshStandardMaterial()));
    const models = { has: () => true, part: (id: string) => (id === bonnet ? heavy.clone() : new Group()) } as never;
    const rendered = new VehicleMeshes(shipped, models, scale.blockSize);
    const drawn = () => ids.filter((id) => rendered.groupFor(id)).length;

    rendered.sync(inventory, 0);
    expect(drawn()).toBe(1);
    rendered.sync(inventory, 1);
    rendered.sync(inventory, 2);
    expect(drawn()).toBe(ids.length);
    rendered.dispose();
  });
});

describe('materials shared between builds', () => {
  it('are one copy for one look, which outlives either build and is freed with the last', () => {
    const { inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a']);
    const [one, two] = ids as [number, number];
    const rendered = new VehicleMeshes(shipped, paintedModels(), scale.blockSize);
    rendered.sync(inventory, 0);
    const materials = [...materialsOf(rendered, one)];
    expect([...materialsOf(rendered, two)], 'the same paint and glass').toEqual(materials);
    const freed = materials.map((material) => vi.spyOn(material, 'dispose'));

    inventory.vehicles.end(one);
    rendered.sync(inventory, 1);
    for (const spy of freed) {
      expect(spy, 'still drawn by the other').not.toHaveBeenCalled();
    }
    expect([...materialsOf(rendered, two)]).toEqual(materials);

    inventory.vehicles.end(two);
    rendered.sync(inventory, 2);
    for (const spy of freed) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('are never one copy for two paints', () => {
    const { inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_b']);
    const [one, two] = ids as [number, number];
    const rendered = new VehicleMeshes(shipped, paintedModels(), scale.blockSize);
    rendered.sync(inventory, 0);
    const other = materialsOf(rendered, two);
    const unshared = [...materialsOf(rendered, one)].filter((material) => !other.has(material));

    expect(unshared, "the first build's paint").toHaveLength(1);
    rendered.dispose();
  });

  it('are never one copy for a paint with its coat and without', () => {
    const { inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a']);
    const [one, two] = ids as [number, number];
    const finishes = new VehicleFinishes({ texture: new Texture(), update: () => undefined }, 0.25, {
      add: () => undefined,
    } as never);
    let columns = 0;
    const rendered = new VehicleMeshes(shipped, paintedModels(), scale.blockSize, {
      finishes,
      reveal: {
        get revealVersion() {
          return columns;
        },
        // The second build stands 100 blocks east, so it can be left drawn as it was while the first is redrawn.
        isRevealed: (x) => columns === 0 || x < 50,
      },
    });
    rendered.sync(inventory, 0);
    columns = 1;
    finishes.setEnabled(true);
    rendered.sync(inventory, 1);
    const plain = materialsOf(rendered, two);
    const coated = [...materialsOf(rendered, one)].filter((material) => !plain.has(material));

    expect(coated, 'the coated paint').toHaveLength(1);
    expect((coated[0] as MeshStandardMaterial & { clearcoat: number }).clearcoat).toBe(1);
    rendered.dispose();
  });

  it('are told apart by wear, and alike for the same wear', () => {
    const [model, wear] = [...shipped.models.values()]
      .flatMap((def) => {
        const presentation = def.itemPresentation;
        const bands = presentation && shipped.itemWear.get(presentation.wear)?.bands;
        const tints = bands?.map((band) => JSON.stringify(band.tints[presentation!.materials[0]!]));
        const worn = tints?.flatMap((tint, band) => (tint === undefined ? [] : [band])) ?? [];
        const other = worn.find((band) => tints![band] !== tints![worn[0]!]);
        return other === undefined ? [] : [[def, [worn[0]!, other]] as const];
      })
      .at(0)!;
    const library = new MeshStandardMaterial();
    library.userData = { itemMaterialIndex: 0 };
    const look = (band: number): string => {
      const mesh = new Mesh(new BoxGeometry(), library);
      applyItemStateLook(mesh, { model: model.id, state: { wear: band }, slots: [], hidden: [], key: '' }, shipped);
      return materialLook(mesh.material as Material);
    };

    expect(look(wear[0])).toBe(look(wear[0]));
    expect(look(wear[0])).not.toBe(look(wear[1]));
  });
});
