import { buildRegistry } from '@skelly/engine/content';
import { bashBlock } from '@skelly/engine/internal/core/blockDamage.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { decodeSave } from '@skelly/engine/save';
import {
  CHUNK,
  Chunk,
  createTerrainEvaluator,
  makeScale,
  type TerrainPlan,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { blockMaterialFixture, fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const cell: Vec3 = [2, 3, 2];
const stampCell: Vec3 = [4, 5, 4];
const structureCell: Vec3 = [6, 5, 6];
const fixtureData = () => ({
  ...blockMaterialFixture('fixture_rubble'),
  blockMaterials: [
    {
      ...fixtureBlockMaterial('fixture_rubble'),
      breakable: true,
      rubble: [{ item: 'fixture_rubble_yield', count: 1 }],
    },
  ],
  items: [
    {
      id: 'fixture_rubble_yield',
      name: 'Fixture rubble yield',
      category: 'material',
      weight: 1,
      size: [1, 1],
      workInProgress: false,
    },
  ],
  blocks: [
    {
      id: 'fixture_wall',
      name: 'Wall',
      material: 'fixture_material',
      color: '#888888',
      solid: true,
      drops: { default: 'fixture_blow' },
    },
    {
      id: 'fixture_rubble',
      name: 'Rubble',
      material: 'fixture_material',
      color: '#777777',
      solid: true,
      drops: { default: 'fixture_blow' },
    },
  ],
});
const fixture = (world = new World()) => {
  const data = fixtureData();
  const built = buildRegistry([{ source: 'fixture.json', data }]);
  if (built.issues.length > 0) {
    throw new Error(JSON.stringify(built.issues));
  }
  const { registry } = built;
  const wall = registry.blockIds.get('fixture_wall')!;
  const rubble = registry.blockIds.get('fixture_rubble')!;
  const scale = makeScale(0.5);
  const terrain: TerrainPlan = {
    seed: 5,
    scale,
    blocks: { grass: wall, dirt: wall, rock: wall, sand: wall, water: wall },
    shape: {
      minHeightMetres: 0,
      maxHeightMetres: 0,
      beachBelowMetres: 0,
      dirtDepthMetres: 1,
      featureSizeMetres: 1,
      octaves: 1,
    },
    structures: [{ min: structureCell, max: structureCell.map((value) => value + 1) as Vec3, block: wall }],
    site: {
      kind: 'weathering-pad',
      data: {
        blockSize: scale.blockSize,
        padTop: 0,
        heightPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        materialPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        concrete: wall,
        structures: [
          { min: cell, max: cell.map((value) => value + 1) as Vec3, block: wall },
          { min: stampCell, max: stampCell.map((value) => value + 1) as Vec3, block: rubble },
        ],
      },
    },
  };
  const canonical = new CanonicalTerrain(world, createTerrainEvaluator(terrain));
  return { world, registry, canonical, wall, rubble, material: data.blockMaterials[0]! };
};

describe('block damage foundation', () => {
  it('projects resistance before the strength gate without changing terrain or overlay', () => {
    const { world, material } = fixture();
    for (const { id: kind } of fixtureData().damageKinds) {
      const effective = 3 * (1 - material.resistance[kind]!);
      const projected = bashBlock({ material, damage: 0 }, { kind, strength: 3 });
      expect(projected.outcome).toBe(effective < material.minimumStrength || effective === 0 ? 'resisted' : 'damaged');
      expect(projected.damage).toBe(projected.outcome === 'resisted' ? 0 : effective);
    }
    expect(world.blockDamage.snapshotState().entries).toEqual([]);
    expect(world.chunks.size).toBe(0);
    const partial = bashBlock({ material, damage: 0 }, { kind: 'blunt', strength: material.minimumStrength });
    expect(partial.outcome).toBe('damaged');
    expect(bashBlock({ material, damage: partial.damage }, { kind: 'breach', strength: material.durability })).toEqual({
      outcome: 'broken',
      damage: material.durability,
    });
  });

  it('forgives a rounding error in the sum of a crowd and never in one blow', () => {
    const { material } = fixture();
    const kind = 'blunt';
    const passes = 1 - material.resistance[kind]!;
    const short = (material.minimumStrength - 1e-12) / passes;
    expect(bashBlock({ material, damage: 0 }, { kind, strength: short }).outcome).toBe('resisted');
    const half = { kind, strength: short / 2 };
    expect(bashBlock({ material, damage: 0 }, half, [half, half]).outcome).toBe('damaged');
  });

  it('reads both stamping passes in scratch, then installs whole columns preserving resident chunks', () => {
    const { world, canonical, wall, rubble } = fixture();
    expect(canonical.getBlock(...stampCell)).toBe(rubble);
    expect(canonical.getBlock(...structureCell)).toBe(wall);
    expect(world.chunks.size).toBe(0);
    expect(world.isTouched(0, 0)).toBe(false);
    const resident = new Chunk(0, canonical.terrain.scale.minCy, 0, rubble);
    world.addChunk(resident);
    canonical.ensureColumn(0, 0);
    expect(world.getChunk(0, resident.cy, 0)).toBe(resident);
    for (let cy = canonical.terrain.scale.minCy; cy <= canonical.terrain.scale.maxCy; cy++) {
      expect(world.getChunk(0, cy, 0)).toBeDefined();
    }
    expect(world.getBlock(...stampCell)).toBe(rubble);
    expect(world.getBlock(...structureCell)).toBe(wall);
    expect(world.isTouched(0, 0)).toBe(true);
  });

  it.each(['partial', 'full'] as const)(
    'round-trips %s damage and epoch through the real save codec and session restore',
    async (amount) => {
      const f = fixture();
      const registry = baseRegistry();
      const offset = registry.blocks.length - 1;
      for (const block of f.registry.blocks.slice(1)) {
        registry.blockIds.set(block.id, registry.blocks.length);
        registry.blocks.push(block);
      }
      for (const [id, material] of f.registry.blockMaterials) {
        registry.blockMaterials.set(id, material);
      }
      const runtime = createRuntime(undefined, false, [[8, 8]], { registry });
      const { plan } = f.canonical.terrain;
      if (plan.site.kind !== 'weathering-pad') {
        throw new Error('Expected fixture pad');
      }
      const terrain: TerrainPlan = {
        ...plan,
        blocks: Object.fromEntries(
          Object.entries(plan.blocks).map(([key, id]) => [key, id + offset]),
        ) as TerrainPlan['blocks'],
        structures: [],
        site: {
          ...plan.site,
          data: {
            ...plan.site.data,
            structures: plan.site.data.structures.map((box) => ({ ...box, block: box.block + offset })),
          },
        },
      };
      const canonical = new CanonicalTerrain(runtime.world, createTerrainEvaluator(terrain));
      const damage = amount === 'partial' ? f.material.minimumStrength : f.material.durability;
      const entry = runtime.world.blockDamage.record(canonical, registry, cell, damage);
      runtime.world.blockDamage.record(canonical, registry, cell, damage);
      expect(runtime.world.blockDamage.get(cell)?.epoch).toBe(entry.epoch);
      const snapshot = capture(runtime);
      const bytes = await encodeFixture(snapshot);
      const decoded = await decodeSave(bytes, {
        version: formatVersion,
        contentLookup: (...query) => contentLookup(registry, ...query),
      });
      const restored = createRuntime(decoded.snapshot, false, [[8, 8]], { registry });
      expect(restored.world.blockDamage.snapshotState()).toEqual(snapshot.world.blockDamage);
      expect(restored.world.snapshotColumns((id) => registry.blocks[id]!.id)).toEqual(snapshot.world.columns);
      expect(restored.world.getBlock(...stampCell)).toBe(registry.blockIds.get('fixture_rubble'));
      expect(restored.world.isTouched(0, 0)).toBe(true);
      expect(restored.world.blockDamage.get(cell)).toEqual(entry);
      expect(restored.world.getBlock(...cell)).toBe(registry.blockIds.get('fixture_wall'));
    },
  );

  it('drops and reports invalid overlay entries instead of regenerating terrain', () => {
    const { world, registry, canonical, material } = fixture();
    canonical.ensureColumn(0, 0);
    const noMaterial: Vec3 = [8, 3, 8];
    const air: Vec3 = [9, 3, 9];
    registry.blocks.push({
      id: 'fixture_invalid',
      material: 'missing',
      name: 'Invalid',
      solid: true,
      color: '#000000',
    });
    world.setBlock(...noMaterial, registry.blocks.length - 1);
    const entries = [
      { cell, damage: 0, epoch: 1 },
      { cell, damage: material.durability + 1, epoch: 2 },
      { cell: air, damage: 1, epoch: 3 },
      { cell: noMaterial, damage: 1, epoch: 4 },
      { cell: [CHUNK * 2, 3, 0] as Vec3, damage: 1, epoch: 5 },
      { cell, damage: 1, epoch: 6 },
    ];
    const reports: string[] = [];
    const issues = world.blockDamage.restoreState({ nextEpoch: 7, entries }, registry, (issue) => reports.push(issue));
    expect(reports).toEqual(issues);
    expect(issues).toHaveLength(entries.length - 1);
    expect(issues.every((issue) => issue.startsWith('Dropped invalid block damage at '))).toBe(true);
    expect(world.blockDamage.snapshotState()).toEqual({ nextEpoch: 7, entries: [entries.at(-1)!] });
    expect(world.getChunk(2, 0, 0)).toBeUndefined();
    const next = world.blockDamage.record(canonical, registry, stampCell, 1);
    expect(next.epoch).toBe(7);
  });

  it('replacement ends an epoch and incomplete touched columns never regenerate', () => {
    const { world, registry, canonical, rubble } = fixture();
    const original = world.blockDamage.record(canonical, registry, cell, 1);
    world.setBlock(...cell, rubble);
    expect(world.blockDamage.get(cell)).toBeUndefined();
    expect(world.blockDamage.record(canonical, registry, cell, 1).epoch).toBeGreaterThan(original.epoch);
    world.removeChunk(0, 0, 0);
    expect(() => canonical.getBlock(...cell)).toThrow('Incomplete touched column');
    expect(() => canonical.ensureColumn(0, 0)).toThrow('Incomplete touched column');
    expect(() => new World().touchColumn(0, 0)).toThrow('absent column');
  });

  it('moves the damage version on each record, mend and clear, and not on a refused one', () => {
    const { world, registry, canonical } = fixture();
    const versions = [world.blockDamage.version];
    const moved = () => {
      versions.push(world.blockDamage.version);
      return versions.at(-1) !== versions.at(-2);
    };
    const { epoch } = world.blockDamage.record(canonical, registry, cell, 2);
    expect(moved()).toBe(true);
    expect(world.blockDamage.repair(cell, epoch + 1, 1)).toBe(false);
    expect(moved()).toBe(false);
    world.blockDamage.repair(cell, epoch, 1);
    expect(moved()).toBe(true);
    world.blockDamage.repair(cell, epoch, 1);
    expect(world.blockDamage.get(cell)).toBeUndefined();
    expect(moved()).toBe(true);
    world.blockDamage.clear(cell);
    expect(moved()).toBe(false);
    world.blockDamage.record(canonical, registry, cell, 1);
    moved();
    world.blockDamage.clear(cell);
    expect(moved()).toBe(true);
  });
});

describe('block material admission', () => {
  it('rejects absent or unresolved material metadata without fallback', () => {
    for (const material of [undefined, 'missing']) {
      const data = fixtureData();
      const blocks = [{ ...data.blocks[0], material }];
      const { issues } = buildRegistry([{ source: 'fixture.json', data: { ...data, blocks } }]);
      expect(issues.some(({ path }) => path === 'blocks[0].material')).toBe(true);
    }
  });

  it('refuses a breakable material without a rubble yield', () => {
    const data = fixtureData();
    data.blockMaterials[0]!.rubble = [];
    const { issues } = buildRegistry([{ source: 'fixture.json', data }]);
    expect(issues.some(({ path }) => path === 'blockMaterials[0].rubble')).toBe(true);
  });

  it('refuses a block material that leaves breakability unstated', () => {
    const data = fixtureData();
    const { breakable: unstated, ...material } = data.blockMaterials[0]!;
    expect(unstated).toBe(true);
    const { issues } = buildRegistry([{ source: 'fixture.json', data: { ...data, blockMaterials: [material] } }]);
    expect(issues.some(({ path }) => path === 'blockMaterials[0].breakable')).toBe(true);
  });

  it('requires every supported resistance and rejects unknown kinds', () => {
    for (const { id: kind } of fixtureData().damageKinds) {
      const data = fixtureData();
      const resistance: Partial<(typeof data.blockMaterials)[number]['resistance']> = {
        ...data.blockMaterials[0]!.resistance,
      };
      delete resistance[kind];
      const { issues } = buildRegistry([
        {
          source: 'fixture.json',
          data: { ...data, blockMaterials: [{ ...fixtureBlockMaterial('fixture_rubble'), resistance }] },
        },
      ]);
      expect(issues.some(({ path }) => path === `blockMaterials[0].resistance.${kind}`)).toBe(true);
    }
    const data = fixtureData();
    data.blockMaterials[0]!.resistance.blunt = -1;
    expect(
      buildRegistry([{ source: 'fixture.json', data }]).issues.some(({ path }) => path.endsWith('.resistance.blunt')),
    ).toBe(true);
    const unknown = fixtureData();
    const material = unknown.blockMaterials[0]!;
    expect(
      buildRegistry([
        {
          source: 'fixture.json',
          data: {
            ...unknown,
            blockMaterials: [{ ...material, resistance: { ...material.resistance, fixtureUnknown: 0 } }],
          },
        },
      ]).issues.some(({ path }) => path.endsWith('.resistance.fixtureUnknown')),
    ).toBe(true);
  });
});
