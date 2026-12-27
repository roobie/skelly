// Three concrete steps up to the tracked vehicle's roof. Layers run from the bottom up and rows toward the vehicle,
// each step one block higher than the last, so a player walks up them without jumping.
export default {
  templates: [
    {
      id: 'engine_starts_look_steps',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [2, 3, 3],
      palette: { '.': 'air', c: 'concrete' },
      layers: [
        ['cc', 'cc', 'cc'],
        ['..', 'cc', 'cc'],
        ['..', '..', 'cc'],
      ],
    },
  ],
};
