import type { Registry } from '@skelly/engine/content';
import { Inventory } from '@skelly/engine/inventory';
import { blockingBoxes, projectVehicleParts } from '@skelly/engine/vehicles';
import { CHUNK, type Vec3 } from '@skelly/engine/world';
import { applyItemStateLook, materialLook } from '@skelly/presentation/internal/render/itemStateLook.ts';
import { indexModelMaterials, type ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { VehicleFinishes } from '@skelly/presentation/internal/render/vehicleFinishes.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import {
  Box3,
  BoxGeometry,
  Group,
  type Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Texture,
  Vector3,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { carriedAbout } from './parkedPoseSupport.ts';
import { scale, registry as shipped } from './snapshotTestSupport.ts';
import { far, kitType, near, parkedFixture, registry } from './stowedKitSupport.ts';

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

/** The box round what the fixture build draws where it is parked, in world metres. */
const reachOf = ({ id, vehicle }: ReturnType<typeof parkedFixture>): Box3 => {
  const reach = new Box3();
  for (const { min, max } of projectVehicleParts(registry, id, vehicle(), scale.blockSize).flatMap(blockingBoxes)) {
    reach.expandByPoint(new Vector3(...min)).expandByPoint(new Vector3(...max));
  }
  return reach;
};

/** The fixture's two racks and nothing else, so the kit stowed in them reaches well past what they reach bare. */
const racks = {
  ...registry,
  vehicleBlueprints: new Map(registry.vehicleBlueprints).set('fixture_racks', {
    ...registry.vehicleBlueprints.get('fixture_kit')!,
    id: 'fixture_racks',
    fittings: registry.vehicleBlueprints
      .get('fixture_kit')!
      .fittings.filter(({ id }) => id === near.id || id === far.id)
      .map((fitting) => ({ ...fitting, supportedBy: [] })),
  }),
};
const parkedRacks = (origin?: Vec3) => parkedFixture('fixture_racks', origin, racks);

/** A renderer of a fixture build over columns that `shows` picks by their lowest corner, in blocks. */
const revealing = (shows: (x: number, z: number) => boolean, fixture = parkedFixture()) => {
  const columns = { revealVersion: 0, shows };
  const rendered = new VehicleMeshes(registry, loaded, scale.blockSize, {
    reveal: {
      get revealVersion() {
        return columns.revealVersion;
      },
      isRevealed: (x, z) => columns.shows(x, z),
    },
  });
  const show = (next: typeof shows) => {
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

    // Kit taken, which changes an item in place; then a part off and a door open.
    const [{ item }] = fitting(near.id).item.pockets![0]! as [{ item: Parameters<Inventory['move']>[0] }];
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    rendered.sync(inventory, 2);
    show(everywhere);
    rendered.sync(inventory, 3);
    expect(drawing(rendered.groupFor(id)!), 'kit taken').toEqual(freshDrawing(inventory, id));

    show(nowhere);
    rendered.sync(inventory, 4);
    const build = vehicle();
    const gone = build.fittings.findLast((each) => each.id !== near.id && registry.items.get(each.item.type)?.model)!;
    inventory.vehicles.replace(registry, id, { ...build, fittings: build.fittings.filter((each) => each !== gone) });
    inventory.vehicles.setOpen(registry, id, near.id, true);
    rendered.sync(inventory, 5);
    show(everywhere);
    rendered.sync(inventory, 1e3);

    expect(inScene(), 'shown again').toBe(true);
    expect(drawing(rendered.groupFor(id)!), 'part off, door open').toEqual(freshDrawing(inventory, id));
    expect(drawing(rendered.groupFor(id)!)).not.toEqual(before);
    rendered.dispose();
  });

  it('is shown or left out by the kit stowed in it now, which no new record tells of', () => {
    const takeKit = (from: ReturnType<typeof parkedFixture>) =>
      [near.id, far.id].map((rack, index) => {
        const item = from.kitIn(rack);
        expect(from.inventory.move(item, { kind: 'hand', side: index === 0 ? 'right' : 'left' }).ok).toBe(true);
        return item;
      });
    const stowedReach = reachOf(parkedRacks()).max.z / scale.blockSize;
    const bare = parkedRacks();
    takeKit(bare);
    // Stood so that a column edge falls inside what only the kit reaches.
    const edge = CHUNK * 10;
    const shift = Math.ceil(edge - stowedReach);
    expect(reachOf(bare).max.z / scale.blockSize + shift, 'the racks alone stop short of the edge').toBeLessThan(edge);
    const fixture = parkedRacks([3, 7, -2 + shift]);
    const { inventory, fitting, rendered, inScene } = revealing((_x, z) => z >= edge, fixture);

    rendered.sync(inventory, 0);
    expect(inScene(), 'the kit reaches into the shown column').toBe(true);

    const kit = takeKit(fixture);
    rendered.sync(inventory, 1);
    expect(inScene(), 'taken out').toBe(false);

    for (const [index, rack] of [near.id, far.id].entries()) {
      expect(inventory.move(kit[index]!, { kind: 'pocket', owner: fitting(rack).item, pocket: 0 }).ok).toBe(true);
    }
    rendered.sync(inventory, 2);
    expect(inScene(), 'stowed again').toBe(true);
    rendered.dispose();
  });

  it('is not projected again while it stands unchanged', () => {
    const { inventory, rendered } = revealing(nowhere);
    const loose = inventory.create(kitType);
    expect(inventory.add(loose, { kind: 'hand', side: 'right' })).toBe(true);
    rendered.sync(inventory, 0);
    // A projection reads each fitting's item definition, and so does reading its kit or signing its drawing.
    const read = vi.spyOn(registry.items, 'get');
    try {
      rendered.sync(inventory, 1);
      const before = inventory.version;
      expect(inventory.move(loose, { kind: 'hand', side: 'left' }).ok).toBe(true);
      expect(inventory.version).not.toBe(before);
      read.mockClear();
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

/** Test-owned builds, one for each paint named, each a shipped car with every part painted so. */
const paintedBuilds = (paints: readonly string[]) => {
  const car = shipped.vehicleBlueprints.get('hatchback')!;
  const [first] = [...shipped.finishes.values()];
  const coat = { amount: 1, roughness: 0.1, metallic: 0 };
  const content = {
    ...shipped,
    finishes: new Map(shipped.finishes),
    vehicleBlueprints: new Map(shipped.vehicleBlueprints),
  };
  for (const [index, id] of ['fixture_coat_a', 'fixture_coat_b'].entries()) {
    const colour = [index, 0.5, 0.5] as [number, number, number];
    content.finishes.set(id, { ...first!, id, colour, finish: { ...first!.finish, clearcoat: coat } });
  }
  const inventory = new Inventory(content);
  const ids = paints.map((paint, index) => {
    const blueprint = `fixture_painted_${index}`;
    content.vehicleBlueprints.set(blueprint, {
      ...car,
      id: blueprint,
      fittings: car.fittings.map((fitting) => ({ ...fitting, finish: paint })),
    });
    return inventory.registerVehicle({
      placementKey: `cheap.${index}`,
      blueprint,
      origin: [index * 100, 11, 0],
      facing: 'n',
    });
  });
  return { content, inventory, ids };
};

/** Models of which one of `content`'s first build's is heavy enough that a build drawing it is all a sync takes on. */
const heavyModels = (content: Registry, inventory: Inventory, id: number) => {
  const [heavyId] = inventory.vehicles
    .get(id)!
    .fittings.flatMap(({ item }) => content.items.get(item.type)?.model ?? []);
  const heavy = new Group().add(new Mesh(new BoxGeometry(1, 1, 1, 60, 60, 60), new MeshStandardMaterial()));
  return { has: () => true, part: (model: string) => (model === heavyId ? heavy.clone() : new Group()) } as never;
};

describe('first drawings', () => {
  it('of many builds ready at once are spread over syncs', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a', 'fixture_coat_a']);
    const rendered = new VehicleMeshes(content, heavyModels(content, inventory, ids[0]!), scale.blockSize);
    const drawn = () => ids.filter((id) => rendered.groupFor(id)).length;

    rendered.sync(inventory, 0);
    expect(drawn()).toBe(1);
    rendered.sync(inventory, 1);
    rendered.sync(inventory, 2);
    expect(drawn()).toBe(ids.length);
    rendered.dispose();
  });

  it('are not held back by a build drawn before that is drawn again', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a']);
    const [one, two] = ids as [number, number];
    const rendered = new VehicleMeshes(content, heavyModels(content, inventory, one), scale.blockSize);
    rendered.sync(inventory, 0);
    const before = rendered.groupFor(one);
    const build = inventory.vehicles.get(one)!;
    const [x, y, z] = build.origin;
    inventory.vehicles.replace(content, one, { ...build, origin: [x + 1, y, z] });

    rendered.sync(inventory, 1);

    expect(rendered.groupFor(one), 'drawn again').not.toBe(before);
    expect(rendered.groupFor(two), 'and the newcomer in the same sync').toBeDefined();
    rendered.dispose();
  });
});

describe('a drawing that fails half way', () => {
  it('leaves the drawing before it, and holds no material', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a']);
    const [id] = ids as [number];
    const fine = new Group().add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    // A material only the failing drawing takes, ahead of a mesh no anchor can be worked out for.
    const source = new MeshStandardMaterial();
    const freed = vi.fn();
    vi.spyOn(source, 'clone').mockImplementation(() => {
      const copy = new MeshStandardMaterial();
      copy.addEventListener('dispose', freed);
      return copy as never;
    });
    const unanchorable = new BoxGeometry();
    unanchorable.deleteAttribute('normal');
    const broken = new Group().add(new Mesh(new BoxGeometry(), source), new Mesh(unanchorable, source));
    let scene = fine;
    const rendered = new VehicleMeshes(
      content,
      { has: () => true, part: () => scene.clone() } as never,
      scale.blockSize,
    );
    rendered.sync(inventory, 0);
    const before = rendered.groupFor(id)!;
    const build = inventory.vehicles.get(id)!;
    const [x, y, z] = build.origin;
    inventory.vehicles.replace(content, id, { ...build, origin: [x + 1, y, z] });
    scene = broken;

    expect(() => rendered.sync(inventory, 1)).toThrow();

    expect(rendered.group.children).toEqual([before]);
    expect(rendered.groupFor(id)).toBe(before);
    expect(freed, 'the copy it took').toHaveBeenCalledTimes(1);
    rendered.dispose();
  });
});

describe('materials shared between builds', () => {
  it('are one copy for one look, which outlives either build and is freed once, with the last', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a']);
    const [one, two] = ids as [number, number];
    const rendered = new VehicleMeshes(content, paintedModels(), scale.blockSize);
    rendered.sync(inventory, 0);
    const materials = [...materialsOf(rendered, one)];
    const sameCopies = () => {
      const other = materialsOf(rendered, two);
      return other.size === materials.length && materials.every((material) => other.has(material));
    };
    expect(materials.length).toBeGreaterThan(0);
    expect(sameCopies(), 'the same paint and glass').toBe(true);
    const freed = materials.map((material) => vi.spyOn(material, 'dispose'));

    inventory.vehicles.end(one);
    rendered.sync(inventory, 1);
    for (const spy of freed) {
      expect(spy, 'still drawn by the other').not.toHaveBeenCalled();
    }
    expect(sameCopies()).toBe(true);

    inventory.vehicles.end(two);
    rendered.sync(inventory, 2);
    for (const spy of freed) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('are never one copy for two materials that a loaded file marks as one look', () => {
    const claims = [0, 1].map(() => {
      const material = new MeshStandardMaterial();
      // What a file's own material extras leave in the user data.
      material.userData = { stateLook: 'claimed' };
      return material;
    });
    const scene = new Group().add(...claims.map((material) => new Mesh(new BoxGeometry(), material)));

    indexModelMaterials({ scene, parser: { associations: new Map(), json: {} } } as never);

    expect(materialLook(claims[0]!)).not.toBe(materialLook(claims[1]!));
  });

  it('are never one copy for two paints', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_b']);
    const [one, two] = ids as [number, number];
    const rendered = new VehicleMeshes(content, paintedModels(), scale.blockSize);
    rendered.sync(inventory, 0);
    const other = materialsOf(rendered, two);
    const unshared = [...materialsOf(rendered, one)].filter((material) => !other.has(material));

    expect(unshared, "the first build's paint").toHaveLength(1);
    rendered.dispose();
  });

  it('are never one copy for a paint with its coat and without', () => {
    const { content, inventory, ids } = paintedBuilds(['fixture_coat_a', 'fixture_coat_a']);
    const [one, two] = ids as [number, number];
    const finishes = new VehicleFinishes({ texture: new Texture(), update: () => undefined }, 0.25, {
      add: () => undefined,
    } as never);
    let columns = 0;
    const rendered = new VehicleMeshes(content, paintedModels(), scale.blockSize, {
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
