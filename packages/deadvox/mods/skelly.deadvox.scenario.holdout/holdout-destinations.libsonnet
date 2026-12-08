// The land's destinations beyond the few the scenario places by hand: one in most cells, a handful of them worth a
// long trip. Why the classes, their counts and their occupants are content: `packages/deadvox/docs/holdout.md`,
// "A landscape of destinations".
local ref(kind, id, style=null) = { kind: kind, id: id } + (if style == null then {} else { style: style });
local outbuilding(id) = ref('assembly', id, 'rural_outbuilding');
local pool(id, rows) = { id: id, choices: rows };
// Who stands around a destination. The classes rise from a straggler or none to a crowd with its specialists.
local crowd(count, actors) = { count: count, withinMetres: 8, actors: actors };
local occupants = {
  quiet: crowd([0, 2], [{ actor: 'shambler', weight: 4 }, { actor: 'crawler', weight: 1 }]),
  moderate: crowd([1, 4], [
    { actor: 'shambler', weight: 4 },
    { actor: 'farmer_shambler', weight: 2 },
    { actor: 'crawler', weight: 1 },
    { actor: 'runner', weight: 1 },
  ]),
  busy: crowd([3, 7], [
    { actor: 'shambler', weight: 3 },
    { actor: 'worker_shambler', weight: 3 },
    { actor: 'runner', weight: 2 },
    { actor: 'acid_zombie', weight: 1 },
  ]),
  intense: crowd([6, 12], [
    { actor: 'worker_shambler', weight: 3 },
    { actor: 'shambler', weight: 2 },
    { actor: 'runner', weight: 2 },
    { actor: 'acid_zombie', weight: 1 },
    { actor: 'brute_shambler', weight: 1 },
  ]),
};
// A class's cells lean away from the shelter, so the first days' trips are short and the best finds are far.
local beyond(near, full) = { from: 'shelter', curve: [[near, 0], [full, 1], [800, 1]] };
{
  pools: [
    pool('holdout_very_high_value', [{ ref: ref('template', 'workshop_hall'), weight: 1 }]),
    pool('holdout_high_value', [
      { ref: ref('assembly', 'village_shop'), weight: 3 },
      { ref: ref('template', 'workshop_parts_store'), weight: 2 },
      { ref: ref('template', 'workshop_yard'), weight: 2 },
      { ref: ref('template', 'workshop_office'), weight: 1 },
    ]),
    pool('holdout_small_finds', [
      { ref: ref('template', 'forest_shack'), weight: 2 },
      { ref: ref('template', 'hunting_hut'), weight: 2 },
      { ref: ref('template', 'small_campsite'), weight: 2 },
      { ref: ref('template', 'field_well'), weight: 1 },
      { ref: ref('template', 'wayside_wreck'), weight: 2 },
      { ref: ref('template', 'small_wood_lot'), weight: 2 },
      { ref: ref('template', 'small_army_tent'), weight: 1 },
      { ref: outbuilding('rural_garage'), weight: 2 },
    ]),
  ],
  fill: {
    kind: 'fill',
    id: 'land',
    cellMetres: 100,
    mix: [
      { pool: 'holdout_very_high_value', count: 5, distance: beyond(250, 350), occupants: occupants.intense },
      { pool: 'holdout_high_value', count: 10, distance: beyond(150, 250), occupants: occupants.busy },
      { pool: 'rural_plots', count: 25, occupants: occupants.moderate },
    ],
    rest: { pool: 'holdout_small_finds', emptyShare: 0.1, occupants: occupants.quiet },
  },
}
