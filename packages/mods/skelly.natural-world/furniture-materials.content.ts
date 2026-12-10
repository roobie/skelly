import { resistance } from '../../../tools/content/lib/damage-resistance.ts';
import * as landings from '../skelly.audio.impact/landings.ts';

// A furniture material's drops name its own landings, as the Jsonnet's `self.id` does.
const withDrops = <M extends { id: string }>(material: M) => ({
  ...material,
  drops: { default: 'item_drop_wood', ...landings.forFurniture(material.id) },
});

// Heat answers as it does on the block materials (`block-materials.jsonnet`). Steel shrugs off the hand-struck kinds as
// metal does there, so only heat really gets into it. Any other kind lands whole, so a piece's own breach decides how
// it takes those blows.
export default {
  furnitureMaterials: [
    withDrops({
      id: 'wood',
      blowSounds: { noDamage: 'bash_no_damage', damage: 'bash_damage' },
      methods: ['pry', 'hammer'],
      broken: { tint: '#d8c9a6', strength: 0.6 },
      resistance: resistance(0, 0, 0, 0, 0, 0, 0, 0, 1),
      damaged: [
        { from: 0.01, tint: '#3a2a1c', strength: 0.2 },
        { from: 0.4, tint: '#3a2a1c', strength: 0.4 },
        { from: 0.75, tint: '#d8c9a6', strength: 0.4 },
      ],
    }),
    withDrops({
      id: 'steel',
      blowSounds: { noDamage: 'bash_no_damage', damage: 'bash_damage' },
      methods: ['pry', 'cut', 'hammer'],
      broken: { tint: '#9a4a28', strength: 0.55 },
      resistance: resistance(0.4, 0.7, 0.6, 0, 0, 0, 0, 0, 0.1),
      damaged: [
        { from: 0.01, tint: '#2a2a2e', strength: 0.2 },
        { from: 0.4, tint: '#2a2a2e', strength: 0.4 },
        { from: 0.75, tint: '#9a4a28', strength: 0.35 },
      ],
    }),
    withDrops({
      id: 'textile',
      blowSounds: { noDamage: 'bash_no_damage', damage: 'bash_damage' },
      resistance: resistance(0, 0, 0, 0, 0, 0, 0, 0, 1),
      damaged: [
        { from: 0.01, tint: '#2e2c22', strength: 0.15 },
        { from: 0.4, tint: '#2e2c22', strength: 0.35 },
        { from: 0.75, tint: '#b8ad8c', strength: 0.4 },
      ],
    }),
  ],
};
