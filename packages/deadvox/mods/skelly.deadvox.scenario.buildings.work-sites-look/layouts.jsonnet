// Every work site on one walk, standing empty: a street of the sites of more than one storey, then a street of the
// rest, each small to large and opened by the buildings they are judged against. The layout follows the pack, so a
// new site appears here without an edit.
local families = [
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/military.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/medical.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/laboratory.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/construction.libsonnet',
  import 'packages/deadvox/mods/skelly.deadvox.work-sites/industry.libsonnet',
];
local named(list, id) = [entry for entry in list if entry.id == id][0];
local garage = named((import 'packages/deadvox/mods/skelly.deadvox.buildings/outbuildings.jsonnet').mapAssemblies, 'rural_garage');
local shop = named((import 'packages/deadvox/mods/skelly.deadvox.buildings/village-shop.jsonnet').mapAssemblies, 'village_shop');
local hall = named((import 'packages/deadvox/mods/skelly.deadvox.buildings/templates-workshop.jsonnet').templates, 'workshop_hall');
// A placed building and the blocks it covers; the reference buildings come first on each street.
local place(id, size, extra={}) = { building: { template: id } + extra, size: size };
local site(entry) = place(entry.assembly.id, entry.assembly.size);
local tall(entry) = std.length(entry.assembly.access.storeys) > 1;
local smallToLarge(entries) = std.sort(entries, function(entry) entry.size[0] * entry.size[2]);
local sites = std.flattenArrays([family.sites for family in families]);
local streets = [
  [place('village_shop', shop.size, { style: 'village_shop_render' })]
  + smallToLarge([site(entry) for entry in sites if tall(entry)]),
  [place('rural_garage', garage.size, { style: 'rural_outbuilding' }), place('workshop_hall', hall.size, { storeys: 1 })]
  + smallToLarge([site(entry) for entry in sites if !tall(entry)]),
];
local ground = 21;
local gap = 6;
// Sizes are in blocks, two to the metre.
local metres(blocks) = std.ceil(blocks / 2);
// A street's road runs 2 to 8 m in front of the fronts, so the deepest building keeps a gap to the next road.
local streetEvery = std.foldl(std.max, [metres(entry.size[2]) for entry in std.flattenArrays(streets)], 0) + gap + 8;
local street(entries, z) = std.foldl(
  function(row, entry) {
    x: row.x + metres(entry.size[0]) + gap,
    buildings: row.buildings + [entry.building { position: [row.x, ground, z], rotation: 0 }],
  },
  entries,
  { x: 0, buildings: [] }
);
local rows = [street(streets[index], index * streetEvery) for index in std.range(0, std.length(streets) - 1)];
local east = std.foldl(std.max, [row.x for row in rows], 0);
{
  layouts: [{
    id: 'workSitesLook',
    demo: true,
    // The sites stand empty, so the walk goes to judging them and not to fighting their occupants.
    authoredMarkers: false,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -12, z0: -16, x1: east + 12, z1: std.length(rows) * streetEvery },
    ground: ground,
    terrain: [],
    tracks: [
      { points: [[-8, index * streetEvery - 5], [east + 8, index * streetEvery - 5]], width: 6, surface: 'asphalt' }
      for index in std.range(0, std.length(rows) - 1)
    ] + [{ points: [[-8, -5], [-8, (std.length(rows) - 1) * streetEvery - 5]], width: 6, surface: 'asphalt' }],
    buildings: std.flattenArrays([row.buildings for row in rows]),
    // On the first street's road at the village shop, facing east along the sites of more than one storey.
    player: { position: [metres(shop.size[0]) + gap / 2, ground + 0.5, -5], bearing: 90 },
    actors: [],
    woodlands: [],
  }],
}
