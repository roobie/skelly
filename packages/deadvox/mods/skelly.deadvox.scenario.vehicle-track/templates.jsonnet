// The test track's raised ground features. Layer 0 is the lane's surface block, so a feature is the layers above it
// and the lane stays one surface. Features are the lane's dirt, so the ramps surface eases their one-block rises. Each
// layer is half a metre; `heights` gives every column's solid layers above the surface, and `solid` limits which rows
// carry the feature.
local feature(id, heights, levels, rows, solid=function(z) true) = {
  id: id,
  lootContext: { usage: [], tier: 'Tier1' },
  size: [std.length(heights), levels, rows],
  palette: { '.': 'air', d: 'dirt' },
  layers: [
    [
      std.join('', [
        if level == 0 || (level <= h && solid(z)) then 'd' else '.'
        for h in heights
      ])
      for z in std.range(0, rows - 1)
    ]
    for level in std.range(0, levels - 1)
  ],
};
{
  templates: [
    // A slab one block above the lane, so the lane steps up across its whole width and back down.
    feature('vehicle_track_step',[1 for _ in std.range(1, 12)], 2, 24),
    // Kerb-like ridges, one block wide and high, spaced a few blocks apart, each crossing the whole lane.
    feature('vehicle_track_bumps',[if x % 4 == 0 then 1 else 0 for x in std.range(0, 31)], 2, 24),
    // One block thick and four high, across only the lane's lower-z side; the rest of the lane is open to drive round.
    feature('vehicle_track_wall',[4], 5, 16, function(z) z < 10),
    // Treads of one block each climb to a plateau four blocks up, which ends in a sheer drop.
    feature('vehicle_track_ledge',[std.min(4, 1 + std.floor(x / 8)) for x in std.range(0, 63)], 5, 24),
  ],
}
