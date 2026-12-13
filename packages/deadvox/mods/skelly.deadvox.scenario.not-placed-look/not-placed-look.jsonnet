// The not-placed looks: what the review map draws and lists when a composed site cannot place what it asks for. Two
// sites, because a fill ask follows every place ask, so a site the game refuses never reaches its fill. Why the map
// draws both: `packages/deadvox/docs/review-map.md`, "Not placed".
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local context = { usage: ['Residential'], tier: 'Tier1' };
local site(id, asks) = {
  id: id,
  kind: 'composedSite',
  outbreakAgeGameHours: 24 * 120,
  decalLimit: 48,
  body: 'player',
  compression: 'player',
  bounds: { x0: -48, z0: -48, x1: 48, z1: 48 },
  ground: 21,
  lootContext: context,
  settlementKind: 'rural',
  start: { ask: 'homestead' },
  placement: { apronMetres: 2, attempts: 400 },
  // Inside one barn cell, half a metre from its north-west corner, so its apron reaches further into the cells west and
  // north of it than a barn in either turn can step aside.
  asks: [{ kind: 'place', id: 'homestead', template: 'roads_homestead', at: [0.5, 0.5] }] + asks,
  links: [],
  guarantee: {},
  population: { authoredMarkers: false },
  anchors: [],
  eventRules: [],
};
local start(id, site) = kit.fixture + kit.notSiteDefault + {
  id: id,
  site: site,
  startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
};
// A barn with its apron fills a cell exactly, so a cell the homestead's apron reaches into has no room for one.
local barnCellMetres = 12;
{
  scenarios: [
    // A shed's rectangle smaller than the barn it asks for, so every seed refuses the site.
    site('refused_look', [{
      kind: 'place', id: 'shed', template: 'roads_barn', within: { x0: 24, z0: 24, x1: 32, z1: 32 },
    }]),
    site('crowded_look', [{
      kind: 'fill', id: 'yards', cellMetres: barnCellMetres, rest: { pool: 'not_placed_barns', emptyShare: 0 },
    }]),
  ],
  mapPools: [{ id: 'not_placed_barns', choices: [{ ref: { kind: 'template', id: 'roads_barn' }, weight: 1 }] }],
  starts: [start('refusedlook', 'refused_look'), start('crowdedlook', 'crowded_look')],
}
