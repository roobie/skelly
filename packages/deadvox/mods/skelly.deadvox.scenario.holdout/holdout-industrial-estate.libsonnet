// Holdout's industrial estate: civilian trades sharing a freight court behind a chain-link fence. Why a large site is a
// compound, and why this one may be absent from a run: `packages/deadvox/docs/holdout.md`, "Large sites".
local perimeter = import 'holdout-perimeter.libsonnet';
local child(id, template, at, rotation, style=null) =
  { id: id, template: template, at: at, rotation: rotation } + (if style == null then {} else { style: style });
{
  ask(distance, cellMetres, occupants):: {
    kind: 'compound',
    id: 'industrial_estate',
    // The share of runs that have one.
    chance: 0.5,
    cellMetres: cellMetres,
    size: [64, 64],
    distance: distance,
    occupants: occupants,
    children: [
      child('freight', 'industry_freight_warehouse_build', [12, 9], 180, 'work_site_sheet'),
      child('works', 'estate_metalworks', [46, 9], 270),
      child('scrap', 'industry_scrap_yard_build', [43, 46], 0, 'work_site_sheet'),
      child('fuel', 'industry_fuel_depot_build', [5, 42], 90, 'work_site_block'),
      child('fencing', 'estate_fence_stock', [45, 28], 0) + { part: 'feature' },
    ] + perimeter.ring('', perimeter.chainLink, [0, 0], self.size, [
      // The main gate first, so a start stands there, and the service gate beside the works.
      perimeter.gateAt('main_gate', 's', 3),
      perimeter.gateAt('service_gate', 'e', 5),
    ]) + perimeter.ring('dispatch_', perimeter.chainLink, [8, 4], [32, 32], [
      perimeter.gateAt('dispatch_gate', 's', 2, part='perimeter'),
      perimeter.doorwayAt('dispatch_staff', 'e', 3),
    ]),
  },
}
