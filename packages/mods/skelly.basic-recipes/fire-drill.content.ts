import { itemPack } from '../../../tools/content/lib/item-policy.ts';

export default itemPack({
  items: [
    {
      id: 'fire_drill',
      name: 'Fire drill',
      category: 'tool',
      buoyancy: 'wood',
      size: [1, 4],
      model: 'stick',
      // Few ignitions: the fallback until a lighter or matches are found.
      igniter: { capacity: 4, perIgnition: 1 },
    },
  ],
  recipes: [
    {
      id: 'make_fire_drill',
      category: 'tools',
      tags: ['wood'],
      searchTerms: ['fire', 'light'],
      result: { item: 'fire_drill', count: 1 },
      timeGameMinutes: 10,
      coreStage: 0,
      skillUnlock: { skill: 'crafting', level: 0 },
      skills: { crafting: 0 },
      qualities: {},
      // Sticks alone, so a fire needs nothing found or cut.
      components: [[{ item: 'stick', count: 4 }]],
    },
  ],
});
