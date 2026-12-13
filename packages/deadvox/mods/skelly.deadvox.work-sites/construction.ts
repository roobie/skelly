// Construction sites: where a building was going up when everything stopped, so they hold materials and tools.
import type { BriefBase, BuildingBrief, Face, Tier } from '../../../../tools/content/lib/map-types.ts';
import type { Site } from './site-kit.ts';
import * as kit from './site-kit.ts';
import * as t from './things.ts';

const brief: BriefBase = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
// `styles` lists the looks the site is built in, its own first; see `site-kit.ts`, `site`.
const site = (id: string, briefId: string, tier: Tier, styles: string[]) => ({
  id,
  brief: briefId,
  usage: ['Industrial'],
  tier,
  styles,
});
const worker = t.spawn('worker_shambler');
const boards = t.thing('board_stack', 1, 'n', { items: [{ item: 'wooden_plank', count: 24 }] });
const sheets = t.thing('sheet_metal_stack', 1, null, {
  items: [
    { item: 'sheet_metal', count: 12 },
    { item: 'sheet_metal_small', count: 6 },
  ],
});
const cement = (facing: Face = 'n') => t.thing('site_cement_pallet', 2, facing);
const planTable = t.stocked('site_plan_table', 2, 'desk');

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'site_office',
    plot: { along: 16, depth: 14 },
    styles: ['work_site_timber', 'work_site_sheet'],
    program: {
      office: {
        purpose: "The foreman's desk, the drawings and the day's paperwork, with the hand tools kept under lock.",
        serves: ['storage'],
      },
    },
    references: [
      'Timber and sheet-steel site huts of 1970s and 1980s building sites in Germany, Sweden and Finland: one room on ' +
        'skids or a thin slab, a door and a window on the long side.',
    ],
    facade: 'A low hut with one door and one window on its long side, plain boards or ribbed sheet to the eaves.',
    cover: 'Thin walls and one door: a place to search fast, not to hold. The window looks over the ground in front.',
  },
  {
    ...brief,
    id: 'building_site',
    plot: { along: 34, depth: 26 },
    storeys: [2, 2],
    styles: ['work_site_block', 'work_site_brick'],
    program: {
      building_floor: {
        purpose:
          'The ground floor of the house going up: blockwork walls and the slab over them, no partitions yet, materials stacked where the trades left them.',
      },
      tool_store: {
        purpose: 'The one room walled off first, used as the lock-up for tools and fixings.',
        serves: ['storage'],
      },
      stair_hut: {
        purpose: 'A roofed hut over the stair on the open first-floor slab, the way up onto it and out of the rain.',
      },
    },
    references: [
      'Self-built and contractor-built houses left part-finished across Yugoslavia, Greece and Poland in the 1970s ' +
        'and 1980s: the ground floor closed in, the first-floor slab poured and its walls a few courses high, ' +
        'scaffold along the front and the mixer in the yard.',
    ],
    facade:
      'A blockwork ground floor behind scaffold, its first-floor walls stopped a few courses up round an open slab, a hut on the slab over the stair.',
    cover:
      'The ground floor has one door; on the slab above the low walls give cover to a crouched body from every side and hide nothing standing.',
  },
];

