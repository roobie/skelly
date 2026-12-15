// A low block at one end of the driver door's opening, off the line from the player to the seat: open and in reach, but something solid stands in the way through it. Layer 0 is the ground's surface block; each layer above is half a metre.
export default {
  templates: [
    {
      id: 'seated_entry_obstructed_look_block',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [4, 3, 1],
      palette: { d: 'dirt' },
      layers: [['dddd'], ['dddd'], ['dddd']],
    },
  ],
};
