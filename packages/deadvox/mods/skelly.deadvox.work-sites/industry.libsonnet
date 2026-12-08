// Industry: the works, yards and sheds of a district that made, mended, stored and moved things, so each holds its
// trade's stock.
local kit = import 'site-kit.libsonnet';
local plans = import 'plans.libsonnet';
local t = import 'things.libsonnet';
local brief = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'postwar', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
// `styles` lists the looks the site is built in, its own first; see `site-kit.libsonnet`, `site`.
local site(id, briefId, tier, styles) = { id: id, brief: briefId, usage: ['Industrial'], tier: tier, styles: styles };
local worker = t.spawn('worker_shambler');
local bench = t.thing('workbench', 2);
local grinder = t.thing('grinding_wheel', 2);
local sheets = t.thing('sheet_metal_stack', 1, null, { items: [{ item: 'sheet_metal', count: 10 }, { item: 'sheet_metal_small', count: 8 }] });
local boards = t.thing('board_stack', 1, 'n', { items: [{ item: 'wooden_plank', count: 30 }] });
local pile = t.stocked('workshop_scrap_pile', 1, 'site_machine_stock');
{
  briefs: [
    brief {
      id: 'machine_shop',
      plot: { along: 20, depth: 15 },
      styles: ['work_site_brick', 'work_site_block', 'work_site_sheet'],
      program: {
        shop_floor: { purpose: 'Benches and grinders down one side, stock on the other, and the racks of tools and parts at the back.', serves: ['storage'] },
      },
      references: [
        'Jobbing machine shops and smithies of small towns and collective farms, 1950s to 1980s: one brick room, ' +
        'benches under the window, steel stock on the floor and a wall of racking.',
      ],
      facade: 'A brick shed front with a door and a workshop window, soot-dark and plain.',
      cover: 'Benches at waist height down one side and a clear floor between: a body can crouch behind a bench but not hide.',
    },
    brief {
      id: 'scrap_yard',
      plot: { along: 30, depth: 28 },
      styles: ['work_site_sheet', 'work_site_timber', 'work_site_block'],
      program: {
        yard: { purpose: 'The fenced yard of stripped vehicles and sorted piles, with a way through to the hut at the back.' },
        hut: { purpose: "The breaker's hut: the bench where parts were stripped and the shelves of what was worth keeping.", serves: ['storage'] },
      },
      references: [
        "Vehicle breakers' and scrap merchants' yards of the 1960s to 1980s on the edge of any European town: a " +
        'fenced plot, hulks along one side, piles along the other and a sheet-steel hut at the back.',
      ],
      facade: 'A chain-link fence with a gate gap, stripped wrecks and scrap piles behind it, and a low hut at the back of the plot.',
      cover: 'The wrecks and the piles break up the yard and hide a crouched body; the hut has one door facing the gate.',
    },
    brief {
      id: 'sawmill',
      plot: { along: 28, depth: 16 },
      styles: ['work_site_timber', 'work_site_sheet'],
      program: {
        saw_floor: { purpose: 'The open-sided shed where timber was cut and stacked to season, on a slab under a flat roof on posts.', serves: ['storage'] },
        office: { purpose: 'The closed room at the end of the shed: the tally desk and the saw doctor\'s shelves.' },
      },
      references: [
        'Small rural sawmills and timber yards of Finland, Sweden and Austria, 1950s to 1980s: an open-sided cutting ' +
        'and stacking shed on posts with a boarded office at one end, sawlogs stacked behind it.',
      ],
      facade: 'A roof on posts with stacks of boards and logs showing beneath it, and a boarded room closing one end.',
      cover: 'Open on three sides: the stacks are the only cover, and anything in the shed is seen from far off.',
    },
    brief {
      id: 'freight_shed',
      plot: { along: 34, depth: 22 },
      styles: ['work_site_sheet', 'work_site_brick', 'work_site_block'],
      program: {
        loading_floor: { purpose: 'One hall on a grid of columns: goods stacked in bays either side of a wide way in, racking along the back.', serves: ['storage'] },
      },
      references: [
        'Railway goods sheds, co-operative warehouses and haulage depots of the 1950s to 1980s: one large flat-roofed ' +
        'hall on internal columns, a wide loading doorway in the middle of the long front.',
      ],
      facade: 'A long tall front with a wide open loading doorway in the middle and a window high on either side.',
      cover: 'A big room with long sightlines down the middle and blind bays between the stacks: the columns and crates give cover every few steps.',
    },
  ],
  sites: [
    // Sacks and pallets of freight either side of the way in, crates at the back and a little shelving.
    kit.site(site('industry_goods_shed', 'lock_up_store', 'Tier1',
                  ['work_site_timber', 'work_site_sheet', 'work_site_block', 'work_site_brick']) {
      storeys: [{ id: 'ground', height: 6, rooms: { stores_floor: [11, 7] }, plan: [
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
      ] }],
      legend: {
        D: t.door(), W: t.window(),
        a: t.stocked('site_sack_stack', 3, 'site_freight_goods'), p: t.stocked('site_pallet_stack', 3, 'site_freight_goods'),
        c: t.crate('site_freight_goods'), S: t.shelf('site_freight_goods'), T: t.shelf('shelf'), U: t.shelf('junk'),
        z: t.spawn('shambler'),
      },
      entrance: [11, 2],
    }),
    // Drum stacks in the bays either side of the way in, behind a steel door and a blind front.
    kit.site(site('industry_fuel_store', 'lock_up_store', 'Tier2',
                  ['work_site_block', 'work_site_sheet', 'work_site_brick', 'work_site_timber']) {
      storeys: [{ id: 'ground', rooms: { stores_floor: [8, 7] }, plan: [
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
      ] }],
      legend: {
        D: t.door('steel_armoury_door'),
        d: t.stocked('site_drum_stack', 3, 'site_fuel_stock'), c: t.crate('site_fuel_stock'), k: t.crate('site_fuel_stock'),
        S: t.shelf('site_fuel_stock'), T: t.shelf('site_fuel_stock'), U: t.shelf('building_tools'), z: worker,
      },
      entrance: [7, 3],
    }),
    kit.site(site('industry_machine_shop', 'machine_shop', 'Tier2',
                  ['work_site_brick', 'work_site_block', 'work_site_sheet']) {
      storeys: [{ id: 'ground', height: 6, rooms: { shop_floor: [8, 7] }, plan: [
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
      ] }],
      legend: {
        D: t.door(), W: t.window(),
        w: bench, v: bench, g: grinder, m: sheets, k: t.crate('site_machine_stock'),
        S: t.shelf('site_machine_stock'), T: t.shelf('building_tools'), z: worker,
      },
      entrance: [7, 3],
    }),
    kit.site(site('industry_scrap_yard', 'scrap_yard', 'Tier2',
                  ['work_site_sheet', 'work_site_timber', 'work_site_block']) {
      storeys: [{ id: 'ground', rooms: { yard: [13, 14], hut: [13, 20] }, plan: [
        ',,,,,,,,,,,::::,,,,,,,,,,,',
        'FFFFFFFFFFF;;;;FFFFFFFFFFF',
        'Fvvvv,,,,,,;;;;,,,,,,hhhhF',
        'Fvvvv,uuuu,;;;;pppp,,hhhhF',
        'Fvvvv,uuuu,;;;;pppp,,hhhhF',
        'Fvvvv,uuuu,;;;;pppp,,hhhhF',
        'Fvvvv,uuuu,;;;;,,,,,,hhhhF',
        'Fvvvv,uuuu,;;;;qqqq,,hhhhF',
        'Fvvvv,uuuu,;;;;qqqq,,hhhhF',
        'Fvvvv,uuuu,;;;;qqqq,,hhhhF',
        'Fvvvv,uuuu,;;;;,,,,,,hhhhF',
        'Fvvvv,uuuu,;;;;,,,,,,,,,,F',
        'F,,,,,,,,,,;;;;,,,,,rrrr,F',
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
      ] }],
      legend: {
        D: t.door(), F: t.fence,
        v: t.outdoors(t.thing('site_hulk_saloon', 3)), h: t.outdoors(t.thing('site_hulk_hatchback', 3)),
        u: t.outdoors(t.thing('site_hulk_4x4', 4)), r: t.outdoors(t.thing('site_tyre_stack', 2)),
        p: t.outdoors(pile), q: t.outdoors(pile),
        t: bench, c: t.crate('garage_stock'), S: t.shelf('site_machine_stock'), T: t.shelf('garage_stock'), z: worker,
      },
      entrance: [13, 17],
    }),
    kit.site(site('industry_sawmill', 'sawmill', 'Tier2', ['work_site_timber', 'work_site_sheet']) {
      storeys: [{ id: 'ground', height: 6, rooms: { saw_floor: [9, 7], office: [20, 7] }, plan: [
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
      ] }],
      legend: {
        C: t.column(6),
        b: boards, l: t.thing('log_pile', 3), k: t.crate('site_timber_stock'), v: t.thing('site_saw_bench', 2),
        L: t.outdoors(t.thing('site_sawlog_stack', 3)), M: t.outdoors(t.thing('site_sawlog_stack', 3)),
        t: t.desk('desk', 's'), c: t.crate('site_timber_stock'), S: t.shelf('site_timber_stock'), T: t.shelf('building_tools'),
        z: worker,
      },
      entrance: [9, 3],
    }),
    kit.site(site('industry_metalworks', 'works_depot', 'Tier3',
                  ['work_site_brick', 'work_site_block', 'work_site_sheet', 'work_site_render'])
             + plans.oneStorey(plans.compound, {
      yard: plans.compound.yard, stores_hall: plans.compound.left, work_room: plans.compound.right,
    }, 6) {
      legend: plans.legend(plans.compound, {
        D: t.door(), E: t.door(), W: t.window(), F: t.fence,
        n: t.outdoors(sheets),
        m: sheets, c: grinder, T: t.shelf('site_machine_stock'), U: t.shelf('building_parts'),
        t: bench, S: t.shelf('building_tools', 's'), w: bench, k: t.crate('site_machine_stock'),
        V: t.shelf('site_machine_stock'), y: worker, z: worker,
      }),
    }),
    kit.site(site('industry_fuel_depot', 'works_depot', 'Tier3',
                  ['work_site_sheet', 'work_site_block', 'work_site_brick', 'work_site_render'])
             + plans.oneStorey(plans.compound, {
      yard: plans.compound.yard, stores_hall: plans.compound.left, work_room: plans.compound.right,
    }, 6) {
      legend: plans.legend(plans.compound, {
        D: t.door('steel_armoury_door'), E: t.door(), W: t.window(), F: t.fence,
        c: t.crate('site_fuel_stock'), T: t.shelf('site_fuel_stock'), U: t.shelf('site_fuel_stock'),
        t: t.desk('desk', 's'), S: t.shelf('building_tools', 's'), w: bench, k: t.thing('fuel_generator', 2),
        V: t.shelf('site_fuel_stock'), y: worker, z: worker,
      }),
    }),
    kit.site(site('industry_freight_warehouse', 'freight_shed', 'Tier3',
                  ['work_site_sheet', 'work_site_brick', 'work_site_block']) {
      storeys: [{ id: 'ground', height: 8, rooms: { loading_floor: [15, 9] }, plan: [
        ',,,,,,,,,,,,,::::,,,,,,,,,,,,,',
        '######WWW####oooo####WWW######',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#............____............#',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#.....C.....C____C.....C.....#',
        '#____________________________#',
        '#____________________________#',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#cc.cc.cc....____....kk.kk.kk#',
        '#.....C.....C____C.....C.....#',
        '#.z..........____..........z.#',
        '#ttt.........____............#',
        '#ttt.........____............#',
        '#............____............#',
        '#SS.TT.UU.VV.____.SS.TT.UU.VV#',
        '##############################',
      ] }],
      legend: {
        W: t.window('n', 'casement', 4), C: t.column(8),
        c: t.crate('site_freight_goods'), k: t.crate('junk'), t: t.desk(),
        S: t.shelf('site_freight_goods'), T: t.shelf('hardware_store_stock'), U: t.shelf('site_freight_goods'), V: t.shelf('shelf'),
        z: worker,
      },
      entrance: [15, 3],
    }),
  ],
}
