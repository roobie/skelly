local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local context = { usage: ['Residential'], tier: 'Tier1' };
// Each building is its own grid, so the floodlight beside the generator is powered and the one alone has no source.
// A generator makes no sound a group hears, so only the light draws it. The start runs the generator, since a found one
// starts off.
local floodlight = { furniture: 'floodlight', facing: 's', fixed: true };
local floor(width) = [std.repeat('=', width), std.repeat('=', width)];
{
  templates: [
    {
      id: 'floodlights_look_powered', size: [6, 5, 2], lootContext: context,
      palette: { '.': 'air', '=': 'concrete', F: floodlight, G: { furniture: 'fuel_generator', fixed: true } },
      layers: [floor(6)] + [['FF..GG', 'FF..GG'] for _ in [1, 2]] + [['FF....', 'FF....'] for _ in [3, 4]],
    },
    {
      id: 'floodlights_look_dark', size: [2, 5, 2], lootContext: context,
      palette: { '=': 'concrete', F: floodlight },
      layers: [floor(2)] + [['FF', 'FF'] for _ in std.range(1, 4)],
    },
  ],
  layouts: [{
    id: 'floodlights_look',
    bounds: { x0: -32, z0: -24, x1: 32, z1: 72 }, ground: 21,
    terrain: [], woodlands: [], tracks: [], actors: [],
    lootContext: context,
    buildings: [
      { template: 'floodlights_look_powered', position: [-10, 21, 0], rotation: 0 },
      { template: 'floodlights_look_dark', position: [8, 21, 0], rotation: 0 },
    ],
    // As far from both floodlights, beyond where a household lamp is seen and well within a floodlight's reach.
    hordes: [{ id: 'floodlights_look_group', position: [-0.5, 21.5, 50], members: [6, 6] }],
    player: { position: [16, 21.5, -8], bearing: 195 },
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
  }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'floodlights_look', site: 'floodlights_look',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    switchedOn: [{ furniture: 'fuel_generator', at: [-16, 43, 0] }],
  }],
}
