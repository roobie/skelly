// The land's destinations beyond the few the scenario places by hand: one in most cells, a handful of them worth a
// long trip. Why the classes, their counts and their occupants are content: `packages/deadvox/docs/holdout.md`,
// "A landscape of destinations".
local ref(kind, id, style=null) = { kind: kind, id: id } + (if style == null then {} else { style: style });
local site(id) = ref('assembly', id);
local pool(id, rows) = { id: id, choices: rows };
// Who stands around a destination. The classes rise from a straggler or none to a crowd with its specialists, and
// none brings workers, for the reason in `packages/deadvox/docs/holdout.md`, "A landscape of destinations".
local crowd(count, actors) = { count: count, withinMetres: 8, actors: actors };
local occupants = {
  quiet: crowd([0, 2], [{ actor: 'shambler', weight: 4 }, { actor: 'crawler', weight: 1 }]),
  moderate: crowd([1, 4], [
    { actor: 'shambler', weight: 4 },
    { actor: 'farmer_shambler', weight: 2 },
    { actor: 'crawler', weight: 1 },
    { actor: 'runner', weight: 1 },
  ]),
  // The moderate crowd without its farmers, who belong to the farms and not to the trades' small posts.
  posts: crowd([1, 4], [
    { actor: 'shambler', weight: 4 },
    { actor: 'crawler', weight: 1 },
    { actor: 'runner', weight: 1 },
  ]),
  busy: crowd([3, 7], [
    { actor: 'shambler', weight: 3 },
    { actor: 'runner', weight: 2 },
    { actor: 'crawler', weight: 1 },
    { actor: 'acid_zombie', weight: 1 },
  ]),
  intense: crowd([6, 12], [
    { actor: 'shambler', weight: 4 },
    { actor: 'runner', weight: 2 },
    { actor: 'acid_zombie', weight: 1 },
    { actor: 'brute_shambler', weight: 1 },
  ]),
};
// A class's cells lean away from the shelter, so the first days' trips are short and the best finds are far.
local beyond(near, full) = { from: 'shelter', curve: [[near, 0], [full, 1], [800, 1]] };
{
  beyond:: beyond,
  // The crowd of the fill's row that draws from `from`, as a compound's yard takes it.
  yardOf(from):: local crowd = [row.occupants for row in $.fill.mix if row.pool == from][0];
    { count: crowd.count, actors: crowd.actors },
  pools: [
    // The land's two great prizes, the one armoury and the one closed laboratory, stand in its large sites, so this
    // pool holds neither.
    pool('holdout_very_high_value', [
      { ref: site('military_supply_depot'), weight: 2, atMost: 1 },
      { ref: site('medical_health_centre'), weight: 2, atMost: 1 },
      { ref: site('industry_freight_warehouse'), weight: 2, atMost: 1 },
      { ref: site('industry_metalworks'), weight: 2, atMost: 1 },
      { ref: site('industry_fuel_depot'), weight: 2, atMost: 1 },
      { ref: site('construction_contractors_depot'), weight: 2, atMost: 1 },
      { ref: ref('template', 'workshop_hall'), weight: 1, atMost: 1 },
    ]),
    pool('holdout_high_value', [
      { ref: site('military_barrack_block'), weight: 2, atMost: 2 },
      { ref: site('medical_clinic'), weight: 2, atMost: 2 },
      { ref: site('laboratory_field_station'), weight: 1, atMost: 1 },
      { ref: site('industry_machine_shop'), weight: 2, atMost: 2 },
      { ref: site('industry_scrap_yard'), weight: 2, atMost: 2 },
      { ref: site('industry_sawmill'), weight: 2, atMost: 2 },
      { ref: site('industry_fuel_store'), weight: 2, atMost: 2 },
      { ref: site('construction_materials_store'), weight: 2, atMost: 2 },
      { ref: site('construction_building_site'), weight: 2, atMost: 2 },
      // A village has one police station, and its armoury is the only police stock the land has.
      { ref: site('rural_police_plot'), weight: 2, atMost: 1 },
      { ref: ref('assembly', 'village_shop'), weight: 2, atMost: 2 },
      { ref: ref('template', 'workshop_parts_store'), weight: 1, atMost: 1 },
      { ref: ref('template', 'workshop_yard'), weight: 1, atMost: 1 },
      { ref: ref('template', 'workshop_office'), weight: 1, atMost: 1 },
    ]),
    pool('holdout_small_works', [
      { ref: site('construction_site_office'), weight: 2, atMost: 3 },
      { ref: site('military_checkpoint'), weight: 2, atMost: 3 },
      { ref: site('medical_aid_post'), weight: 2, atMost: 3 },
      { ref: site('industry_goods_shed'), weight: 2, atMost: 3 },
      { ref: site('laboratory_survey_office'), weight: 1, atMost: 2 },
      { ref: site('rural_medical_plot'), weight: 2, atMost: 2 },
      // One rural substation feeds a land of this size, and its yard is the sight of it.
      { ref: site('rural_substation_plot'), weight: 1, atMost: 1 },
    ]),
    pool('holdout_small_finds', [
      { ref: ref('template', 'forest_shack'), weight: 2 },
      { ref: ref('template', 'hunting_hut'), weight: 2 },
      { ref: ref('template', 'small_campsite'), weight: 2 },
      { ref: ref('template', 'field_well'), weight: 1 },
      { ref: ref('template', 'wayside_wreck'), weight: 2 },
      { ref: ref('template', 'small_wood_lot'), weight: 2 },
      { ref: ref('template', 'small_army_tent'), weight: 1 },
    ]),
  ],
  // The edge of the land's grid of destination cells, which the fill fills and a large site takes whole cells of.
  cellMetres:: 100,
  fill: {
    kind: 'fill',
    id: 'land',
    cellMetres: $.cellMetres,
    mix: [
      { pool: 'holdout_very_high_value', count: 3, distance: beyond(250, 350), occupants: occupants.intense },
      { pool: 'holdout_high_value', count: 10, distance: beyond(150, 250), occupants: occupants.busy },
      { pool: 'holdout_small_works', count: 10, occupants: occupants.posts },
      { pool: 'rural_plots', count: 16, occupants: occupants.moderate },
    ],
    rest: { pool: 'holdout_small_finds', emptyShare: 0.1, occupants: occupants.quiet },
  },
}
