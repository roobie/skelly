// Industry: the works, yards and sheds of a district that made, mended, stored and moved things, so each holds its
// trade's stock.
import type { BriefBase, BuildingBrief, Tier } from '../../../../tools/content/lib/map-types.ts';
import type { Site } from './site-kit.ts';
import * as kit from './site-kit.ts';
import * as t from './things.ts';

const brief: BriefBase = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'postwar', 'central_european', 'nordic'],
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
const bench = t.thing('workbench', 2);
const grinder = t.thing('grinding_wheel', 2);
const sheets = t.thing('sheet_metal_stack', 1, null, { loot: 'sheet_stack_stock' });
const boards = t.stocked('board_stack', 1, 'board_stack_stock');
const pile = t.stocked('workshop_scrap_pile', 1, 'site_machine_stock');

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'machine_shop',
    plot: { along: 20, depth: 15 },
    styles: ['work_site_brick', 'work_site_block', 'work_site_sheet'],
    program: {
      shop_floor: {
        purpose:
          'Benches and grinders down one side, stock on the other, and the racks of tools and parts at the back.',
        serves: ['storage'],
      },
    },
    references: [
      'Jobbing machine shops and smithies of small towns and collective farms, 1950s to 1980s: one brick room, ' +
        'benches under the window, steel stock on the floor and a wall of racking.',
    ],
    facade: 'A brick shed front with a door and a workshop window, soot-dark and plain.',
    cover:
      'Benches at waist height down one side and a clear floor between: a body can crouch behind a bench but not hide.',
  },
  {
    ...brief,
    id: 'scrap_yard',
    plot: { along: 30, depth: 28 },
    styles: ['work_site_sheet', 'work_site_timber', 'work_site_block'],
    program: {
      yard: {
        purpose: 'The fenced yard of stripped vehicles and sorted piles, with a way through to the hut at the back.',
      },
      hut: {
        purpose: "The breaker's hut: the bench where parts were stripped and the shelves of what was worth keeping.",
        serves: ['storage'],
      },
    },
    references: [
      "Vehicle breakers' and scrap merchants' yards of the 1960s to 1980s on the edge of any European town: a " +
        'fenced plot, hulks along one side, piles along the other and a sheet-steel hut at the back.',
    ],
    facade:
      'A chain-link fence with a gate gap, stripped wrecks and scrap piles behind it, and a low hut at the back of the plot.',
    cover: 'The wrecks and the piles break up the yard and hide a crouched body; the hut has one door facing the gate.',
  },
  {
    ...brief,
    id: 'sawmill',
    plot: { along: 28, depth: 16 },
    styles: ['work_site_timber', 'work_site_sheet'],
    program: {
      saw_floor: {
        purpose:
          'The open-sided shed where timber was cut and stacked to season, on a slab under a flat roof on posts.',
        serves: ['storage'],
      },
      office: { purpose: "The closed room at the end of the shed: the tally desk and the saw doctor's shelves." },
    },
    references: [
      'Small rural sawmills and timber yards of Finland, Sweden and Austria, 1950s to 1980s: an open-sided cutting ' +
        'and stacking shed on posts with a boarded office at one end, sawlogs stacked behind it.',
    ],
    facade: 'A roof on posts with stacks of boards and logs showing beneath it, and a boarded room closing one end.',
    cover: 'Open on three sides: the stacks are the only cover, and anything in the shed is seen from far off.',
  },
  {
    ...brief,
    id: 'freight_shed',
    plot: { along: 46, depth: 32 },
    // Two storeys: the office is up a stair on the mezzanine.
    storeys: [2, 2],
    styles: ['work_site_sheet', 'work_site_brick', 'work_site_block'],
    program: {
      loading_floor: {
        purpose:
          'One tall hall on a grid of columns: goods stacked in bays either side of a wide way in, racking along the back.',
        serves: ['storage'],
      },
      office: {
        purpose: "The foreman's office on a mezzanine over the back bay, up its own stair, looking down the hall.",
      },
    },
    references: [
      'Railway goods sheds, co-operative warehouses and haulage depots of the 1950s to 1980s: one large flat-roofed ' +
        'hall on internal columns, roller doors along the long front and an office on a mezzanine at one end.',
    ],
    facade:
      'A long tall front of three roller doors and a man door, two windows beside them and a row of windows high under the roof.',
    cover:
      'A big room with long sightlines and blind bays between the stacks: the columns and crates give cover every few steps, and the mezzanine overlooks the back of the hall.',
  },
];

