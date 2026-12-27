import { buildRegistry, modelPresentationAssetIssues } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { CONSUMABLE_SLOT } from '@skelly/engine/internal/core/consumable.ts';
import { itemPresentationIssues } from '@skelly/engine/internal/core/itemPresentation.ts';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import {
  chargeShare,
  Inventory,
  ItemFactory,
  LIGHT_MOUNT_SLOT,
  supplyShare,
  toggleLight,
} from '@skelly/engine/inventory';
import { compositionKey, type ItemLook, itemLook, partMarks } from '@skelly/presentation/internal/render/itemLook.ts';
import { ItemPictures } from '@skelly/presentation/internal/render/itemPictures.ts';
import {
  applyItemStateLook,
  disposeItemState,
  disposeItemStateMaterials,
  fittedStateGroup,
} from '@skelly/presentation/internal/render/itemStateLook.ts';
import { ItemThrows } from '@skelly/presentation/internal/render/itemThrows.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import { frameWearHeight, partWear, WEAR_ATTRIBUTE } from '@skelly/presentation/internal/render/partWear.ts';
import { retainedSurfaces } from '@skelly/presentation/internal/render/retainedSurfaces.ts';
import { type ModelLibrary, PileMeshes } from '@skelly/presentation/render';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D, ShaderLib } from 'three';
import { expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { presentationFlight } from './itemFlightFixture.ts';

const fixture = () => {
  const light = { radius: 2, seenFrom: 4, color: '#ffcc88', intensity: 1 };
  const vessel = {
    capacityMicrolitres: 100,
    accepts: ['liquid'],
    initialContents: { kind: 'filled', liquid: 'liquid', volumeMicrolitres: 100 },
  };
  const base = {
    name: 'fixture',
    category: 'misc',
    workInProgress: false,
    weight: 1,
    size: [1, 1],
  };
  const presentation = { materials: ['metal', 'cloth'], wear: 'wear', supply: { kind: 'none' } };
  const fill = {
    ...presentation,
    supply: {
      kind: 'fill',
      piece: 'fill',
      axis: 'y',
      bands: [
        { from: 0, scale: 0.2 },
        { from: 0.5, scale: 1 },
      ],
    },
  };
  const result = buildRegistry([
    {
      source: 'state-fixture',
      data: {
        itemWear: [
          {
            id: 'wear',
            bands: [
              { from: 0, tints: { metal: { color: '#ff0000', mix: 0.8 }, cloth: { color: '#ffffff', mix: 0.8 } } },
              { from: 0.5, tints: { metal: { color: '#ff0000', mix: 0 }, cloth: { color: '#ffffff', mix: 0 } } },
            ],
          },
        ],
        liquids: [{ id: 'liquid', name: 'liquid', densityGramsPerMillilitre: 1 }],
        models: [
          { id: 'plain', file: 'assets/models/plain.glb', itemPresentation: presentation },
          { id: 'filled', file: 'assets/models/filled.glb', itemPresentation: fill },
          {
            id: 'lit',
            file: 'assets/models/lit.glb',
            itemPresentation: fill,
            emissiveMaterial: 'surface',
            anchors: { flame: [0, 1, 0] },
          },
        ],
        items: [
          { ...base, id: 'plain', model: 'plain' },
          { ...base, id: 'battery', model: 'plain', consumable: { capacity: 100 } },
          { ...base, id: 'canister', model: 'plain', consumable: { capacity: 100 } },
          {
            ...base,
            id: 'tool',
            model: 'plain',
            tool: { qualities: {} },
            consumableSlot: { accepts: ['canister'], swapSimSeconds: 1, drainPerGameHour: 1 },
          },
          {
            ...base,
            id: 'powered',
            model: 'plain',
            light,
            consumableSlot: { accepts: ['battery'], comesWith: 'battery', swapSimSeconds: 1, drainPerGameHour: 1 },
          },
          { ...base, id: 'igniter', model: 'filled', igniter: { capacity: 100, perIgnition: 1 } },
          { ...base, id: 'vessel', model: 'filled', vessel },
          {
            ...base,
            id: 'liquid_light',
            model: 'lit',
            vessel,
            light: {
              ...light,
              emissive: 1,
              liquidFuel: { accepts: ['liquid'], microlitresPerGameSecond: 1 },
              burning: {
                ignition: 'firestarter',
                douse: true,
                sprint: 'stay',
                stow: 'stay',
                drop: 'stay',
                relight: true,
              },
              flame: { heightMetres: 0.3, radiusMetres: 0.1 },
            },
          },
          { ...base, id: 'burn', model: 'plain', light: { ...light, burnTimeGameHours: 2 } },
        ].map((item) => ({ ...item, name: item.id })),
      },
    },
  ]);
  if (result.issues.length > 0) {
    throw new Error(JSON.stringify(result.issues));
  }
  const factory = new ItemFactory();
  return {
    registry: result.registry,
    create: (type: string, condition = 1) => factory.create(result.registry, type, 1, { condition }),
  };
};

const sceneFactory = () => {
  const shared = new MeshStandardMaterial({ color: '#808080' });
  shared.name = 'surface';
  shared.userData.itemMaterialIndex = 0;
  const fabric = shared.clone();
  fabric.userData.itemMaterialIndex = 1;
  const model = (look: ItemLook): Object3D => {
    const root = new Group();
    const frame = new Group();
    root.add(frame);
    frame.add(new Mesh(new BoxGeometry(), shared));
    const fill = new Mesh(new BoxGeometry(0.5, 1, 0.5), fabric);
    fill.name = 'fill';
    frame.add(fill);
    for (const slot of look.slots) {
      const part = new Group();
      part.name = fittedStateGroup(slot.slot);
      part.add(new Mesh(new BoxGeometry(), shared));
      frame.add(part);
    }
    return root;
  };
  return { shared, models: { version: 1, has: () => true, groundLook: model } as unknown as ModelLibrary };
};
const firstMaterial = (root: Object3D): MeshStandardMaterial => {
  let found: MeshStandardMaterial | undefined;
  root.traverse((object) => {
    if (!found && object instanceof Mesh) {
      found = object.material as MeshStandardMaterial;
    }
  });
  if (!found) {
    throw new Error('Fixture model has no surface');
  }
  return found;
};

it.each(['wear', 'fill'] as const)(
  'bounds %s variants by content bands and changes the selected surface in their direction',
  (state) => {
    const { registry, create } = fixture();
    const make = (share: number) => {
      const item = create(state === 'wear' ? 'plain' : 'igniter', state === 'wear' ? share : 1);
      if (state === 'fill') {
        item.charges = share * 100;
      }
      return itemLook(registry, item)!;
    };
    const low = make(0.2);
    const inside = make(0.3);
    const high = make(0.8);
    expect(low.key).toBe(inside.key);
    expect(low.key).not.toBe(high.key);
    const { models, shared } = sceneFactory();
    const lowModel = models.groundLook(low)!;
    const highModel = models.groundLook(high)!;
    applyItemStateLook(lowModel, low, registry);
    applyItemStateLook(highModel, high, registry);
    if (state === 'wear') {
      expect(firstMaterial(lowModel).color.r).toBeGreaterThan(firstMaterial(highModel).color.r);
      expect(firstMaterial(lowModel).color.g).toBeLessThan(firstMaterial(highModel).color.g);
      expect(firstMaterial(lowModel.getObjectByName('fill')!).color.g).toBeGreaterThan(
        firstMaterial(highModel.getObjectByName('fill')!).color.g,
      );
    } else {
      expect(lowModel.getObjectByName('fill')!.scale.y).toBeLessThan(highModel.getObjectByName('fill')!.scale.y);
    }
    expect(shared.color.r).toBe(shared.color.g);
    disposeItemStateMaterials(lowModel);
    disposeItemStateMaterials(highModel);
  },
);

it('resolves every supply capability without conflating absent supplies, empty vessels or never-lit clocks', () => {
  const { registry, create } = fixture();
  for (const type of ['battery', 'powered', 'canister', 'tool', 'igniter', 'vessel', 'liquid_light', 'burn']) {
    const item = create(type);
    if (type === 'tool') {
      item.slots = { [CONSUMABLE_SLOT]: create('canister') };
    }
    expect(supplyShare(registry, item)).toEqual({ kind: 'share', share: 1 });
    if (type === 'burn') {
      item.burnRemainingGameSeconds = registry.items.get(type)!.light!.burnTimeGameHours! / 2;
    } else if (type === 'vessel' || type === 'liquid_light') {
      item.liquidContents = { kind: 'empty' };
    } else if (type === 'powered' || type === 'tool') {
      item.slots!.consumable!.charges = 0;
    } else {
      item.charges = 0;
    }
    const value = supplyShare(registry, item);
    expect(value?.kind).toBe('share');
    expect(value?.kind === 'share' && value.share).toBeLessThan(1);
  }
  const powered = create('powered');
  powered.slots!.consumable!.charges = 0;
  const emptyKey = itemLook(registry, powered)!.key;
  powered.slots = {};
  expect(chargeShare(registry, powered)).toBeUndefined();
  expect(supplyShare(registry, powered)).toEqual({ kind: 'absent' });
  expect(itemLook(registry, powered)!.key).not.toBe(emptyKey);
  expect(supplyShare(registry, create('plain'))).toBeUndefined();
});

it('keeps battery level text-only while activation changes the still cache within one band', () => {
  const { registry, create } = fixture();
  const battery = create('battery');
  const full = itemLook(registry, battery)!.key;
  battery.charges = 0;
  expect(itemLook(registry, battery)!.key).toBe(full);
  const { models } = sceneFactory();
  const paint = vi.fn(() => 'still');
  const pictures = new ItemPictures(registry, models, 4, { painter: { paint, view: vi.fn(), dispose: vi.fn() } });
  const item = create('powered');
  const off = itemLook(registry, item)!.key;
  pictures.picture(item);
  expect(toggleLight(registry, item)).toBeUndefined();
  expect(itemLook(registry, item)!.key).not.toBe(off);
  pictures.picture(item);
  pictures.picture(item);
  expect(paint).toHaveBeenCalledTimes(2);
  pictures.dispose();
});

it('shows a vehicle part by marks and ordinary kit sharing its model by tint', () => {
  const base = baseRegistry();
  const part = [...base.items.values()].find((def) => def.vehicle)!;
  const kit = { ...part, id: 'fixture_kit', vehicle: undefined };
  const registry = { ...base, items: new Map([...base.items, [kit.id, kit]]) };
  const factory = new ItemFactory();
  const look = (type: string) => itemLook(registry, factory.create(registry, type, 1, { condition: 0.2 }))!;
  expect(look(part.id).state?.marks).toBeDefined();
  expect(look(part.id).state?.wear).toBeUndefined();
  expect(look(kit.id).state?.marks).toBeUndefined();
  expect(look(kit.id).state?.wear).toBeDefined();
});

it('keeps a part’s marks in place as its band follows its condition, and lays them differently on other parts', () => {
  const registry = baseRegistry();
  const type = [...registry.items.values()].find((def) => def.vehicle)!.id;
  const inventory = new Inventory(registry);
  const [first, ...others] = Array.from({ length: 8 }, () => inventory.create(type));
  expect(inventory.add(first!, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const marks = () => partMarks(registry, first!)!;
  const pristine = marks();
  expect(inventory.changeCondition(first!.uid, -0.9)).toBe(true);
  expect(marks().offsets).toEqual(pristine.offsets);
  expect(marks().band).toBeLessThan(pristine.band);
  const laid = new Set([first!, ...others].map((item) => String(partMarks(registry, item)!.offsets)));
  expect(laid.size).toBeGreaterThan(1);
});

it('shares the undecorated mesh across states but not across what is fitted', () => {
  const base = baseRegistry();
  const parentDef = [...base.items.values()].find((def) => def.firearm && def.twoHanded && def.lightMountSite)!;
  const childDef = [...base.items.values()].find((def) => def.lightMount?.kind === parentDef.lightMountSite!.kind)!;
  const inventory = new Inventory(base);
  const parent = inventory.create(parentDef.id);
  const bare = itemLook(base, parent)!;
  inventory.fitSlot(parent, LIGHT_MOUNT_SLOT, inventory.create(childDef.id));
  const fitted = itemLook(base, parent)!;
  parent.condition = 0.2;
  const worn = itemLook(base, parent)!;
  expect(worn.key).not.toBe(fitted.key);
  expect(compositionKey(worn)).toBe(compositionKey(fitted));
  expect(compositionKey(fitted)).not.toBe(compositionKey(bare));
});

it('keys fitted child wear independently and applies it only inside the named child group', () => {
  const base = baseRegistry();
  const parentDef = [...base.items.values()].find((def) => def.firearm && def.twoHanded && def.lightMountSite)!;
  const childDef = [...base.items.values()].find((def) => def.lightMount?.kind === parentDef.lightMountSite!.kind)!;
  const own = fixture().registry;
  const registry = { ...base, models: new Map(base.models), itemWear: new Map([...base.itemWear, ...own.itemWear]) };
  for (const def of [parentDef, childDef]) {
    const model = registry.models.get(def.model!)!;
    registry.models.set(model.id, {
      ...model,
      itemPresentation: {
        materials: model.itemPresentation!.materials.map(() => 'metal'),
        wear: 'wear',
        supply: { kind: 'none' },
      },
    });
  }
  const inventory = new Inventory(registry);
  const parent = inventory.create(parentDef.id);
  const child = inventory.create(childDef.id, 1, 0.2);
  inventory.fitSlot(parent, LIGHT_MOUNT_SLOT, child);
  expect(inventory.add(parent, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const low = itemLook(registry, parent)!;
  const before = snapshotItem(parent);
  const { models, shared } = sceneFactory();
  const model = models.groundLook(low)!;
  applyItemStateLook(model, low, registry);
  const part = model.getObjectByName(fittedStateGroup(LIGHT_MOUNT_SLOT))!;
  expect(firstMaterial(part).color.g).toBeLessThan(firstMaterial(model).color.g);
  expect(firstMaterial(model).color).toEqual(shared.color);
  expect(snapshotItem(parent)).toEqual(before);
  expect(inventory.changeCondition(child.uid, 0.6)).toBe(true);
  const high = itemLook(registry, parent)!;
  expect(high.state).toEqual(low.state);
  expect(high.key).not.toBe(low.key);
  disposeItemStateMaterials(model);
});

it('gives the viewer and actual pile path the same instance tint, fill and authored flame without changing inventory', () => {
  const { registry: own, create } = fixture();
  const base = baseRegistry();
  const registry = {
    ...base,
    items: new Map([...base.items, ...own.items]),
    models: new Map([...base.models, ...own.models]),
    itemWear: new Map([...base.itemWear, ...own.itemWear]),
    liquids: new Map([...base.liquids, ...own.liquids]),
  };
  const inv = new Inventory(registry);
  const item = create('liquid_light', 0.2);
  item.liquidContents = { kind: 'filled', liquid: 'liquid', volumeMicrolitres: 20 };
  expect(toggleLight(registry, item)).toBeUndefined();
  expect(inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const before = inv.snapshotState();
  const { models } = sceneFactory();
  const piles = new PileMeshes(1, models);
  piles.sync(inv);
  const world = piles.drawnModel(item.uid)!;
  expect(world).toBeDefined();
  const pictures = new ItemPictures(registry, models, 2, {
    painter: { paint: vi.fn(), view: vi.fn(), dispose: vi.fn() },
  });
  const viewer = pictures.model(item)!;
  expect(firstMaterial(viewer).color).toEqual(firstMaterial(world).color);
  expect(firstMaterial(viewer).emissive).toEqual(firstMaterial(world).emissive);
  expect(viewer.getObjectByName('fill')!.scale).toEqual(world.getObjectByName('fill')!.scale);
  const flames = (root: Object3D) => {
    const found: Object3D[] = [];
    root.traverse((part) => {
      if (part.name.endsWith('light-flame')) {
        found.push(part);
      }
    });
    return found;
  };
  expect(flames(viewer)).toHaveLength(1);
  expect(flames(world)).toHaveLength(1);
  expect(flames(viewer)[0]!.scale).toEqual(flames(world)[0]!.scale);
  pictures.disposeModel(viewer);
  pictures.dispose();
  piles.dispose();
  expect(inv.snapshotState()).toEqual(before);
});

it('disposes still-owned material copies even when painting throws, without disposing library materials', () => {
  const { registry, create } = fixture();
  const { models, shared } = sceneFactory();
  const sharedDispose = vi.spyOn(shared, 'dispose');
  let dispose: ReturnType<typeof vi.spyOn> | undefined;
  const pictures = new ItemPictures(registry, models, 2, {
    painter: {
      paint: (model) => {
        dispose = vi.spyOn(firstMaterial(model), 'dispose');
        throw new Error('paint failed');
      },
      view: vi.fn(),
      dispose: vi.fn(),
    },
  });
  expect(() => pictures.picture(create('plain', 0.2))).toThrow('paint failed');
  expect(dispose).toHaveBeenCalledOnce();
  expect(sharedDispose).not.toHaveBeenCalled();
  pictures.dispose();
});

it('releases the copies a failed dressing made before they were attached, never the library’s', () => {
  const { registry, create } = fixture();
  const { shared } = sceneFactory();
  const unclassified = shared.clone();
  unclassified.userData.itemMaterialIndex = 5;
  const root = new Group().add(new Mesh(new BoxGeometry(), [shared, unclassified]));
  const released = vi.spyOn(MeshStandardMaterial.prototype, 'dispose');
  try {
    expect(() => applyItemStateLook(root, itemLook(registry, create('plain', 0.2))!, registry)).toThrow();
    expect(released).toHaveBeenCalledOnce();
    expect(released.mock.contexts).not.toContain(shared);
    expect(released.mock.contexts).not.toContain(unclassified);
  } finally {
    released.mockRestore();
  }
});

it('releases what a flight dressed when it lands, keeping the library’s', () => {
  const { registry: own, create } = fixture();
  const base = baseRegistry();
  const registry = {
    ...base,
    items: new Map([...base.items, ...own.items]),
    models: new Map([...base.models, ...own.models]),
    itemWear: new Map([...base.itemWear, ...own.itemWear]),
  };
  const inventory = new Inventory(registry);
  const item = create('plain', 0.2);
  expect(inventory.add(item, { kind: 'pile', pos: [2, 0, 0] })).toBe(true);
  const { models, shared } = sceneFactory();
  const libraryReleased = vi.spyOn(shared, 'dispose');
  const throws = new ItemThrows(registry, models, 1);
  throws.spawn({ origin: [0, 1, 0], item, flight: presentationFlight }, inventory);
  const released = vi.spyOn(firstMaterial(throws.drawn(item.uid)!), 'dispose');
  throws.update(presentationFlight.durationSimSeconds, inventory);
  expect(throws.activeCount).toBe(0);
  expect(released).toHaveBeenCalledOnce();
  expect(libraryReleased).not.toHaveBeenCalled();
  throws.dispose();
  expect(released).toHaveBeenCalledOnce();
});

/** The state fixture with a recipe of its own for each of the two surfaces its model draws. */
const markedFixture = (paintedChip = 0.05) => {
  const own = fixture().registry;
  const pigment = { color: '#808080', mix: 0.5 };
  const recipe = {
    chipMetres: 0.05,
    patchMetres: 0.2,
    lowBias: 0.5,
    rim: pigment,
    core: pigment,
    floor: pigment,
    roughness: 0.5,
    metalness: 0.5,
    coat: 0.5,
  };
  const wear = {
    ...own.itemWear.get('wear')!,
    recipes: { painted: { ...recipe, chipMetres: paintedChip }, cloth: { ...recipe, chipMetres: 0.1 } },
    strengths: [200, 0],
  };
  const plain = own.models.get('plain')!;
  const registry = {
    ...own,
    itemWear: new Map([['wear', wear]]),
    models: new Map([
      ['plain', { ...plain, itemPresentation: { ...plain.itemPresentation!, recipes: ['painted', 'cloth'] } }],
    ]),
  };
  const look: ItemLook = {
    model: 'plain',
    state: { marks: { offsets: [12, 200], band: 0 } },
    slots: [],
    hidden: [],
    key: '',
  };
  return { registry, look };
};
const meshesOf = (root: Object3D): Mesh[] => {
  const found: Mesh[] = [];
  root.traverse((object) => {
    if (object instanceof Mesh) {
      found.push(object);
    }
  });
  return found;
};
/** The uniforms one dressed surface compiles with, and the key three files its program under. */
const compiled = (mesh: Mesh) => {
  const material = mesh.material as MeshStandardMaterial;
  const patches = new MaterialPatches();
  patches.add(partWear);
  patches.apply(mesh);
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: ShaderLib.standard.vertexShader,
    fragmentShader: ShaderLib.standard.fragmentShader,
  };
  material.onBeforeCompile(shader as never, undefined as never);
  return { uniforms: shader.uniforms, program: material.customProgramCacheKey() };
};

it('gives each marked surface its own copy of the mesh to carry the field, released once, the library’s untouched', () => {
  const { registry, look } = markedFixture();
  const { models } = sceneFactory();
  const root = models.groundLook(look)!;
  const library = meshesOf(root).map((mesh) => mesh.geometry);
  applyItemStateLook(root, look, registry);
  const released = meshesOf(root).map((mesh, index) => {
    expect(mesh.geometry).not.toBe(library[index]);
    expect(library[index]!.getAttribute(WEAR_ATTRIBUTE)).toBeUndefined();
    const field = mesh.geometry.getAttribute(WEAR_ATTRIBUTE);
    expect(field.count).toBe(mesh.geometry.getAttribute('position').count);
    expect([field.getX(0), field.getY(0), field.getZ(0)].map((value) => Math.round(value * 255))).toEqual([
      12, 200, 200,
    ]);
    return vi.spyOn(mesh.geometry, 'dispose');
  });
  const kept = library.map((geometry) => vi.spyOn(geometry, 'dispose'));
  expect(released).toHaveLength(2);
  disposeItemState(root);
  disposeItemState(root);
  for (const spy of released) {
    expect(spy).toHaveBeenCalledOnce();
  }
  for (const spy of kept) {
    expect(spy).not.toHaveBeenCalled();
  }
});

it('ranks each mesh by its own height where two draw one geometry, on a copy of the model too', () => {
  const { registry, look } = markedFixture();
  const { shared } = sceneFactory();
  const geometry = new BoxGeometry();
  const model = new Group().add(new Mesh(geometry, shared), new Mesh(geometry, shared));
  model.children[1]!.position.y = 2;
  frameWearHeight(model);
  const root = model.clone();
  applyItemStateLook(root, look, registry);
  const [foot, top] = meshesOf(root).map((mesh) => {
    const field = mesh.geometry.getAttribute(WEAR_ATTRIBUTE);
    return Math.max(...Array.from({ length: field.count }, (_, vertex) => field.getW(vertex)));
  });
  expect(top).toBeGreaterThan(foot!);
});

it('draws every recipe with one program and each surface with its own recipe’s numbers', () => {
  const dress = (paintedChip: number) => {
    const { registry, look } = markedFixture(paintedChip);
    const root = sceneFactory().models.groundLook(look)!;
    applyItemStateLook(root, look, registry);
    return meshesOf(root).map(compiled);
  };
  const [painted, cloth] = dress(0.05);
  const [repainted, unchanged] = dress(0.3);
  expect(cloth!.program).toBe(painted!.program);
  expect(repainted!.uniforms.wearRecipe!.value).not.toEqual(painted!.uniforms.wearRecipe!.value);
  expect(unchanged!.uniforms).toEqual(cloth!.uniforms);
  expect(cloth!.uniforms.wearRecipe!.value).not.toEqual(painted!.uniforms.wearRecipe!.value);
});

it('draws a painter’s marked surfaces with one retained material per look, giving each model back as it was', () => {
  const { registry, look } = markedFixture();
  const { models } = sceneFactory();
  const dressed = () => {
    const root = models.groundLook(look)!;
    applyItemStateLook(root, look, registry);
    return root;
  };
  const retained = retainedSurfaces();
  const [first, second] = [dressed(), dressed()];
  const own = meshesOf(first).map((mesh) => mesh.material as MeshStandardMaterial);
  let drawn: unknown[] = [];
  retained.draw(first, () => {
    drawn = meshesOf(first).map((mesh) => mesh.material);
  });
  const released = drawn.map((material) => vi.spyOn(material as MeshStandardMaterial, 'dispose'));
  expect(drawn).not.toContain(own[0]);
  expect(meshesOf(first).map((mesh) => mesh.material)).toEqual(own);
  const theirs = meshesOf(second).map((mesh) => mesh.material);
  expect(() =>
    retained.draw(second, () => {
      expect(meshesOf(second).map((mesh) => mesh.material)).toEqual(drawn);
      throw new Error('paint failed');
    }),
  ).toThrow('paint failed');
  expect(meshesOf(second).map((mesh) => mesh.material)).toEqual(theirs);
  disposeItemState(first);
  for (const spy of released) {
    expect(spy, 'kept past its model').not.toHaveBeenCalled();
  }
  retained.dispose();
  for (const spy of released) {
    expect(spy).toHaveBeenCalledOnce();
  }
  disposeItemState(second);
});

it('rejects marks that are missing, leave a surface uncovered or grow as a part gets better', () => {
  const { registry: own } = fixture();
  const base = baseRegistry();
  const bandCount = claimed(base.inventory, 'player')!.conditionBands.length;
  const pigment = { color: '#808080', mix: 0.5 };
  const recipe = {
    chipMetres: 0.05,
    patchMetres: 0.2,
    lowBias: 0.5,
    rim: pigment,
    core: pigment,
    floor: pigment,
    roughness: 0.5,
    metalness: 0.5,
    coat: 0.5,
  };
  const strengths = Array.from({ length: bandCount }, (_, band) => (bandCount - 1 - band) * 10);
  const wear = { ...own.itemWear.get('wear')!, recipes: { painted: recipe }, strengths };
  const plain = own.models.get('plain')!;
  const issues = (look: typeof wear, recipes: string[]) =>
    itemPresentationIssues({
      ...own,
      inventory: base.inventory,
      itemWear: new Map([['wear', look]]),
      models: new Map([['plain', { ...plain, itemPresentation: { ...plain.itemPresentation!, recipes } }]]),
    });
  expect(issues(wear, ['painted', 'painted'])).toEqual([]);
  expect(issues(wear, ['painted'])).not.toEqual([]);
  expect(issues(wear, ['painted', 'absent'])).not.toEqual([]);
  expect(issues({ ...wear, strengths: strengths.toReversed() }, ['painted', 'painted'])).not.toEqual([]);
  expect(issues({ ...wear, strengths: strengths.slice(1) }, ['painted', 'painted'])).not.toEqual([]);
  // A surface drawn without a glTF material is a slot of its own.
  const asset = { materials: [{}], meshes: [{ primitives: [{ material: 0 }, {}] }] };
  const assetIssues = (recipes: string[]) =>
    modelPresentationAssetIssues({ ...plain, itemPresentation: { ...plain.itemPresentation!, recipes } }, asset);
  expect(assetIssues(['painted', 'painted'])).toEqual([]);
  expect(assetIssues(['painted'])).not.toEqual([]);
});

it('rejects untagged asset materials, missing fill pieces and missing material-class tints', () => {
  const { registry } = fixture();
  const model = registry.models.get('filled')!;
  expect(modelPresentationAssetIssues(model, { materials: [{}, {}], nodes: [{ name: 'fill' }] })).toEqual([]);
  expect(modelPresentationAssetIssues(model, { materials: [{}], nodes: [{ name: 'fill' }] })).not.toEqual([]);
  expect(modelPresentationAssetIssues(model, { materials: [{}, {}], nodes: [] })).not.toEqual([]);
  expect(
    modelPresentationAssetIssues(
      { ...model, emissiveMaterial: 'missing' },
      { materials: [{}, {}], nodes: [{ name: 'fill' }] },
    ),
  ).not.toEqual([]);
  expect(modelPresentationAssetIssues({ ...model, itemPresentation: undefined }, { materials: [{}] })).not.toEqual([]);
  registry.models.set(model.id, { ...model, itemPresentation: { ...model.itemPresentation!, materials: ['missing'] } });
  expect(itemPresentationIssues(registry)).not.toEqual([]);
});
