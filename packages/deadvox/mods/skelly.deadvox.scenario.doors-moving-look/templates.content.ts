// The post and the wall beside the run, higher than the saloon's roof. Layer 0 is the ground's surface block; each layer
// above is half a metre.
const standing = (length: number) => Array.from({ length: 5 }, () => ['d'.repeat(length)]);

export default {
  templates: [
    {
      id: 'doors_moving_look_post',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [1, 5, 1],
      palette: { d: 'dirt' },
      layers: standing(1),
    },
    {
      id: 'doors_moving_look_wall',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [14, 5, 1],
      palette: { d: 'dirt' },
      layers: standing(14),
    },
  ],
};