export const sites: Site[] = [
  // Sacks and pallets of freight either side of the way in, crates at the back and a little shelving.
  kit.site({
    sign: { title: 'GOODS', text: 'Deliveries to the back.', width: 4, color: '#7a2f24' },
    ...site('industry_goods_shed', 'lock_up_store', 'Tier1', [
      'work_site_timber',
      'work_site_sheet',
      'work_site_block',
      'work_site_brick',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { stores_floor: [12, 7] },
        plan: [
          ',,,,,,,,,,::::,,,,,,,,,,',
          '###WWW#####DD#####WWW###',
          '#aaa.aaa...__..aaa.aaa.#',
          '#aaa.aaa...__..aaa.aaa.#',
          '#ppp.......__......ppp.#',
          '#ppp.......__......ppp.#',
          '#..........__..........#',
          '#.____________________.#',
          '#.____________________.#',
          '#.....z....__....z.....#',
          '#cc.cc.....__.....cc.cc#',
          '#cc.cc.....__.....cc.cc#',
          '#......SSUU...TT.......#',
          '########################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      a: t.stocked('site_sack_stack', 3, 'site_freight_goods'),
      p: t.stocked('site_pallet_stack', 3, 'site_freight_goods'),
      c: t.crate('site_freight_goods'),
      S: t.shelf('site_freight_goods'),
      T: t.shelf('shelf'),
      U: t.shelf('junk'),
      z: t.spawn('shambler'),
    },
    entrance: [12, 3],
  }),
  // Drum stacks in the bays either side of the way in, behind a steel door and a blind front.
  kit.site({
    sign: { title: 'FUEL', text: 'No smoking. No naked flames.', width: 4, color: '#d9a632' },
    ...site('industry_fuel_store', 'lock_up_store', 'Tier2', [
      'work_site_block',
      'work_site_sheet',
      'work_site_brick',
      'work_site_timber',
    ]),
    storeys: [
      {
        id: 'ground',
        rooms: { stores_floor: [8, 7] },
        plan: [
          ',,,,,::::,,,,,,,',
          '######DD########',
          '#ddd..__....ddd#',
          '#ddd..__....ddd#',
          '#ddd..__....ddd#',
          '#.....__.......#',
          '#.....________.#',
          '#cc...________.#',
          '#cc..z.....z.kk#',
          '#..SS.TT.UU..kk#',
          '################',
        ],
      },
    ],
    legend: {
      D: t.door('steel_armoury_door'),
      d: t.stocked('site_drum_stack', 3, 'site_fuel_stock'),
      c: t.crate('site_fuel_stock'),
      k: t.crate('site_fuel_stock'),
      S: t.shelf('site_fuel_stock'),
      T: t.shelf('site_fuel_stock'),
      U: t.shelf('building_tools'),
      z: worker,
    },
    entrance: [7, 3],
  }),
  machineShop('industry_machine_shop', ['work_site_brick', 'work_site_block', 'work_site_sheet'], sheets),
  kit.site({
    sign: { title: 'SCRAP YARD', text: 'Cash for cars. Ask in the hut for parts.', width: 6, color: '#7a2f24' },
    ...site('industry_scrap_yard', 'scrap_yard', 'Tier2', ['work_site_sheet', 'work_site_timber', 'work_site_block']),
    storeys: [
      {
        id: 'ground',
        rooms: { yard: [13, 14], hut: [13, 20] },
        plan: [
          ',,,,,,,,,,,::::,,,,,,,,,,,',
          'FFFFFFFFFFF;;;;FFFFFFFFFFF',
          'F,,,,,,,,,,;;;;,,,,,hhhhhF',
          'Fvvvvvuuuuu;;;;pppp,hhhhhF',
          'Fvvvvvuuuuu;;;;pppp,hhhhhF',
          'Fvvvvvuuuuu;;;;pppp,hhhhhF',
          'Fvvvvvuuuuu;;;;,,,,,hhhhhF',
          'Fvvvvvuuuuu;;;;qqqq,hhhhhF',
          'Fvvvvvuuuuu;;;;qqqq,hhhhhF',
          'Fvvvvvuuuuu;;;;qqqq,hhhhhF',
          'Fvvvvvuuuuu;;;;,,,,,hhhhhF',
          'Fvvvvvuuuuu;;;;,,,,,,,,,,F',
          'Fvvvvvuuuuu;;;;,,,,,rrrr,F',
          'F,rr,,,;;;;;;;;;;;;,rrrr,F',
          'F,rr,,,;;;;;;;;;;;;,,,,,,F',
          'F,,,,,,#####DD#####,,,,,,F',
          'F,,,,,,#....__....#,,,,,,F',
          'F,,,,,,#ttt.__.cc.#,,,,,,F',
          'F,,,,,,#ttt.__.cc.#,,,,,,F',
          'F,,,,,,#.________.#,,,,,,F',
          'F,,,,,,#.________.#,,,,,,F',
          'F,,,,,,#SS..z..TT.#,,,,,,F',
          'F,,,,,,############,,,,,,F',
          'FFFFFFFFFFFFFFFFFFFFFFFFFF',
        ],
      },
    ],
    legend: {
      D: t.door(),
      F: t.fence,
      v: t.outdoors(t.vehicle('saloon', 3, 'e', 'yard')),
      h: t.outdoors(t.vehicle('hatchback', 3, 'e', 'yard')),
      // The breaker's pickup is a 4×4: the pickup blueprint is a bed with no cab, chassis or wheels (#2310).
      u: t.outdoors(t.vehicle('classic_4x4', 4, 'e', 'yard')),
      r: t.outdoors(t.thing('site_tyre_stack', 2)),
      p: t.outdoors(pile),
      q: t.outdoors(pile),
      t: bench,
      c: t.crate('garage_stock'),
      S: t.shelf('site_machine_stock'),
      T: t.shelf('garage_stock'),
      z: worker,
    },
    entrance: [13, 17],
  }),
  kit.site({
    sign: { title: 'SAWMILL', text: 'Timber cut to order.', width: 4, color: '#7a2f24', at: [18, 0] },
    ...site('industry_sawmill', 'sawmill', 'Tier2', ['work_site_timber', 'work_site_sheet']),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { saw_floor: [9, 7], office: [20, 7] },
        plan: [
          ',,,,,,,::::,,,,,,,,,,,,,',
          ',C....C.__.C...C########',
          ',bb.....__...lll#.ttt..#',
          ',bb.....__...lll#.ttt..#',
          ',bb.....__......#......#',
          ',bb.....__......#......#',
          ',C._____________o_____.#',
          ',.._____________o_____.#',
          ',kk......vvvv...#....cc#',
          ',kk......vvvv...#....cc#',
          ',C....C.z..C...C#SS.TT.#',
          ',,,,,,,,,,,,,,,,########',
          ',LLLLLLLL,MMMMMMMM,,,,,,',
          ',LLLLLLLL,MMMMMMMM,,,,,,',
          ',LLLLLLLL,MMMMMMMM,,,,,,',
          ',LLLLLLLL,MMMMMMMM,,,,,,',
        ],
      },
    ],
    legend: {
      C: t.column(6),
      b: boards,
      l: t.thing('log_pile', 3),
      k: t.crate('site_timber_stock'),
      v: t.thing('site_saw_bench', 2),
      L: t.outdoors(t.thing('site_sawlog_stack', 3)),
      M: t.outdoors(t.thing('site_sawlog_stack', 3)),
      t: t.desk('desk', 's'),
      c: t.crate('site_timber_stock'),
      S: t.shelf('site_timber_stock'),
      T: t.shelf('building_tools'),
      z: worker,
    },
    entrance: [9, 3],
  }),
  // Sheet and scrap in the fenced yard; a stores hall of stock, and the work hall with its gantry, furnace and benches.
  metalworks(
    'industry_metalworks',
    ['work_site_brick', 'work_site_block', 'work_site_sheet', 'work_site_render'],
    sheets,
  ),
  // Two tanks in a bund, the bowser and drum stacks in the yard; the pump house behind, a drum store and the pump room.
  kit.site({
    sign: { title: 'FUEL DEPOT', text: 'No smoking. No naked flames.', width: 6, color: '#d9a632', at: [16, 14] },
    ...site('industry_fuel_depot', 'works_depot', 'Tier3', [
      'work_site_sheet',
      'work_site_block',
      'work_site_brick',
      'work_site_render',
    ]),
    storeys: [
      {
        id: 'ground',
        rooms: { yard: [16, 6], stores_hall: [18, 17], work_room: [27, 17] },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,',
          'FFFFFFFFFFFFFFF;;;;FFFFFFFFFFFFFFF',
          'F,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,F',
          'FBBBBBBBBBBBBB,;;;;,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,,,,,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;y,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,eee,,,F',
          'FBTTTTT,TTTTTB,;;;;,,bbbb,,,,,,,,F',
          'FBTTTTT,TTTTTB,;;;;,,,,,,,,,,,,,,F',
          'FBTTTTT,TTTTTB,;;;;,,,,,,,,,,,,,,F',
          'FB,,,,,,,,,,,B,;;;;;;;;;;;;;,,,,,F',
          'FBBBBBBBBBBBBB,;;;;;;;;;;;;;,,,,,F',
          'F,,,,,,,,,,,,,,,#DD#WWW###EE#WWW#F',
          'F,,,,,,,,,,,,,,,#__.ddd.#.__..gg#F',
          'F,,,,,,,,,,,,,,,#__.ddd.#.__..gg#F',
          'F,,,,,,,,,,,,,,,#__.ddd.#.__....#F',
          'F,,,,,,,,,,,,,,,#_______o___...V#F',
          'F,,,,,,,,,,,,,,,#_______o___...V#F',
          'F,,,,,,,,,,,,,,,#.......#...z...#F',
          'F,,,,,,,,,,,,,,,#cc.....#www.ttt#F',
          'F,,,,,,,,,,,,,,,#cc.SS..#www.ttt#F',
          'F,,,,,,,,,,,,,,,#################F',
          'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
        ],
      },
    ],
    legend: {
      D: t.door('steel_armoury_door'),
      E: t.door(),
      W: t.window(),
      F: t.fence,
      B: t.course(2),
      T: { ...t.outdoors(t.thing('site_fuel_tank', 5, 'e')), pad: true },
      b: t.outdoors(t.thing('site_fuel_bowser', 5)),
      e: { ...t.outdoors(t.stocked('site_drum_stack', 3, 'site_fuel_stock')), pad: true },
      d: t.stocked('site_drum_stack', 3, 'site_fuel_stock'),
      c: t.crate('site_fuel_stock'),
      S: t.shelf('site_fuel_stock'),
      g: t.thing('fuel_generator', 2),
      w: bench,
      t: t.desk('desk', 's'),
      V: t.shelf('building_tools', 'w'),
      y: t.outdoors(worker),
      z: worker,
    },
    entrance: [18, 17],
  }),
  // A tall hall on columns behind three roller doors, goods in its bays, and an office on a mezzanine over the back
  // east bay, up its own flight; the rest of the upper storey is the hall rising through it.
  kit.site({
    sign: { title: 'FREIGHT WAREHOUSE', text: 'Collections at the office upstairs.', width: 6, color: '#7a2f24' },
    ...site('industry_freight_warehouse', 'freight_shed', 'Tier3', [
      'work_site_sheet',
      'work_site_brick',
      'work_site_block',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        stair: { climb: 'e' },
        rooms: { loading_floor: [20, 11] },
        legend: {
          D: t.door(),
          W: t.window(),
          R: { ...t.thing('workshop_roller_door', 5), wall: true },
          C: t.column(6),
          c: t.crate('site_freight_goods'),
          p: t.stocked('site_pallet_stack', 3, 'site_freight_goods'),
          S: t.shelf('site_freight_goods'),
          z: worker,
        },
        plan: [
          ',,::::::::::::::::::::::::::::::::::::::::,,',
          '###RRRRRR#RRRRRR###DD###RRRRRR###WWW##WWW###',
          '#..................__......................#',
          '#..................__......................#',
          '#.cc.cc..cc.cc..cc.__...cc.cc..cc.cc...cc..#',
          '#.cc.cc..cc.cc..cc.__...cc.cc..cc.cc...cc..#',
          '#..................__......................#',
          '#..................__......................#',
          '#......C......C....__.C......C......C......#',
          '#..................__......................#',
          '#..................__......................#',
          '#.________________________________________.#',
          '#.________________________________________.#',
          '#..................__......................#',
          '#.........z........__......................#',
          '#......C......C....__.C......C......C......#',
          '#..................__......................#',
          '#.ppp....ppp.......__...ppp....ppp....ppp..#',
          '#.ppp....ppp.......__...ppp....ppp....ppp..#',
          '#.cc.cc..cc.cc..cc.__...cc.................#',
          '#.cc.cc..cc.cc..cc.__...cc.......z.........#',
          '#..................__......................#',
          '#......C......C....__.C......C......C......#',
          '#..................__......................#',
          '#..................__......................#',
          '#..................____________............#',
          '#..................____________............#',
          '#............................__sssssss.....#',
          '#.SSSS..SSSSSSSSSS...........__sssssss.....#',
          '############################################',
        ],
      },
      {
        id: 'mezzanine',
        rooms: { office: [38, 23] },
        legend: {
          N: t.window(),
          C: t.column(5),
          r: t.rail(),
          t: t.desk('desk', 's'),
          T: t.shelf('hardware_store_stock'),
          V: t.shelf('shelf', 'w'),
          z: worker,
        },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          '######NNN#######NNN########NNN######NNN#####',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||C||||||C|||||||C||||||C||||||C||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||C||||||C|||||||C||||||C||||||C||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||||||||||||||||#',
          '#||||||||||||||||||||||||||||rrrrrrrrrrrrrr#',
          '#||||||||||||||||||||||||||||r.......__....#',
          '#||||||||||||||||||||||||||||r.TTTT..__ttt.#',
          '#||||||C||||||C|||||||C||||||C......C__ttt.#',
          '#||||||||||||||||||||||||||||r.......__....#',
          '#||||||||||||||||||||||||||||r....z..__...V#',
          '#||||||||||||||||||||||||||||r.......__...V#',
          '#||||||||||||||||||||||||||||rrrrrrrr___...#',
          '#||||||||||||||||||||||||||||rrssssss___...#',
          '#||||||||||||||||||||||||||||rrssssss___...#',
          '############################################',
        ],
      },
    ],
    entrance: [20, 3],
  }),
];

