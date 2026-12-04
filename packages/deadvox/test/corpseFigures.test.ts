import { type ContentSource, FIGURE_LIMBS, type FurnitureDef, validateContent } from '@skelly/engine/content';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import { Inventory } from '@skelly/engine/inventory';
import { reachTuning } from '@skelly/engine/sim';
import { CarriedPiece } from '@skelly/presentation/internal/render/carriedPiece.ts';
import { CorpseFigures, type RestingGround } from '@skelly/presentation/internal/render/corpseFigures.ts';
import type { ModelLibrary } from '@skelly/presentation/render';
import { Box3, type BufferGeometry, Mesh, type Object3D, Quaternion, Vector3 } from 'three';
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
const registry = { ...base, furniture: new Map(base.furniture).set(def.id, def) };
const wornModels = ['jacket', 'jeans'].flatMap((id) =>
  registry.items.get(id)!.figureModels!.map((entry) => entry.model),
);
const models = {
  version: 1,
  ...(await loadFigureModels(registry, def.corpse!.figure, wornModels)),
} as unknown as ModelLibrary;
const BLOCK_SIZE = 0.5;
const furnish = () => {
  const inventory = new Inventory(registry);
  const entity = inventory.furnish({ type: def.id, pos: [10, 3, 20], size: def.size, facing: 'n' })!;
  return { inventory, entity };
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
  it('refuses unknown garment references instead of silently omitting their silhouette', () => {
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
            {
              ...def,
              material: FIXTURE_MATERIAL,
              corpse: { figure: figure.id, worn: ['fixture_missing_garment'] },
            },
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

describe('dead human bodies', () => {
  it('draws owned garments in posed and carried figures, restoring covered base regions after looting', () => {
    const { inventory, entity } = furnish();
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, models);
    const dressed = corpses.figure(entity, def);
    const jacket = Object.values(entity.worn!).find((item) => item?.type === 'jacket')!;
    const { slot } = registry.items.get(jacket.type)!.wearable!;
    expect(dressed.getObjectByName(`worn-${slot}`)).toBeDefined();
    const covered = registry.items.get(jacket.type)!.figureModels!.flatMap((entry) => entry.covers ?? []);
    expect(covered.length).toBeGreaterThan(0);
    const torso = dressed.getObjectByName('figure-body')!;
    const baseRegions = (root: Object3D) => {
      const regions: Object3D[] = [];
      root.traverse((node) => {
        if (covered.includes(node.userData.part)) {
          regions.push(node);
        }
      });
      return regions;
    };
    expect(baseRegions(torso).length).toBeGreaterThan(0);
    expect(baseRegions(torso).every((node) => !node.visible)).toBe(true);
    corpses.sync(inventory.entities);
    const oldGeometry = shownMeshes(corpses.group).map((mesh) => mesh.geometry);
    expect(oldGeometry.length).toBeGreaterThan(0);
    const freed = new Set<BufferGeometry>();
    for (const geometry of oldGeometry) {
      geometry.addEventListener('dispose', () => freed.add(geometry));
    }
    inventory.entities.markSearched(entity);
    expect(inventory.move(jacket, { kind: 'hand', side: 'right' }).ok).toBe(true);
    corpses.sync(inventory.entities);
    expect(oldGeometry.every((geometry) => freed.has(geometry))).toBe(true);
    const undressed = corpses.figure(entity, def);
    expect(undressed.getObjectByName(`worn-${slot}`)).toBeUndefined();
    const restoredRegions = baseRegions(undressed.getObjectByName('figure-body')!);
    expect(restoredRegions.length).toBeGreaterThan(0);
    expect(restoredRegions.every((node) => node.visible)).toBe(true);
    // A turned body uses the same owned garment groups rather than a second presentation path.
    inventory.move(jacket, { kind: 'pile', pos: [0, 0, 0] });
    inventory.entities.lift(entity);
    inventory.entities.orient(entity, { facing: 'e', tip: 'back' });
    const carried = corpses.figure(entity, def);
    const jeans = Object.values(entity.worn!).find((item) => item?.type === 'jeans')!;
    expect(carried.getObjectByName(`worn-${registry.items.get(jeans.type)!.wearable!.slot}`)).toBeDefined();
    corpses.dispose();
  });

  it('rebuilds a lying body when its own clothes load, and not when any other model does', () => {
    let clothed = false;
    const loading = {
      version: 0,
      has: (id: string) => (clothed || !wornModels.includes(id)) && models.has(id),
      part: (id: string) => (clothed || !wornModels.includes(id) ? models.part(id) : undefined),
      partLook: (...args: Parameters<ModelLibrary['partLook']>) => (clothed ? models.partLook(...args) : undefined),
    } as unknown as ModelLibrary & { version: number };
    const { inventory } = furnish();
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, loading);
    const body = () => {
      corpses.sync(inventory.entities);
      return corpses.group.children[0];
    };
    const undressed = body();
    loading.version += 1;

    expect(body(), 'another model loaded').toBe(undressed);

    clothed = true;
    loading.version += 1;

    expect(body(), 'its clothes loaded').not.toBe(undressed);
    corpses.dispose();
  });

  it('shows a carried dressed body once late models arrive', () => {
    let loaded = false;
    const loading = {
      has: (id: string) => loaded && models.has(id),
      part: (id: string) => (loaded ? models.part(id) : undefined),
      partLook: (...args: Parameters<ModelLibrary['partLook']>) => (loaded ? models.partLook(...args) : undefined),
    } as unknown as ModelLibrary;
    const { inventory, entity } = furnish();
    inventory.entities.lift(entity);
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, loading);
    const tuning = reachTuning(registry).furnitureMove.carriedView;
    const carried = new CarriedPiece(inventory.entities, (e, d) => corpses.figure(e, d), tuning, {
      of: (e, d) => corpses.modelsOf(e, d),
      has: (id) => loading.has(id),
    });
    const size = () => {
      carried.update(0, new Quaternion(), BLOCK_SIZE);
      return vertexBounds(shownMeshes(carried.group)).getSize(new Vector3());
    };
    expect(size().length()).toBe(0);
    loaded = true;
    expect(size().length()).toBeGreaterThan(0);
    expect(Math.max(...size().toArray())).toBeLessThanOrEqual(tuning.sizeMetres);
  });

  it('lies along the slope under it, and as on level ground once slopes are off', () => {
    const { world, ground, run } = bank();
    // The body runs along x, the bank's fall line, centred on the middle of its slope.
    const [length] = def.size;
    const inventory = new Inventory(registry);
    expect(
      inventory.furnish({ type: def.id, pos: [run / 2 - length / 2, 1, 0], size: def.size, facing: 'n' }),
    ).toBeDefined();
    const middle = (run / 2) * BLOCK_SIZE;
    /** How much higher the body's underside is at its uphill end (-x) than at its downhill end, in metres. */
    const fall = (corpses: CorpseFigures) => {
      corpses.sync(inventory.entities);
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

  it('bakes the same dressed vertices as the posed figure and frees geometry when removed', () => {
    const { inventory, entity } = furnish();
    const corpses = new CorpseFigures(BLOCK_SIZE, registry, models);
    for (const pos of [
      [10, 3, 20],
      [14, 5, 17],
    ] as const) {
      inventory.entities.slide(entity, pos);
      corpses.sync(inventory.entities);
      const want = vertexBounds(shownMeshes(corpses.figure(entity, def)));
      const got = vertexBounds(shownMeshes(corpses.group));
      expect(got.isEmpty()).toBe(false);
      for (const corner of ['min', 'max'] as const) {
        for (const axis of ['x', 'y', 'z'] as const) {
          expect(got[corner][axis]).toBeCloseTo(want[corner][axis], 5);
        }
      }
      expect(got.min.y).toBeCloseTo(pos[1] * BLOCK_SIZE, 6);
      const size = got.getSize(new Vector3());
      expect(size.y).toBeLessThan(Math.max(size.x, size.z) / 2);
      expect(got.min.x).toBeGreaterThanOrEqual(pos[0] * BLOCK_SIZE);
      expect(got.max.x).toBeLessThanOrEqual((pos[0] + entity.size[0]) * BLOCK_SIZE);
      expect(got.min.z).toBeGreaterThanOrEqual(pos[2] * BLOCK_SIZE);
      expect(got.max.z).toBeLessThanOrEqual((pos[2] + entity.size[2]) * BLOCK_SIZE);
    }
    const owned = shownMeshes(corpses.group).map((mesh) => mesh.geometry);
    const freed = new Set<BufferGeometry>();
    for (const geometry of owned) {
      geometry.addEventListener('dispose', () => freed.add(geometry));
    }
    inventory.entities.destroy(entity);
    corpses.sync(inventory.entities);
    expect(owned.every((geometry) => freed.has(geometry))).toBe(true);
  });
});
