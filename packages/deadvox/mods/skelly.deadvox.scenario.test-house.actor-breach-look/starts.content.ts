import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';
import materials from '../../../mods/skelly.natural-world/block-materials.json' with { type: 'json' };
import { bruteFrontCells, site } from './layouts.content.ts';

const masonry = materials.blockMaterials.find((material) => material.id === 'masonry');
if (!masonry) {
  throw new Error('Missing masonry');
}

// A whole masonry breach takes the brute minutes of blows. Its wall ships one point short of breaking, so the
// breach shows in seconds while the strength gate still decides whether a blow lands.
export default {
  starts: [
    fixture({
      id: 'actorbreachlook',
      site,
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      blockDamage: bruteFrontCells.map((cell) => ({ cell, damage: masonry.durability - 1 })),
    }),
  ],
};
