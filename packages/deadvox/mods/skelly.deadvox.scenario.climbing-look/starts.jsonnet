// The survivor starts with a one-handed revolver and an empty off hand. Behind them lie a two-handed hammer and two
// prepacked packs, a moderate load and one too heavy to climb with.
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// A pile is placed by block cell, two to a metre; the argument is metres east of the survivor.
local ground = 42;
local onGround(x) = { kind: 'pile', pos: [2 * x, ground, 0] };
local pack(id, x, blocks) = [{ id: id, item: 'hiking_backpack', destination: onGround(x) }] + [
  { id: id + '_ballast' + i, item: 'climbing_ballast', destination: { kind: 'pocket', parent: id, pocket: 0 } }
  for i in std.range(1, blocks)
];
local start = kit.fixture + kit.notSiteDefault;
{
  starts: [start + {
    id: 'climbinglook',
    site: 'climbingLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    viewRadiusM: 64,
    // Not every skill, as a fixture has otherwise: this one climbs unpractised, so what the climb costs can be judged.
    allSkills: null,
    kit: start.kit + [
      { id: 'revolver', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } },
      { id: 'hammer', item: 'sledgehammer', destination: onGround(-4) },
    ] + pack('moderate_pack', 4, 2) + pack('heavy_pack', 8, 4),
  }],
}
