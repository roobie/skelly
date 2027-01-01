// Holdout's own, not the shared recipes': only its ground has clay banks, so only it has to prove a beginner can make
// these. The game itself lists every recipe a beginner can know in every start, whichever pack it comes from.

/** Known from the start, by hand: no tool, book, bench or fire. */
const byHand = {
  skillUnlock: { skill: 'crafting', level: 0 },
  skills: { crafting: 0 },
  qualities: {},
};

export default {
  recipes: [
    {
      id: 'build_charcoal_kiln',
      category: 'fixtures',
      tags: ['masonry'],
      searchTerms: ['build', 'charcoal', 'clay'],
      result: { entity: 'charcoal_kiln', count: 1 },
      placementReviewOrder: 'review-first',
      timeGameMinutes: 30,
      coreStage: 0,
      ...byHand,
      components: [[{ item: 'clay', count: 6 }], [{ item: 'rubble_stone', count: 4 }], [{ item: 'stick', count: 4 }]],
    },
    {
      // Fired and left alone; see `packages/deadvox/docs/processors.md`.
      id: 'kiln_charcoal_logs',
      kind: 'process',
      processor: 'charcoal_kiln',
      category: 'materials',
      tags: ['wood'],
      searchTerms: ['charcoal', 'fuel'],
      result: { item: 'charcoal', count: 2 },
      timeGameMinutes: 360,
      coreStage: 0,
      ...byHand,
      components: [[{ item: 'log', count: 2 }]],
    },
  ],
};
