import { type ContentSource, FIGURE_LIMBS, type FurnitureDef, validateContent } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { CorpseFigures, type RestingGround } from '@skelly/presentation/internal/render/corpseFigures.ts';
import type { ModelLibrary } from '@skelly/presentation/render';
import { Box3, type BufferGeometry, Mesh, type Object3D, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { baseRegistry } from './baseRegistry.ts';
import { buildFixtureRegistry, FIXTURE_MATERIAL } from './economyFixtures.ts';
import { loadFigureModels } from './figureModels.ts';

const base = baseRegistry();
const source = [...base.furniture.values()].find((row) => row.corpse)!;
const def: FurnitureDef = {
  ...source,
  id: 'fixture_corpse',
  corpse: { figure: source.corpse!.figure, worn: ['jacket', 'jeans'] },
};
const tuning = claimed(base.inventory, 'player')!;
const registry = {
  ...base,
  furniture: new Map(base.furniture).set(def.id, def),
  inventory: new Map(base.inventory).set(tuning.id, {
    ...tuning,
    deadBodies: { ...tuning.deadBodies, removeWhenEmpty: true },
  }),
};
const wornModels = def.corpse!.worn.flatMap((id) => registry.items.get(id)!.figureModels!.map((entry) => entry.model));
const models = {
  version: 1,
  ...(await loadFigureModels(registry, def.corpse!.figure, wornModels)),
} as unknown as ModelLibrary;
const BLOCK_SIZE = 0.5;
const furnish = () => {
  const inventory = new Inventory(registry);
  inventory.furnish({ type: def.id, pos: [10, 3, 20], size: def.size, facing: 'n' });
  return { inventory, record: [...inventory.deadBodies.values()][0]! };
};
const shownMeshes = (root: Object3D): Mesh[] => {
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverseVisible((object) => {
    if (object instanceof Mesh) {
      meshes.push(object);
    }
  });
  return meshes;
};
const vertexBounds = (meshes: readonly Mesh[]): Box3 => {
  const box = new Box3();
  const point = new Vector3();
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    for (let vertex = 0; vertex < position.count; vertex++) {
      box.expandByPoint(point.fromBufferAttribute(position, vertex).applyMatrix4(mesh.matrixWorld));
    }
  }
  return box;
};
/** The lowest drawn point among the vertices whose world x passes `where`, in metres. */
const lowestVertex = (meshes: readonly Mesh[], where: (x: number) => boolean): number => {
  let lowest = Number.POSITIVE_INFINITY;
  const point = new Vector3();
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    for (let vertex = 0; vertex < position.count; vertex++) {
      point.fromBufferAttribute(position, vertex).applyMatrix4(mesh.matrixWorld);
      if (where(point.x)) {
        lowest = Math.min(lowest, point.y);
      }
    }
  }
  return lowest;
};

/** Grass with its top in row 0 and a one-block bank on it where x < 0, whose slope falls along +x for `run` blocks. */
const bank = () => {
  const world = new World();
  const grass = registry.blockIds.get('grass')!;
  const run = registry.blocks[grass]!.rampLength!;
  for (let x = -2 * run; x < 3 * run; x++) {
    for (let z = -run; z < run; z++) {
      for (let y = -1; y <= (x < 0 ? 1 : 0); y++) {
        world.setBlock(x, y, z, grass);
      }
    }
  }
  const rampGround = new RampGround(world, registry.blocks);
  const ground: RestingGround = {
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    slopes: rampGround.restingSlopeAt,
    version: () => rampGround.restingVersion,
  };
  return { world, ground, run };
};

describe('dead human content', () => {
  it('refuses unknown garment references rather than omitting their silhouette', () => {
    const figure = registry.figures.get(def.corpse!.figure)!;
    const ids = new Set([figure.body.model, ...FIGURE_LIMBS.map((limb) => figure.limbs[limb].model)]);
    const sourceFile = (name: string) => baseSources.find(({ source: path }) => path.endsWith(name))!;
    const sources: ContentSource[] = [
      sourceFile('figures-player.json'),
      { source: 'fixture-models', data: { models: [...registry.models.values()].filter(({ id }) => ids.has(id)) } },
      {
        source: 'fixture-sounds',
        data: { sounds: Object.values(def.moveSounds!).map((id) => registry.sounds.get(id)!) },
      },
      {
        source: 'fixture-bodies',
        data: {
          furniture: [
            { ...def, material: FIXTURE_MATERIAL, corpse: { figure: figure.id, worn: ['fixture_missing_garment'] } },
          ],
        },
      },
    ];
    const { issues } = buildFixtureRegistry(sources);
    expect(issues.filter(({ source: path }) => path === 'fixture-bodies').map(({ path }) => path)).toEqual([
      'furniture[0].corpse.worn',
    ]);
  });
  it('refuses a corpse that is also drawn as a furniture shape', () => {
    expect(
      validateContent({
        source: 'fixture-body',
        data: { furniture: [{ ...def, shape: [{ position: [0, 0, 0], size: [1, 1, 1] }] }] },
      }),
    ).not.toEqual([]);
  });
});

