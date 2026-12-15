// A wall a hand's breadth from the driver's side, along the door and higher than a body: the door opens and the seat can be taken from its end, but no body fits beside the door to get out onto. Layer 0 is the ground's surface block; each layer above is half a metre.
export default {
  templates: [
    {
      id: 'seated_exit_blocked_look_wall',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [5, 6, 1],
      palette: { d: 'dirt' },
      layers: [
        ['ddddd'],
        ['ddddd'],
        ['ddddd'],
        ['ddddd'],
        ['ddddd'],
        ['ddddd'],
      ],
    },
  ],
};
