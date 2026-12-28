// The climbing look's brick blocks. Layer 0 is the ground's surface block, so a shape is the layers above it. Each
// layer is half a metre; `height` gives a column's solid layers, and `roof` the layer of a slab over it, or none.
local block(id, columns, rows, levels, height, roof=null) = {
  id: id,
  lootContext: { usage: [], tier: 'Tier1' },
  size: [columns, levels, rows],
  palette: { '.': 'air', b: 'brick' },
  layers: [
    [
      std.join('', [
        if level <= height(x) || level == roof then 'b' else '.'
        for x in std.range(0, columns - 1)
      ])
      for z in std.range(0, rows - 1)
    ]
    for level in std.range(0, levels - 1)
  ],
};
// Stairs of one-block treads, each two columns deep, up to a plateau that ends in a sheer drop.
local tower(id, top) = block(id, 2 * top + 6, 6, top + 1, function(x) std.min(top, 1 + std.floor(x / 2)));
{
  templates: [
    // One block: walked up without a jump.
    block('climbing_step', 6, 4, 2, function(x) 1),
    // A counter and a wall within reach, and a face too high to top.
    block('climbing_counter', 6, 4, 3, function(x) 2),
    block('climbing_high_wall', 6, 4, 4, function(x) 3),
    block('climbing_too_high', 6, 4, 5, function(x) 4),
    // Slabs over a counter: one leaves room to arrive crouched, the other none at all.
    block('climbing_low_ceiling', 6, 4, 7, function(x) 2, 6),
    block('climbing_blocked', 6, 4, 6, function(x) 2, 5),
    // A drop to climb down, and one high enough to hurt.
    tower('climbing_drop', 3),
    tower('climbing_high_drop', 8),
  ],
}