export const sites: Site[] = [
  // The foreman's hut: the plan table and the desk, the hard hats by the door, a cement pallet left outside.
  kit.site({
    sign: { title: 'SITE OFFICE', text: 'All visitors report here. Hard hats on site.', width: 4, color: '#d9a632' },
    ...site('construction_site_office', 'site_office', 'Tier1', ['work_site_timber', 'work_site_sheet']),
    storeys: [
      {
        id: 'ground',
        rooms: { office: [5, 4] },
        plan: [
          ',,,::::,,,,,,,',
          '####DD#WWW#,,,',
          '#h..__...k#,,,',
          '#h..__....#,cc',
          '#...__pppp#,cc',
          '#...__pppp#,cc',
          '#...__pppp#,,,',
          '#ttt.z....#,,,',
          '#ttt..SSSS#,,,',
          '###########,,,',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      p: planTable,
      t: t.desk('desk', 's'),
      h: t.thing('site_hard_hat_rack', 4, 'e'),
      S: t.shelf('building_tools'),
      k: t.thing('key_box', 1),
      c: t.outdoors(cement('e')),
      z: worker,
    },
    entrance: [5, 3],
  }),
  // A roller door beside the man door, cement and timber stacked inside it, the shelving along the back.
  kit.site({
    sign: { title: 'BUILDING MATERIALS', text: 'Trade counter inside.', width: 6, color: '#d9a632' },
    ...site('construction_materials_store', 'lock_up_store', 'Tier2', [
      'work_site_sheet',
      'work_site_block',
      'work_site_brick',
      'work_site_timber',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { stores_floor: [11, 6] },
        plan: [
          ',,,,,,,,,::::,,,,,',
          '##RRRRRR##DD#WWW##',
          '#.........__bbmmm#',
          '#.........__bbmmm#',
          '#.........__bbmmm#',
          '#.........__bb...#',
          '#.______________.#',
          '#.______________.#',
          '#cccccc.z.__.ccc.#',
          '#cccccc...__.ccc.#',
          '#.SS.SS...__.TTUU#',
          '##################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      R: { ...t.thing('workshop_roller_door', 5), wall: true },
      b: boards,
      m: sheets,
      c: cement(),
      S: t.shelf('site_construction_stock'),
      T: t.shelf('building_tools'),
      U: t.shelf('building_materials'),
      z: worker,
    },
    entrance: [11, 3],
  }),
  // The ground floor closed in with the tool store walled off; above it the slab, three courses of wall and the
  // hut over the stair. Scaffold along the front; the mixer, cement, timber and the skip in the yard.
  kit.site({
    sign: { title: 'BUILDING SITE', text: 'Hard hats must be worn beyond this point.', width: 4, color: '#d9a632' },
    ...site('construction_building_site', 'building_site', 'Tier2', ['work_site_block', 'work_site_brick']),
    storeys: [
      {
        id: 'ground',
        height: 6,
        stair: { climb: 'e' },
        rooms: { building_floor: [10, 14], tool_store: [22, 10] },
        legend: {
          D: t.door(),
          W: t.window(),
          C: t.column(6),
          B: t.outdoors(t.thing('site_scaffold_bay', 8)),
          M: { ...t.outdoors(t.thing('site_concrete_mixer', 3)), pad: true },
          c: t.outdoors(cement()),
          K: t.outdoors(t.stocked('site_skip', 3, 'site_construction_stock')),
          n: { ...t.outdoors(boards), pad: true },
          y: t.outdoors(worker),
          b: boards,
          p: cement(),
          m: sheets,
          S: t.shelf('building_tools', 'w'),
          k: t.crate('building_parts'),
          T: t.shelf('site_construction_stock'),
          z: worker,
        },
        plan: [
          ',,,,,,,,,,,,,,::::,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,;;;y,,,,,,,,,,,,,,',
          ',,,,,,BBBBBBBB;;;;BBBBBBBB,,,,,,',
          ',,,,,,BBBBBBBB;;;;BBBBBBBB,,,,,,',
          ',,,,,,###WWW###DD###WWW###,,,,,,',
          ',,,,,,#........__.#kk...S#,,,,,,',
          ',,,,,,#.bbppp..__.#kk...S#,KKKK,',
          ',MMM,,#.bbppp.z__.#......#,KKKK,',
          ',MMM,,#.bb...C.__.#..__.S#,KKKK,',
          ',MMM,,#.bbppp..__.#..__.S#,KKKK,',
          ',,,,,,#...ppp..__.#TT__..#,KKKK,',
          ',ccc,,#........__.###oo###,KKKK,',
          ',ccc,,#_________________.#,KKKK,',
          ',,,,,,#_________________.#,,,,,,',
          ',,,,,,#__....C.....C..mmm#,,,,,,',
          ',,,,,,#__sssssss......mmm#,,nn,,',
          ',,,,,,#__sssssss......mmm#,,nn,,',
          ',,,,,,####################,,nn,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,nn,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
        ],
      },
      {
        id: 'upper',
        rooms: { stair_hut: [16, 16] },
        legend: { w: t.course(3), r: t.rail() },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,wwwwwwww****wwwwwwww,,,,,,',
          ',,,,,,w******************w,,,,,,',
          ',,,,,,w******************w,,,,,,',
          ',,,,,,w******************w,,,,,,',
          ',,,,,,*******************w,,,,,,',
          ',,,,,,*******************w,,,,,,',
          ',,,,,,w*******************,,,,,,',
          ',,,,,,w*******************,,,,,,',
          ',,,,,,w******************w,,,,,,',
          ',,,,,,############*******w,,,,,,',
          ',,,,,,#rrrrrrrr__o*******w,,,,,,',
          ',,,,,,#rrssssss__o*******w,,,,,,',
          ',,,,,,#rrssssss__#*******w,,,,,,',
          ',,,,,,############wwwwwwww,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
        ],
      },
    ],
    entrance: [16, 7],
  }),
  // A fenced yard with the crane truck and the skip; the materials hall on columns, and the work room under the
  // office, which its own flight reaches.
  kit.site({
    sign: { title: 'DEPOT', text: 'Plant hire and contractors.', width: 4, color: '#d9a632' },
    ...site('construction_contractors_depot', 'works_depot', 'Tier3', [
      'work_site_block',
      'work_site_brick',
      'work_site_sheet',
      'work_site_render',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        stair: { climb: 'e' },
        rooms: { yard: [16, 6], stores_hall: [17, 15], work_room: [26, 14] },
        legend: {
          D: t.door(),
          E: t.door(),
          W: t.window(),
          F: t.fence,
          C: t.column(6),
          H: t.outdoors(t.thing('site_hulk_crane_truck', 4, 'e')),
          K: t.outdoors(t.stocked('site_skip', 3, 'site_construction_stock', 'e')),
          q: t.outdoors(t.stocked('site_pallet_stack', 3, 'building_materials')),
          b: boards,
          m: sheets,
          c: t.crate('site_construction_stock'),
          p: t.stocked('site_pallet_stack', 3, 'building_materials'),
          S: t.shelf('building_tools', 's'),
          T: t.shelf('site_construction_stock', 's'),
          U: t.shelf('building_materials', 's'),
          w: t.thing('workbench', 2),
          V: t.shelf('building_tools', 'w'),
          y: worker,
          z: worker,
        },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,',
          'FFFFFFFFFFFFFFF;;;;FFFFFFFFFFFFFFF',
          'F,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,F',
          'F,,,,,,,,,,,,,,;;;;,,,KKKKKKK,,,,F',
          'F,HHHHHHHHHHHH,;;;;,,,KKKKKKK,,,,F',
          'F,HHHHHHHHHHHH,;;;;,,,KKKKKKK,,,,F',
          'F,HHHHHHHHHHHH,;;;;,,,KKKKKKK,,,,F',
          'F,HHHHHHHHHHHH,;;;;,,,,,,,,,,,,,,F',
          'F,,,,,,,,,,,,,,;;;;,,,,,qqq,qqq,,F',
          'F,,,,,,,,,,,,,,;;;;,,,,,qqq,qqq,,F',
          'F,,,,,,,,,,,,,,;;;;;;;;;;;;,,,,,,F',
          'F,,,,,,,,,,,,,,;;;;;;;;;;;;,,,,,,F',
          '#####WWW##WWW###DD#######EE#######',
          '#bb.bb.mmm.mmm..__..#....__.www..#',
          '#bb.bb.mmm.mmm..__..#....__.www..#',
          '#bb.bb.mmm.mmm..__..#....__......#',
          '#bb.bb..C.....C.__..#....__......#',
          '#.........y.....__..#....__.www..#',
          '#.._________________#....__.www..#',
          '#.._________________#....__......#',
          '#...............__..#....__...z.V#',
          '#cc.cc..Cppp..C.__..#______.....V#',
          '#cc.cc...ppp....__..#______......#',
          '#...............__..#__sssssss...#',
          '#SS.TT..UU..SS..__..#__sssssss...#',
          '##################################',
        ],
      },
      {
        id: 'office',
        rooms: { office: [30, 20] },
        legend: {
          N: t.window(),
          E: t.window('e'),
          r: t.rail(),
          t: t.desk('desk', 's'),
          p: planTable,
          V: t.shelf('building_parts', 'w'),
          z: worker,
        },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          '********************###NNN##NNN###',
          '********************#...........V#',
          '********************#...........V#',
          '********************#.ttt..pppp..#',
          '********************#.ttt..pppp..E',
          '********************#......pppp..E',
          '********************#............E',
          '********************#....z...____#',
          '********************#........____#',
          '********************#........____#',
          '********************#.rrrrrrr____#',
          '********************#.rssssss___.#',
          '********************#.rssssss___.#',
          '********************##############',
        ],
      },
    ],
    entrance: [17, 14],
  }),
];
