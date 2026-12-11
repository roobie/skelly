local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local site = import 'tools/jsonnet/lib/authored-site-kit.libsonnet';
local solid(row, depth) = [row for _ in std.range(1, depth)];
local pieces = [
  { x: 2, z: 8, size: [4, 3, 6], layers: [
    solid('ssss', 6), ['....', '....', 'ssss', 'ssss', 'ssss', 'ssss'], ['....', '....', '....', '....', 'ssss', 'ssss'],
  ] },
  { x: 12, z: 8, size: [8, 4, 4], layers: [
    solid('ssssssss', 4), solid('..ssssss', 4), solid('....ssss', 4), solid('......ss', 4),
  ] },
  { x: 22, z: 8, size: [4, 3, 4], layers: [
    ['s..s', '....', '....', 's..s'], ['s..s', '....', '....', 's..s'], solid('ssss', 4),
  ] },
];
local cell(x, y, z) =
  if y == 0 then 's'
  else local at = [piece.layers[y - 1][z - piece.z][x - piece.x] for piece in pieces
                  if x >= piece.x && x < piece.x + piece.size[0] && z >= piece.z && z < piece.z + piece.size[2] && y <= piece.size[1]];
       if std.length(at) == 0 then '.' else at[0];
local arena = {
  id: 'saved_body_arena', size: [40, 5, 16],
  palette: { '.': 'air', s: 'stone' },
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  layers: [[std.join('', [cell(x, y, z) for x in std.range(0, 39)]) for z in std.range(0, 15)] for y in std.range(0, 4)],
};
{
  templates: [arena + { ownership: site.piece(arena).ownership }],
  layouts: [layout + {
    id: 'testHouseSavedBodyLook',
    buildings+: [{ template: 'saved_body_arena', position: [-12, 20.5, 8], rotation: 0 }],
    actors: [
      { type: 'saved_body_shambler', position: position, outfitMix: 'saved_body_clothed' }
      for position in [[-10, 22, 13.4], [-3.4, 22.5, 13], [0.8, 22.5, 13], [-10, 21, 9], [-5, 21, 9], [0, 21, 9]]
    ],
    player: { position: [-6, 21, 10.8], bearing: 180 },
    showroom: layout.showroom + {
      slots: [{ furniture: 'dead_officer_body', placement: { position: [4.5, 21, 10.5], facing: 'n' }, items: [{ item: 'bandage', count: 1 }] }],
    },
  }],
}
