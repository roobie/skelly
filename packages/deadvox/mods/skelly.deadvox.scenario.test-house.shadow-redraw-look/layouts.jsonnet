local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local position = [-20, 20.5, 9];
local blockSize = 0.5;
local origin = [std.floor(value / blockSize) for value in position];
local ranks = 2;
local files = 5;
local wall = { from: 5, to: 22 };
local size = [wall.to + 2, 6, 2 * files + 2];
// The brick is too low to hide the player and too close under its roof to climb over, so the horde must break it.
// The fence is metal, so no blow marks it, and it blocks no sight, so it keeps the horde both alerted and contained.
// The horde funnels through the first hole, so the brick runs deep enough to keep the front of it breaking cells.
local cell(x, y, z) =
  if y == 0 then 'k'
  else if x == 0 || x == size[0] - 1 || z == 0 || z == size[2] - 1 then 'f'
  else if x >= wall.from && y <= 2 then 'm'
  else if x >= wall.from && y == size[1] - 1 then 'f'
  else '.';
{
  // The brick, in world blocks, for the start to ship damaged.
  wallCells:: [
    [origin[0] + x, origin[1] + y, origin[2] + z]
    for x in std.range(0, size[0] - 1)
    for y in std.range(0, size[1] - 1)
    for z in std.range(0, size[2] - 1)
    if cell(x, y, z) == 'm'
  ],
  templates: [{
    id: 'test_house_shadow_redraw',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: size,
    palette: { '.': 'air', k: 'concrete', f: 'chain_link', m: 'brick' },
    layers: [
      [std.join('', [cell(x, y, z) for x in std.range(0, size[0] - 1)]) for z in std.range(0, size[2] - 1)]
      for y in std.range(0, size[1] - 1)
    ],
  }],
  layouts: [layout + {
    id: 'testHouseShadowRedrawLook',
    buildings: layout.buildings + [{ template: 'test_house_shadow_redraw', position: position, rotation: 0 }],
    actors: [
      {
        type: 'brute_shambler',
        position: [
          position[0] + blockSize * (2 + 2 * rank),
          position[1] + blockSize,
          position[2] + blockSize * (2 + 2 * file),
        ],
        chance: 1,
      }
      for rank in std.range(0, ranks - 1)
      for file in std.range(0, files - 1)
    ],
    player: {
      position: [position[0] + size[0] * blockSize + 4, position[1] + blockSize, position[2] + size[2] * blockSize / 2],
      bearing: 270,
    },
    showroom: layout.showroom + { slots: [] },
  }],
}
