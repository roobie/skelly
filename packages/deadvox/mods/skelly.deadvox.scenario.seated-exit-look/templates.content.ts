// A wall along the walled 4x4's driver's side, longer than the 4x4 and higher than its roof. Layer 0 is the ground's
// surface block; each layer above is half a metre.
const length = 12;
const levels = 6;

export default {
  templates: [
    {
      id: 'seated_exit_look_wall',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [length, levels, 1],
      palette: { d: 'dirt' },
      layers: Array.from({ length: levels }, () => ['d'.repeat(length)]),
    },
  ],
};
