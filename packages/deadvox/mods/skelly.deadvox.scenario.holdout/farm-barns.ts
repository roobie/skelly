import type { BriefBase, BuildingBrief } from '../../../../tools/content/lib/map-types.ts';
import { site } from '../skelly.deadvox.work-sites/site-kit.ts';
import * as t from '../skelly.deadvox.work-sites/things.ts';

const rural: BriefBase = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'postwar', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
const cross = { id: 'cross_barn', styles: ['work_site_timber'] };
const stock = { id: 'stock_barn', styles: ['work_site_sheet'] };
export const briefs: BuildingBrief[] = [
  {
    ...rural,
    ...cross,
    plot: { along: 40, depth: 28 },
    program: {
      passage: { purpose: 'A high drive between two banks of bagged produce.', serves: ['storage'] },
      stack_way: { purpose: 'An open yard for loading from both sides of the drive.' },
    },
    references: [
      'National Park Service, Preservation Brief 20: the central passage between storage bays.',
      'Weald & Downland Living Museum, Barn from Cowfold: separate cattle and stack yards.',
    ],
    facade: 'Tall boarded front with an open bay framing the yard beyond.',
    cover: 'Stacks screen a crouched walker in the wings but leave the drive exposed.',
  },
  {
    ...rural,
    ...stock,
    plot: { along: 36, depth: 16 },
    program: {
      stall: { purpose: 'A row of stalls opening onto the fold.' },
      cross_way: { purpose: 'A feeding passage with sacks along the back wall.', serves: ['storage'] },
    },
    references: [
      'Weald & Downland Living Museum, Barn from Cowfold: open-sided cattle shelter.',
      'FAO, Farm structures in tropical climates, chapter 8: livestock buildings grouped apart from the dwelling.',
    ],
    facade: 'A low sheet roof over repeated open stalls.',
    cover: 'Low rails divide the stalls without hiding the length of the passage.',
  },
];

export const sites = [
  site({
    ...cross,
    brief: cross.id,
    usage: ['Residential'],
    tier: 'Tier1',
    entrance: [20, 2],
    legend: {
      C: t.column(9),
      a: t.thing('site_sack_stack', 3),
      b: t.thing('site_sack_stack', 3),
      c: t.crate('junk'),
      p: t.outdoors(t.thing('site_pallet_stack', 3)),
      q: t.outdoors(t.thing('site_sack_stack', 3)),
    },
    storeys: [
      {
        id: 'ground',
        height: 9,
        rooms: { passage: [20, 9], stack_way: [20, 25] },
        plan: [
          '################________################',
          '#...............________...............#',
          '#..aaa..........________..........bbb..#',
          '#..aaa..........________..........bbb..#',
          '#...............________...............#',
          '#......C.......C________C.......C......#',
          '#...............________...............#',
          '#...............________...............#',
          '#.____________________________________.#',
          '#.____________________________________.#',
          '#......C.......C________C.......C......#',
          '#...............________...............#',
          '#.........cc....________...............#',
          '#.........cc....________...............#',
          '#...............________...............#',
          '#......C.......C________C.......C......#',
          '#...............________...............#',
          '#...bbb.........________......aaa......#',
          '#...bbb.........________......aaa......#',
          '################________################',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
          ',,,ppp,,qqq,,,,,;;;;;;;;,,,,,,,ppp,,,,,,',
          ',,,ppp,,qqq,,,,,;;;;;;;;,,,,,,,ppp,,,,,,',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,;;;;;;;;,,,,,,,,,,,,,,,,',
        ],
      },
    ],
  }),
  site({
    ...stock,
    brief: stock.id,
    usage: ['Residential'],
    tier: 'Tier1',
    entrance: [15, 2],
    legend: { C: t.column(6), r: t.rail(2), a: t.thing('site_sack_stack', 3), c: t.crate('junk') },
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { stall: [15, 4], cross_way: [21, 8] },
        plan: [
          'C.....C.....C.__..C.....C.....C....C',
          '#.....r.....r.__..r.....r.....r....#',
          '#.....r.....r.__..r.....r.....r....#',
          '#.....r.....r.__..r.....r.....r....#',
          '#.....r.....r.__..r.....r.....r....#',
          '#.....C.....C.__..C.....C.....C....#',
          '____________________________________',
          '____________________________________',
          '____________________________________',
          '____________________________________',
          '#.....C.....C.....C.....C.....C....#',
          '#..................................#',
          '#..aaa..........cc..........aaa....#',
          '#..aaa..........cc..........aaa....#',
          '#..................................#',
          '####################################',
        ],
      },
    ],
  }),
];
