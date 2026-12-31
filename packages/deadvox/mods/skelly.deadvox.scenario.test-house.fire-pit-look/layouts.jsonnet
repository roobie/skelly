local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local piece(furniture, position) = { furniture: furniture, placement: { position: position, facing: 's' } };
// The three pieces the look judges, side by side on the showroom deck and alone in the slot row. The fire pit is the
// newest slot, so spawn faces it with the log pile to its left and the stove to its right.
local slots = [
  piece('log_pile', [-6, 21.5, -2.5]),
  piece('wood_stove', [-6.5, 21.5, 1]),
  piece('fire_pit', [-6.5, 21.5, -0.5]),
];
{
  layouts: [layout {
    id: 'testHouseFirePitLook',
    // Far enough back to see all three at once.
    player: { position: [-10, 21.5, 0], bearing: 90 },
    showroom: layout.showroom { capacity: std.length(slots), slots: slots },
  }],
}
