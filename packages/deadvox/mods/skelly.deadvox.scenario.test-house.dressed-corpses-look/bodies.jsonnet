local gauntlet = (import '../skelly.deadvox.scenario.gauntlet.city/gauntlet.jsonnet').furniture
  + (import '../skelly.deadvox.scenario.gauntlet.city/gauntlet-look.jsonnet').furniture;
local fixtureIds = {
  gauntlet_lab_dead_researcher: 'dressed_corpses_fixture_researcher',
  gauntlet_dead_special_ops: 'dressed_corpses_fixture_soldier',
};
{
  furniture: [row + { id: fixtureIds[row.id] } for row in gauntlet if std.objectHas(fixtureIds, row.id)],
}