describe('saved human drawing', () => {
  it('rebuilds looted garments and frees the old baked geometry', () => {
    const { inventory, record } = furnish();
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, models);
    corpses.sync(inventory);
    const old = corpses.group.children[0]!;
    const owned = shownMeshes(old).map((mesh) => mesh.geometry);
    expect(owned.length).toBeGreaterThan(0);
    const freed = new Set<BufferGeometry>();
    for (const geometry of owned) {
      geometry.addEventListener('dispose', () => freed.add(geometry));
    }
    inventory.markDeadBodySearched(record.id);
    const jacket = Object.values(record.worn).find((item) => item?.type === 'jacket')!;
    expect(inventory.move(jacket, { kind: 'hand', side: 'right' }).ok).toBe(true);
    corpses.sync(inventory);
    expect(corpses.group.children[0]).not.toBe(old);
    expect(owned.every((geometry) => freed.has(geometry))).toBe(true);
    expect(shownMeshes(corpses.group).length).toBeGreaterThan(0);
    corpses.dispose();
  });

  it('invalidates for its own late clothing models, not unrelated model loads', () => {
    let clothed = false;
    const loading = {
      version: 0,
      has: (id: string) => (clothed || !wornModels.includes(id)) && models.has(id),
      part: (id: string) => (clothed || !wornModels.includes(id) ? models.part(id) : undefined),
      partLook: (...args: Parameters<ModelLibrary['partLook']>) => (clothed ? models.partLook(...args) : undefined),
    } as unknown as ModelLibrary & { version: number };
    const { inventory, record } = furnish();
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, loading);
    corpses.sync(inventory);
    const [before] = corpses.group.children;
    loading.version += 1;
    corpses.sync(inventory);
    expect(corpses.group.children[0]).toBe(before);
    clothed = true;
    loading.version += 1;
    corpses.sync(inventory);
    expect(corpses.group.children[0]).not.toBe(before);
    expect(corpses.group.children[0]!.position.x).toBeCloseTo(record.body.pos[0] * BLOCK_SIZE, 6);
    corpses.dispose();
  });

  it('lies along the slope under it, and as on level ground once slopes are off', () => {
    const { world, ground, run } = bank();
    // The body runs along x, the bank's fall line, centred on the middle of its slope.
    const [length] = def.size;
    const inventory = new Inventory(registry);
    const pos = [run / 2 - length / 2, 1, 0] as [number, number, number];
    inventory.furnish({ type: def.id, pos, size: def.size, facing: 'e' });
    expect(inventory.authoredBodyAt(pos)).toBeDefined();
    const middle = (run / 2) * BLOCK_SIZE;
    /** How much higher the body's underside is at its uphill end (-x) than at its downhill end, in metres. */
    const fall = (corpses: CorpseFigures) => {
      corpses.sync(inventory);
      const quarter = (length / 4) * BLOCK_SIZE;
      const uphill = lowestVertex(shownMeshes(corpses.group), (x) => x < middle - quarter);
      const downhill = lowestVertex(shownMeshes(corpses.group), (x) => x > middle + quarter);
      return uphill - downhill;
    };
    const level = new CorpseFigures(BLOCK_SIZE, registry, models);
    const laid = new CorpseFigures(BLOCK_SIZE, registry, models, { ground });
    // The ends of each half's quarter are half the body apart; half the slope's rise over that tells laid from level.
    expect(fall(laid) - fall(level)).toBeGreaterThan(((length / 2 / run) * BLOCK_SIZE) / 2);
    world.ramps.set(false);
    expect(fall(laid)).toBe(fall(level));
    level.dispose();
    laid.dispose();
  });

  describe('placement', () => {
    /** Level ground that counts how often it is asked, with a support version the test moves. */
    const countedGround = () => {
      const state = { asked: 0, version: 0 };
      const ground: RestingGround = {
        isSolid: () => {
          state.asked += 1;
          return false;
        },
        slopes: () => undefined,
        version: () => state.version,
      };
      return { state, ground };
    };
    /** Syncs and returns how many times the ground was asked meanwhile. */
    const askedBy = (state: { asked: number }, sync: () => void): number => {
      const before = state.asked;
      sync();
      return state.asked - before;
    };

    it('samples no ground on a second sync with nothing changed, and again when the support version moves', () => {
      const { state, ground } = countedGround();
      const { inventory } = furnish();
      const corpses = new CorpseFigures(BLOCK_SIZE, registry, models, { ground });
      expect(askedBy(state, () => corpses.sync(inventory))).toBeGreaterThan(0);
      expect(askedBy(state, () => corpses.sync(inventory))).toBe(0);
      state.version += 1;
      expect(askedBy(state, () => corpses.sync(inventory))).toBeGreaterThan(0);
      corpses.dispose();
    });

    it('follows its body record when the position or facing is changed in place', () => {
      const { state, ground } = countedGround();
      // The drawing's own copy of a record, so the test moves a body the way a fall does without writing the inventory.
      const { record: owned } = furnish();
      const record = {
        ...owned,
        body: { ...owned.body, pos: [...owned.body.pos] as Vec3 },
        facing: [...owned.facing] as Vec3,
      };
      const inventory = { deadBodies: new Map([[record.id, record]]) } as unknown as Inventory;
      const corpses = new CorpseFigures(BLOCK_SIZE, registry, models, { ground });
      corpses.sync(inventory);
      const placed = corpses.group.children[0]!;
      const { x } = placed.position;
      const { y: yaw } = placed.rotation;
      record.body.pos[0] += 1;
      expect(askedBy(state, () => corpses.sync(inventory))).toBeGreaterThan(0);
      expect(placed.position.x).toBeCloseTo(x + BLOCK_SIZE, 6);
      record.facing[0] = -record.facing[0];
      record.facing[2] = -record.facing[2];
      corpses.sync(inventory);
      expect(placed.rotation.y).not.toBeCloseTo(yaw, 6);
      corpses.dispose();
    });

    it('places a corpse rebuilt for new worn items though no placement input changed', () => {
      const { state, ground } = countedGround();
      const { inventory, record } = furnish();
      const corpses = new CorpseFigures(BLOCK_SIZE, registry, models, { ground });
      corpses.sync(inventory);
      const old = corpses.group.children[0]!;
      inventory.markDeadBodySearched(record.id);
      const jacket = Object.values(record.worn).find((item) => item?.type === 'jacket')!;
      expect(inventory.move(jacket, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(askedBy(state, () => corpses.sync(inventory))).toBeGreaterThan(0);
      const rebuilt = corpses.group.children[0]!;
      expect(rebuilt).not.toBe(old);
      expect(rebuilt.position.x).toBeCloseTo(record.body.pos[0] * BLOCK_SIZE, 6);
      corpses.dispose();
    });
  });

  it('reload draws prone at engine feet, and an emptied owner removes its drawing', () => {
    const { inventory, record } = furnish();
    const restored = Inventory.restoreState(registry, inventory.snapshotState());
    const owned = restored.deadBodies.get(record.id)!;
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, models);
    corpses.sync(restored);
    const bounds = vertexBounds(shownMeshes(corpses.group));
    expect(bounds.isEmpty()).toBe(false);
    expect(bounds.min.y).toBeCloseTo(owned.body.pos[1] * BLOCK_SIZE, 6);
    const size = bounds.getSize(new Vector3());
    expect(size.y).toBeLessThan(Math.max(size.x, size.z) / 2);
    restored.markDeadBodySearched(owned.id);
    for (const item of Object.values(owned.worn)) {
      if (item) {
        expect(restored.move(item, { kind: 'pile', pos: [...owned.body.pos] }).ok).toBe(true);
      }
    }
    restored.purgeEmptyDeadBodies();
    expect(restored.deadBodies.has(owned.id)).toBe(false);
    corpses.sync(restored);
    expect(corpses.group.children).toEqual([]);
    corpses.dispose();
  });
});
