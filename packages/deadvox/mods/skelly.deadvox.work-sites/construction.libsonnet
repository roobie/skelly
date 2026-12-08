// Construction sites: where a building was going up when everything stopped, so they hold materials and tools.
local kit = import 'site-kit.libsonnet';
local plans = import 'plans.libsonnet';
local t = import 'things.libsonnet';
local brief = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
// `styles` lists the looks the site is built in, its own first; see `site-kit.libsonnet`, `site`.
local site(id, briefId, tier, styles) = { id: id, brief: briefId, usage: ['Industrial'], tier: tier, styles: styles };
local worker = t.spawn('worker_shambler');
local boards = t.thing('board_stack', 1, 'n', { items: [{ item: 'wooden_plank', count: 24 }] });
local sheets = t.thing('sheet_metal_stack', 1, null, { items: [{ item: 'sheet_metal', count: 12 }, { item: 'sheet_metal_small', count: 6 }] });
{
  briefs: [
    brief {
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
    brief {
      id: 'building_site',
      plot: { along: 24, depth: 22 },
      styles: ['work_site_block', 'work_site_brick'],
      program: {
        building_floor: { purpose: 'The poured slab of the house going up, its walls a few courses high, materials stacked where the trades left them.' },
        tool_store: { purpose: 'The one room finished and roofed first, used as the lock-up for tools and fixings.', serves: ['storage'] },
      },
      references: [
        'Self-built and contractor-built houses left part-finished across Yugoslavia, Greece and Poland in the 1970s ' +
        'and 1980s: a slab, blockwork to window height, one room roofed and lived in or used as a store.',
      ],
      facade: 'Low unfinished walls round an open slab, with a finished flat-roofed room closing the back.',
      cover: 'The low walls give cover to a crouched body from every side and hide nothing standing; the roofed room has one door.',
    },
  ],
  sites: [
    kit.site(site('construction_site_office', 'site_office', 'Tier1', ['work_site_timber', 'work_site_sheet'])
             + plans.oneStorey(plans.hut, { office: plans.hut.room }) {
      legend: plans.legend(plans.hut, {
        D: t.door(), W: t.window(),
        t: t.desk('desk', 's'), S: t.shelf('building_tools', 'e'), c: t.crate('building_parts'),
        k: t.thing('key_box', 1), z: worker,
      }),
    }),
    kit.site(site('construction_materials_store', 'lock_up_store', 'Tier2',
                  ['work_site_sheet', 'work_site_block', 'work_site_brick', 'work_site_timber'])
             + plans.oneStorey(plans.store, {
      stores_floor: plans.store.room,
    }, 6) {
      legend: plans.legend(plans.store, {
        D: t.door(), W: t.window(),
        b: boards, m: sheets, c: t.crate('site_construction_stock'), k: t.crate('building_parts'),
        S: t.shelf('site_construction_stock'), T: t.shelf('building_tools'), U: t.shelf('building_materials'), z: worker,
      }),
    }),
    kit.site(site('construction_building_site', 'building_site', 'Tier2', ['work_site_block', 'work_site_brick']) {
      storeys: [{ id: 'ground', rooms: { building_floor: [10, 8], tool_store: [10, 13] }, plan: [
        ',,,,,,,,,::::,,,,,,,',
        ',wwwwwwww;;wwwwwwww,',
        ',w+++++++;;+++++++w,',
        ',w+bb++++;;++++mmmw,',
        ',w+bb++++;;++++mmmw,',
        ',w+bb++++;;++++mmmw,',
        ',w+bb++++;;+++++++w,',
        ',w+++++;;;;;;+++++w,',
        ',w+++++;;;;;;+++++w,',
        ',########DD########,',
        ',#S......__....cc.#,',
        ',#S......__....cc.#,',
        ',#...________.....#,',
        ',#...________.....#,',
        ',#.ttt....z.......#,',
        ',#.ttt........TT..#,',
        ',##################,',
      ] }],
      legend: {
        D: t.door(),
        w: t.course(3),
        b: t.outdoors(boards) { pad: true }, m: t.outdoors(sheets) { pad: true },
        S: t.shelf('building_tools', 'e'), c: t.crate('site_construction_stock'), t: t.thing('workbench', 2),
        T: t.shelf('site_construction_stock'), z: worker,
      },
      entrance: [10, 3],
    }),
    kit.site(site('construction_contractors_depot', 'works_depot', 'Tier3',
                  ['work_site_block', 'work_site_brick', 'work_site_sheet', 'work_site_render'])
             + plans.oneStorey(plans.compound, {
      yard: plans.compound.yard, stores_hall: plans.compound.left, work_room: plans.compound.right,
    }, 6) {
      legend: plans.legend(plans.compound, {
        D: t.door(), E: t.door(), W: t.window(), F: t.fence,
        p: t.outdoors(boards), q: t.outdoors(boards), n: t.outdoors(sheets),
        b: boards, m: sheets, c: t.crate('site_construction_stock'), T: t.shelf('site_construction_stock'), U: t.shelf('building_materials'),
        t: t.desk('desk', 's'), S: t.shelf('building_tools', 's'), w: t.thing('workbench', 2), k: t.crate('building_parts'),
        V: t.shelf('building_tools'), y: worker, z: worker,
      }),
    }),
  ],
}
