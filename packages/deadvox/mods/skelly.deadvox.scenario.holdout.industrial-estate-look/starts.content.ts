import { day } from '../../../../tools/content/lib/start-kit.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };
import { chainLinkRing, doorwayAt, gateAt } from '../skelly.deadvox.scenario.holdout/holdout-perimeter.ts';
import mapLook from '../skelly.deadvox.scenario.holdout.map-look/starts.content.ts';
import { metalworks } from '../skelly.deadvox.work-sites/industry.ts';
import { thing } from '../skelly.deadvox.work-sites/things.ts';

// Keep the bearers but not another guaranteed load of sheet metal.
const works = metalworks('estate_metalworks', ['work_site_brick'], thing('sheet_metal_stack', 1));
const { waves: _waves, ...land } = holdout.scenarios[0]!;
const campus = land.asks.find((ask) => ask.id === 'research_campus')!;
const { count, actors } = land.asks
  .find((ask) => ask.kind === 'fill')!
  .mix!.find((row) => row.pool === 'holdout_high_value')!.occupants;
const size: [number, number] = [64, 64];
const estate = {
  id: 'industrial_estate',
  kind: 'compound',
  size,
  cellMetres: campus.cellMetres,
  distance: campus.distance,
  occupants: { count, actors },
  children: [
    {
      id: 'freight',
      template: 'industry_freight_warehouse_build',
      style: 'work_site_sheet',
      at: [12, 9],
      rotation: 180,
    },
    { id: 'works', template: works.assembly.id, at: [46, 9], rotation: 270 },
    { id: 'scrap', template: 'industry_scrap_yard_build', style: 'work_site_sheet', at: [43, 46], rotation: 0 },
    { id: 'fuel', template: 'industry_fuel_depot_build', style: 'work_site_block', at: [5, 42], rotation: 90 },
    ...chainLinkRing('', [0, 0], size, [gateAt('main_gate', 's', 3), gateAt('service_gate', 'e', 5)]),
    ...chainLinkRing(
      'dispatch_',
      [8, 4],
      [32, 32],
      [gateAt('dispatch_gate', 's', 2, 'perimeter'), doorwayAt('dispatch_staff', 'e', 3)],
    ),
  ],
};

// Keep the ordinary land's join order and let tracks follow the fill as before.
const index = land.asks.findIndex((ask) => ask.id === 'roads');
const main = land.asks[index]!;
const roads = main.roads!.map((road) =>
  road.id === 'dirt' ? { ...road, joins: [...road.joins, { kind: 'ask', ask: estate.id }] } : road,
);
const asks = [...land.asks.slice(0, index), estate, { ...main, roads }, ...land.asks.slice(index + 1)];

export default {
  furniture: works.furniture,
  mapPieces: works.mapPieces,
  mapAssemblies: works.mapAssemblies,
  scenarios: [{ ...land, asks, eventRules: [], start: { ask: estate.id } }],
  starts: [
    { ...mapLook.starts[0]!, id: 'holdout_industrial_estate_look', startTimeGameTimeOfDay: day.noonGameTimeOfDay },
  ],
};
