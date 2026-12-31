// A fixture registry of liquid media beside a solid ground block, for what may be collected.

import type { BlockDef } from '@skelly/engine/content';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

const base = baseRegistry();
const water = base.blocks[base.blockIds.get('water')!]!;

export const medium = (id: string, over: Partial<BlockDef> = {}) => ({
  id,
  name: id,
  color: water.color,
  solid: false,
  opaque: false,
  liquid: water.liquid,
  ...over,
});

export const withBlocks = (blocks: readonly object[]) =>
  buildFixtureRegistry([
    {
      source: 'fixture-liquid-source.json',
      data: {
        liquids: [{ id: 'fixture_brew', name: 'Fixture brew', densityGramsPerMillilitre: 1 }],
        blockMaterials: [fixtureBlockMaterial('fixture_ground')],
        blocks: [{ id: 'fixture_ground', name: 'Fixture ground', color: water.color, solid: true }, ...blocks],
      },
    },
  ]);
