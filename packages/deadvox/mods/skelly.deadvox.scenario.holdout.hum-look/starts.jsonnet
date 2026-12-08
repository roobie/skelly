local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local only(rows, id) = [row for row in rows if row.id == id][0];
local holdout = site.scenario(site.debugWaves);
local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
// The kinds open to the first wave, which is due before any later kind unlocks.
local waveActors = [only(actors, row.actor) for row in holdout.waves.roster if row.unlockGameHours == 0];
local hum = only((import 'packages/mods/skelly.electric-power/thermal-plant.jsonnet').powerDevices, 'turbo_generator').hum;
local wall = [sense for sense in (import 'packages/mods/skelly.senses/senses.jsonnet').senses if sense.capability == 'player'][0].wall;
// The farthest the first wave's worst-hearing kind hears the hum with a wall between, as
// `packages/engine/src/core/agentPerception.ts`, `soundTier`, ranks it. The module stands inside the plant's walls,
// so the walled reach is the one every release point is sure to get for every kind.
local reaches = [
  hum.radiusMetres * actor.agent.hearing * wall.hearingRangeScale * actor.agent.hearingModel.farMultiplier
  for actor in waveActors
];
local reach = std.foldl(std.min, reaches, reaches[0]);
// A square whose diagonal is that reach holds the plant and every edge anchor, so any release point hears the hum.
local half = std.floor(reach / (2 * std.sqrt(2)) * 2) / 2;
// Holdout's own plant alone, running, with its first wave due within a minute and released where it hears the module.
{
  scenarios: [holdout + {
    id: 'holdout_hum',
    bounds: { x0: -half, z0: -half, x1: half, z1: half },
    start: { ask: 'power_plant' },
    asks: [{ kind: 'place', id: 'power_plant', template: site.plant.plant.id }],
    guarantee: {},
    population+: { roaming: [] },
    // Half the square's side from the door: always resolvable, since a square's farthest corner from any point in it
    // is farther, and far enough that the wave walks in rather than appearing at the door.
    // Unsided and with a spawn-sized margin: Holdout keeps its side anchors apart with a margin wider than this square.
    anchors: [std.objectRemoveKey(only(super.anchors, 'north_road'), 'side') + {
      id: 'within_hum', minDistance: half, spawnMarginMetres: 2,
    }],
    waves+: { edges: ['within_hum'] },
  }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdouthumlook',
    site: 'holdout_hum',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
