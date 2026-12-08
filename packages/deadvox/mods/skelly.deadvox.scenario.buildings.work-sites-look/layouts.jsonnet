// Every work site on one walk: a street per trade, each site's front on its street, in the order the trade's file
// lists them. The layout follows the pack, so a new site appears here without an edit.
local families = [
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/construction.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/military.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/medical.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/laboratory.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/industry.libsonnet',
];
local ground = 21;
local gap = 6;
local streetEvery = 44;
// Sizes are in blocks, two to the metre.
local metres(blocks) = std.ceil(blocks / 2);
local street(sites, z) = std.foldl(
  function(row, site) {
    x: row.x + metres(site.assembly.size[0]) + gap,
    buildings: row.buildings + [{ template: site.assembly.id, position: [row.x, ground, z], rotation: 0 }],
  },
  sites,
  { x: 0, buildings: [] }
);
local streets = [street(families[index].sites, index * streetEvery) for index in std.range(0, std.length(families) - 1)];
local east = std.foldl(std.max, [row.x for row in streets], 0);
{
  layouts: [{
    id: 'workSitesLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -12, z0: -16, x1: east + 12, z1: std.length(streets) * streetEvery },
    ground: ground,
    terrain: [],
    tracks: [
      { points: [[-8, index * streetEvery - 5], [east + 8, index * streetEvery - 5]], width: 6, surface: 'asphalt' }
      for index in std.range(0, std.length(streets) - 1)
    ] + [{ points: [[-8, -5], [-8, (std.length(streets) - 1) * streetEvery - 5]], width: 6, surface: 'asphalt' }],
    buildings: std.flattenArrays([row.buildings for row in streets]),
    player: { position: [-8, ground + 0.5, -5], bearing: 90 },
    actors: [],
    woodlands: [],
  }],
}
