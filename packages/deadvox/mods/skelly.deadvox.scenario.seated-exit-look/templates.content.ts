// A wall along the walled 4x4's driver's side, longer than the 4x4 and higher than its roof. Layer 0 is the ground's
// surface block; each layer above is half a metre.
export default {
  templates: [
    {
      id: 'seated_exit_look_wall',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [12, 6, 1],
      palette: { d: 'dirt' },
      layers: [
        ['dddddddddddd'],
        ['dddddddddddd'],
        ['dddddddddddd'],
        ['dddddddddddd'],
        ['dddddddddddd'],
        ['dddddddddddd'],
      ],
    },
  ],
};
