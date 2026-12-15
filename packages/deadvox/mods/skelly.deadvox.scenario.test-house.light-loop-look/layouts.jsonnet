local layout = (import '../skelly.deadvox.scenario.test-house.lamp-cube-many/layouts.jsonnet').layouts[0];
// Loose furniture of different finishes stands in the lamps' overlap, so each kind of surface takes every lamp.
local furniture = [
  { furniture: 'wardrobe', placement: { position: [1, 21, -19], facing: 's' } },
  { furniture: 'fridge', placement: { position: [1, 21, -17.5], facing: 's' } },
  { furniture: 'sofa', placement: { position: [2, 21, -20.5], facing: 'n' } },
  { furniture: 'chair', placement: { position: [3.5, 21, -21], facing: 'n' } },
];
{
  layouts: [layout + {
    id: 'testHouseLightLoopLook',
    showroom: layout.showroom + { capacity: std.length(furniture), slots: furniture },
  }],
}
