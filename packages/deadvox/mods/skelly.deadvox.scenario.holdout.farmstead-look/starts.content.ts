import { day } from '../../../../tools/content/lib/start-kit.ts';
import holdout from '../skelly.deadvox.scenario.holdout/holdout.json' with { type: 'json' };
import { gateAt, woodFenceRing } from '../skelly.deadvox.scenario.holdout/holdout-perimeter.ts';
import mapLook from '../skelly.deadvox.scenario.holdout.map-look/starts.content.ts';
import { briefs, sites } from './barns.ts';

const { waves: _waves, ...land } = holdout.scenarios[0]!;
const fill = land.asks.find(({ kind }) => kind === 'fill')!;
const { actors, count } = fill.mix!.find(({ pool }) => pool === 'rural_plots')!.occupants;
const size: [number, number] = [64, 64];
// The apron before the barns and the lane along the cross barn's front, each a run of the one curated patch.
const gravel = [
  ...[24, 30].flatMap((x) => [39, 45, 51].map((z) => ({ x, z, id: `apron_${x}_${z}` }))),
  ...[16, 22, 28].map((x) => ({ x, z: 33, id: `lane_${x}` })),
].map(({ id, x, z }) => ({ id, template: 'farm_gravel_patch', at: [x, z] as [number, number], rotation: 0 }));
const farm = {
  kind: 'compound',
  id: 'farmstead',
  size,
  cellMetres: fill.cellMetres,
  distance: land.asks.find(({ id }) => id === 'research_campus')!.distance,
  occupants: { actors, count },
  children: [
    { id: 'plot', template: 'rural_plot_privy', at: [4, 39], rotation: 90 },
    { id: 'cart', template: 'rural_garage', at: [41, 50], rotation: 0 },
    { id: 'cross', template: 'cross_barn', at: [14, 18], rotation: 180 },
    { id: 'stock', template: 'stock_barn', at: [48, 15], rotation: 270 },
    ...gravel,
    ...woodFenceRing('', [0, 0], size, [
      gateAt('house_gate', 's', 3, 'gate', 'wood_gate'),
      gateAt('drove_gate', 'n', 5, 'gate', 'wood_gate'),
    ]),
    ...woodFenceRing(
      'fold_',
      [36, 8],
      [24, 32],
      [gateAt('fold_head', 'n', 1, 'perimeter', 'wood_gate'), gateAt('fold_foot', 's', 2, 'perimeter', 'wood_gate')],
    ),
  ],
};

// Place the farm before routing so the roads see its reservation and both turned gates.
const main = land.asks.find(({ id }) => id === 'roads')!;
const dirt = main.roads!.find(({ id }) => id === 'dirt')!;
const joined = { ...dirt, joins: [...dirt.joins, { kind: 'ask', ask: farm.id }] };
const network = { ...main, roads: main.roads!.map((road) => (road === dirt ? joined : road)) };
const index = land.asks.indexOf(main);
const asks = [...land.asks.slice(0, index), farm, network, ...land.asks.slice(index + 1)];

export default {
  buildingBriefs: briefs,
  mapPieces: sites.flatMap(({ mapPieces }) => mapPieces),
  mapAssemblies: sites.flatMap(({ mapAssemblies }) => mapAssemblies),
  scenarios: [{ ...land, asks, start: { ask: farm.id }, eventRules: [] }],
  starts: [{ ...mapLook.starts[0]!, id: 'holdoutfarmsteadlook', startTimeGameTimeOfDay: day.noonGameTimeOfDay }],
};
