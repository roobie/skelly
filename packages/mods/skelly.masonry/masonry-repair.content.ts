// A pack of its own, so only the starts that depend on it have to prove they can supply a brick repair. The game
// itself lists every recipe a beginner can know in every start.

export default {
  recipes: [
    {
      id: 'repair_brick',
      kind: 'repair',
      category: 'repair_structures',
      tags: ['masonry'],
      searchTerms: ['repair', 'wall', 'brickwork'],
      // Required of every recipe; a repair of the world gives no item.
      result: { item: 'fired_brick', count: 1 },
      repair: { skill: 'crafting', amount: 60, perSkill: 30, block: 'brick' },
      timeGameMinutes: 20,
      coreStage: 1,
      skillUnlock: { skill: 'crafting', level: 0 },
      skills: { crafting: 0 },
      // By hand: a repair kit would bring scrap steel and a workshop back into it.
      qualities: {},
      components: [[{ item: 'fired_brick', count: 1 }], [{ item: 'clay_mortar', count: 1 }]],
    },
  ],
};
