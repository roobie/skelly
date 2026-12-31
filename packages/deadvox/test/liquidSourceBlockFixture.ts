// A fixture registry of liquid media beside a solid ground block, for what may be collected.

import type { BlockDef } from '@skelly/engine/internal/core/schema.ts';
import { fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { fixtureLiquid } from './fixtures/liquidBlock.ts';

const color = '#336699';

export const medium = (id: string, over: Partial<BlockDef> = {}) => ({
  id,
  name: id,
  color,
  solid: false,
  opaque: false,
  liquid: fixtureLiquid,
  ...over,
});

export const withBlocks = (blocks: readonly object[]) =>
  buildFixtureRegistry([
    {
      source: 'fixture-liquid-source.json',
      data: {
        liquids: [{ id: 'fixture_brew', name: 'Fixture brew', densityGramsPerMillilitre: 1 }],
        blockMaterials: [fixtureBlockMaterial('fixture_ground')],
        blocks: [{ id: 'fixture_ground', name: 'Fixture ground', color, solid: true }, ...blocks],
      },
    },
  ]);
