// Holdout's own, as the charcoal recipes are: see `charcoal.content.ts`.

/** Known from the start: no tool, book or bench. */
const beginner = {
  skillUnlock: { skill: 'crafting', level: 0 },
  skills: { crafting: 0 },
  qualities: {},
};

export default {
  recipes: [
    {
      id: 'build_brick_kiln',
      category: 'fixtures',
      tags: ['masonry'],
      searchTerms: ['build', 'brick', 'clay'],
      result: { entity: 'brick_kiln', count: 1 },
      placementReviewOrder: 'review-first',
      timeGameMinutes: 45,
      coreStage: 0,
      ...beginner,
      components: [[{ item: 'clay', count: 8 }], [{ item: 'rubble_stone', count: 8 }]],
    },
    {
      // Made over a fire by hand: a processor takes and gives no vessel.
      id: 'make_clay_jar',
      category: 'tools',
      tags: ['masonry'],
      searchTerms: ['jar', 'pot', 'water', 'clay'],
      result: { item: 'clay_jar', count: 1 },
      heat: { level: 2 },
      timeGameMinutes: 30,
      coreStage: 0,
      ...beginner,
      components: [[{ item: 'clay', count: 1 }]],
    },
    {
      id: 'mix_clay_mortar',
      category: 'materials',
      tags: ['masonry'],
      searchTerms: ['mix', 'clay', 'water', 'brickwork'],
      result: { item: 'clay_mortar', count: 2 },
      timeGameMinutes: 5,
      coreStage: 0,
      ...beginner,
      components: [[{ item: 'clay', count: 1 }], [{ liquid: 'water', volumeMicrolitres: 200_000 }]],
    },
    {
      // Fired and left alone on the kiln's own fire; see `packages/deadvox/docs/processors.md`.
      id: 'kiln_fire_bricks',
      kind: 'process',
      processor: 'brick_kiln',
      heat: { level: 2 },
      category: 'materials',
      tags: ['masonry'],
      searchTerms: ['fire', 'clay', 'brick'],
      result: { item: 'fired_brick', count: 4 },
      timeGameMinutes: 240,
      coreStage: 0,
      ...beginner,
      components: [[{ item: 'clay', count: 4 }]],
    },
    {
      id: 'lay_brick_masonry',
      category: 'fixtures',
      tags: ['masonry'],
      searchTerms: ['build', 'lay', 'wall', 'brickwork'],
      result: { block: 'brick', count: 1 },
      placementReviewOrder: 'spot-first',
      timeGameMinutes: 15,
      coreStage: 1,
      ...beginner,
      components: [[{ item: 'fired_brick', count: 3 }], [{ item: 'clay_mortar', count: 1 }]],
    },
  ],
};
