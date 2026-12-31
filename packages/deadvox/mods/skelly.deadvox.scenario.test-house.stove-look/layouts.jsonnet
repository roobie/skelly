local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
// A wood stove a metre in front of the player on the showroom deck, newest in the slot row so spawn faces it.
local stove = { furniture: 'wood_stove', placement: { position: [-6.5, 21.5, -0.5], facing: 'w' } };
{
  layouts: [layout + {
    id: 'testHouseStoveLook',
    showroom: layout.showroom + {
      capacity: std.length(layout.showroom.slots) + 1,
      slots: layout.showroom.slots + [stove],
    },
  }],
}