export function metalworks(id: string, styles: string[], stock: kit.ThingEntry): Site {
  return kit.site({
    sign: { title: 'METALWORKS', text: 'Welding, fabrication and repairs.', width: 6, color: '#7a2f24' },
    ...site(id, 'works_depot', 'Tier3', styles),
    storeys: [
      {
        id: 'ground',
        height: 7,
        rooms: { yard: [16, 6], stores_hall: [8, 16], work_room: [26, 15] },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,',
          'FFFFFFFFFFFFFFF;;;;FFFFFFFFFFFFFFF',
          'F,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,pppp,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,pppp,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,pppp,,,,,F',
          'F,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,qqqq,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,qqqq,,,,,F',
          'F,nnn,,,,,,,,,,;;;;,,,,,qqqq,,,,,F',
          'F,,,,,,;;;;;;;;;;;;;;;;;;;;,,,,,,F',
          'F,,,,,,;;;;;;;;;;;;;;;;;;;;,,,,,,F',
          '##WWW##DD##########WWW###EE##WWW##',
          '#mmm...__.mmm#.gggggggg..__......#',
          '#mmm...__.mmm#.gggggggg..__.....V#',
          '#mmm...__.mmm#...........__.....V#',
          '#......__....#...........__..z...#',
          '#...y..__....#...........__......#',
          '#____________o___________________#',
          '#____________o___________________#',
          '#......__....#...................#',
          '#kk.kkC__.kk.#......C......C.....#',
          '#kk.kk.__.kk.#.www.www..mmm..fff.#',
          '#......__....#.www.www..mmm..fff.#',
          '#TT.UU.__.TT.#..........mmm..fff.#',
          '##################################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      E: t.door(),
      W: t.window(),
      F: t.fence,
      C: t.column(7),
      n: { ...t.outdoors(stock), pad: true },
      p: t.outdoors(pile),
      q: t.outdoors(pile),
      m: stock,
      k: t.crate('site_machine_stock'),
      T: t.shelf('site_machine_stock'),
      U: t.shelf('building_parts'),
      g: t.thing('site_gantry', 6),
      f: t.thing('site_furnace', 5),
      w: bench,
      V: t.shelf('building_tools', 'w'),
      y: worker,
      z: worker,
    },
    entrance: [8, 14],
  });
}

export function machineShop(id: string, styles: string[], stock: kit.ThingEntry): Site {
  return kit.site({
    sign: { title: 'MACHINE SHOP', text: 'Repairs and turning while you wait.', width: 6, color: '#7a2f24' },
    ...site(id, 'machine_shop', 'Tier2', styles),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { shop_floor: [8, 7] },
        plan: [
          ',,,,,::::,,,,,,,',
          '######DD##WWW###',
          '#www..__....mmm#',
          '#www..__....mmm#',
          '#.....__....mmm#',
          '#gg...__.......#',
          '#gg...________.#',
          '#.....________.#',
          '#vvv.z.....z.kk#',
          '#vvv..SS.TT..kk#',
          '################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      w: bench,
      v: bench,
      g: grinder,
      m: stock,
      k: t.crate('site_machine_stock'),
      S: t.shelf('site_machine_stock'),
      T: t.shelf('building_tools'),
      z: worker,
    },
    entrance: [7, 3],
  });
}
