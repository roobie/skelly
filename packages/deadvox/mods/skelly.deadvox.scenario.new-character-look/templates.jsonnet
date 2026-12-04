local kit = import 'tools/jsonnet/lib/authored-site-kit.libsonnet';
local palette = { '.': 'air', d: 'dressed_stone', s: 'stone', p: 'planks' };
// A low roof on four posts over a dressed-stone floor: its feet are supported, yet a standing body meets the roof.
local lowRoof = {
  id: 'new_character_low_roof', size: [8, 4, 8],
  local floor = ['dddddddd' for _ in std.range(1, 8)],
  local posts = ['s......s'] + ['........' for _ in std.range(1, 6)] + ['s......s'],
  local roof = ['pppppppp' for _ in std.range(1, 8)],
  layers: [floor, posts, posts, roof],
};
{
  templates: [
    local template = lowRoof + {
      palette: palette,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
    };
    template + { ownership: kit.piece(template).ownership },
  ],
}
