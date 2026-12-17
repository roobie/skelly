import { day } from '../../../../tools/content/lib/start-kit.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };
import { chainLinkRing, doorwayAt, gateAt } from '../skelly.deadvox.scenario.holdout/holdout-perimeter.ts';
import mapLook from '../skelly.deadvox.scenario.holdout.map-look/starts.content.ts';
import { buildingSite, contractorsDepot } from '../skelly.deadvox.work-sites/construction.ts';

const sites = [buildingSite('yard_shell', ['work_site_block']), contractorsDepot('yard_depot', ['work_site_sheet'])];

const { waves: _waves, ...land } = holdout.scenarios[0]!;
const fill = land.asks.find(({ kind }) => kind === 'fill')!;
const { actors } = fill.mix!.find(({ pool }) => pool === 'holdout_high_value')!.occupants;
// Clearing the yard is the construction jackpot, so it holds well more of the ordinary garrison than a high-value site.
const count: [number, number] = [14, 22];
const size: [number, number] = [64, 64];
const yard = {
  kind: 'compound',
  id: 'construction_yard',
  size,
  cellMetres: fill.cellMetres,
  distance: land.asks.find(({ id }) => id === 'research_campus')!.distance,
  occupants: { actors, count },
  children: [
    { id: 'shell', template: 'yard_shell', at: [16, 15], rotation: 180 },
    { id: 'depot', template: 'yard_depot', at: [41.5, 12], rotation: 180 },
    {
      id: 'checkin',
      template: 'construction_site_office_build',
      style: 'work_site_timber',
      at: [15, 49],
      rotation: 90,
    },
    { id: 'plans', template: 'construction_site_office_build', style: 'work_site_sheet', at: [30, 44], rotation: 270 },
    { id: 'stockyard', template: 'construction_laydown', at: [42, 30], rotation: 0 },
    ...chainLinkRing('', [0, 0], size, [gateAt('delivery', 'e', 4), gateAt('staff', 's', 3)]),
    ...chainLinkRing('works_', [8, 8], [32, 32], [doorwayAt('wicket', 's', 2), gateAt('laydown', 'e', 3, 'perimeter')]),
  ],
};

// Reserve the yard before routing so the roads see both turned gates.
const main = land.asks.find(({ id }) => id === 'roads')!;
const dirt = main.roads!.find(({ id }) => id === 'dirt')!;
const joined = { ...dirt, joins: [...dirt.joins, { kind: 'ask', ask: yard.id }] };
const network = { ...main, roads: main.roads!.map((road) => (road === dirt ? joined : road)) };
const index = land.asks.indexOf(main);
const asks = [...land.asks.slice(0, index), yard, network, ...land.asks.slice(index + 1)];

export default {
  furniture: sites.flatMap(({ furniture }) => furniture),
  mapPieces: sites.flatMap(({ mapPieces }) => mapPieces),
  mapAssemblies: sites.flatMap(({ mapAssemblies }) => mapAssemblies),
  scenarios: [{ ...land, asks, start: { ask: yard.id }, eventRules: [] }],
  starts: [{ ...mapLook.starts[0]!, id: 'holdoutconstructionlook', startTimeGameTimeOfDay: day.noonGameTimeOfDay }],
};
