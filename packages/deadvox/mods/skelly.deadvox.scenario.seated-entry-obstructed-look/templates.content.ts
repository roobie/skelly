// A low block in the driver door's opening: open, but something solid stands in the way through it. Layer 0 is the ground's surface block; each layer above is half a metre.
export default {
  templates: [
    {
      id: 'seated_entry_obstructed_look_block',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [4, 3, 1],
      palette: { d: 'dirt' },
      layers: [
        ['dddd'],
        ['dddd'],
        ['dddd'],
      ],
    },
  ],
};
