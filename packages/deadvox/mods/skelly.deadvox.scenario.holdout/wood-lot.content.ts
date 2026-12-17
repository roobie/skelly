export default {
  templates: [
    {
      id: 'small_wood_lot',
      size: [8, 4, 8],
      layers: [
        ['========', '========', '========', '========', '========', '========', '========', '========'],
        ['........', '.LLL....', '.LLL....', '........', '........', '....CC..', '....CC..', '........'],
        ['........', '.LLL....', '.LLL....', '........', '........', '....CC..', '....CC..', '........'],
        ['........', '.LLL....', '.LLL....', '........', '........', '........', '........', '........'],
      ],
      palette: {
        '.': 'air',
        '=': 'dirt',
        L: { furniture: 'log_pile' },
        C: { furniture: 'crate', loot: 'holdout_wood_lot' },
      },
      eligibility: { settlementKinds: ['rural'] },
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
    },
  ],
  loot: [
    {
      id: 'holdout_wood_lot',
      rolls: [1, 1],
      entries: [
        { id: 'holdout_wood_lot_saw', table: 'holdout_wood_lot_saw', weight: 1 },
        { id: 'wood_offcut', item: 'wood_offcut', weight: 5 },
        { id: 'rope', item: 'rope', weight: 4 },
      ],
    },
    {
      id: 'holdout_wood_lot_saw',
      rolls: [1, 1],
      entries: [
        { id: 'hand_saw', item: 'hand_saw', weight: 99 },
        { id: 'hacksaw', item: 'hacksaw', weight: 1 },
      ],
    },
  ],
};
