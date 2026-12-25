local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local plant = site.plant;
// Holdout's stores roll their stock, so the look stocks its own: a spare for every part a seed can fail, what makes
// another and the tools that fit them.
local spares = [
  { item: 'exciter_brush_set', condition: 1 },
  { item: 'governor_linkage', condition: 1 },
  { item: 'field_fuse', count: 2 },
];
local inputs = [
  { item: 'aa_battery', count: 2 },
  { item: 'copper_wire', count: 2 },
  { item: 'small_spring', count: 2 },
  { item: 'fastener_pack', count: 1 },
  { item: 'scrap_steel', count: 2 },
  { item: 'sheet_steel_small', count: 1 },
  { item: 'electrical_tape', count: 1 },
  { item: 'fuse', count: 2 },
];
local tools = [
  { item: 'screwdriver', condition: 1 },
  { item: 'adjustable_pliers', condition: 1 },
];
local stores = plant.storesOf('holdout_restoration_stores', plant.stocked {
  S+: { items: spares },
  a+: { items: inputs + tools },
});
// Holdout's own plant with a stocked stores and nothing else: the player starts in the plant and the stores stand a
// short walk away, so a check spends its time on the restoration, not on the trip or the waves.
{
  mapPieces: [stores.racking],
  mapAssemblies: [stores.answer],
  scenario: site.scenario(null) + {
    id: 'holdout_restoration',
    bounds: { x0: -120, z0: -120, x1: 120, z1: 120 },
    // Holdout's landforms are sized to its land, so a look that shrinks its bounds hides the relief.
    relief:: null,
    start: { ask: 'power_plant' },
    asks: [
      { kind: 'place', id: 'power_plant', template: site.plant.plant.id },
      {
        kind: 'place', id: 'plant_stores', template: stores.answer.id,
        distance: { from: 'power_plant', curve: [[0, 0], [15, 1], [30, 1], [40, 0]] },
      },
    ],
    population+: { roaming: [] },
    // Hidden, so the look has no arrival points.
    anchors:: [],
  },
}
