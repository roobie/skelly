// Laboratory sites: where the district's samples were tested and its closed research was done, so they hold
// reagents, instruments and medicine.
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
local site(id, briefId, tier, styles) = { id: id, brief: briefId, usage: ['Medical'], tier: tier, styles: styles };
local medic = t.spawn('medic_shambler');
local cabinet(loot='medical_stock', facing='n') = t.stocked('medical_cabinet', 3, loot, facing);
local samples(facing='n') = t.thing('sample_rack', 3, facing);
local bench(facing) = t.stocked('site_lab_bench', 3, 'site_lab_stock', facing);
{
  briefs: [
    brief {
      id: 'field_laboratory',
      plot: { along: 20, depth: 15 },
      styles: ['work_site_render', 'work_site_block', 'work_site_sheet'],
      program: {
        laboratory: { purpose: 'Benches and racks for samples down both sides of the way in, cold and dry storage at the back.', serves: ['storage'] },
      },
      references: [
        'Field stations of agricultural, veterinary and water laboratories of the 1970s and 1980s: one clean room in ' +
        'a plain shed, benches along the walls and a store of reagents and sample cases.',
      ],
      facade: 'A plain shed front with one door and a small window, cleaner and better kept than a store.',
      cover: 'Low benches and one room: clear sightlines from the door to every corner but the racking at the back.',
    },
    brief {
      id: 'research_block',
      plot: { along: 42, depth: 32 },
      storeys: [2, 2],
      styles: ['work_site_block', 'work_site_render'],
      program: {
        security_lobby: { purpose: 'Where visitors were checked and signed in at the desk, in front of the steel inner door.' },
        decontamination: { purpose: 'The passage between the lobby and the laboratories: showers and basins to wash down at either side.', serves: ['washing'] },
        laboratory: { purpose: 'The west laboratory: benches along the walls, a fume cupboard at the back, racks of samples.' },
        sample_laboratory: { purpose: 'The east laboratory, the same benches and cupboard, where the samples were prepared.' },
        offices: { purpose: 'Upstairs over the stair hall: the desks of the staff, with the only windows in the building.' },
        records: { purpose: 'The shelves of results and the card files, behind the offices.', serves: ['storage'] },
        cold_store: { purpose: 'The cellar under the laboratories, down a stair at the end of their passage: fridges and sample racks.', cellar: true, serves: ['cold_storage'] },
      },
      references: [
        'Closed institute and works laboratories of the 1970s and 1980s: a windowless block reached through a guarded ' +
        'lobby and a wash-down passage, offices over the front and a cold store below, built to keep what was inside ' +
        'from getting out.',
      ],
      facade: 'A long blank front with one steel door and no windows below; a small office storey with a window over one corner.',
      cover: 'Every way in runs through the lobby and one inner door, and the laboratories open off a single passage whose ' +
             'end is the stair down: whatever was shut in below comes up between the two laboratories.',
    },
  ],
  sites: [
    kit.site(site('laboratory_field_station', 'field_laboratory', 'Tier2',
                  ['work_site_render', 'work_site_block', 'work_site_sheet'])
             + plans.oneStorey(plans.store, {
      laboratory: plans.store.room,
    }) {
      legend: plans.legend(plans.store, {
        D: t.door(), W: t.window(),
        c: t.crate('site_lab_stock'), k: t.crate('site_lab_stock'),
        S: t.shelf('site_lab_stock'), T: samples(), U: cabinet('medical_stock'), z: medic,
      }),
    }),
    // A lobby and a wash-down passage in front of two laboratories, the passage between them ending in the stair down
    // to the cold store; the offices and records stand over the stair hall at the front corner.
    kit.site(site('laboratory_research_block', 'research_block', 'Tier3', ['work_site_block', 'work_site_render']) {
      cellars: 1,
      storeys: [
        {
          id: 'cellar',
          height: 7,
          stair: { climb: 'n' },
          rooms: { cold_store: [17, 22] },
          legend: { F: t.stocked('fridge', 4, 'site_lab_stock', 'e'), R: samples('s'), z: medic },
          plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,##############,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__RR__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FFz__..__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#____________#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,##############,,,,,,,,,,,,,',
          ],
        },
        {
          id: 'ground',
          height: 7,
          stair: { climb: 'w' },
          rooms: { security_lobby: [19, 5], decontamination: [19, 12], laboratory: [9, 20], sample_laboratory: [30, 20] },
          legend: {
            A: t.door('steel_armoury_door'), B: t.door('steel_armoury_door'),
            f: t.desk('desk', 's'), L: t.stocked('footlocker', 1, 'medical_filler', 's'), S: t.shelf('medical_stock', 's'),
            h: t.thing('shower_tray', 4), u: t.thing('washbasin', 2, 's'),
            v: bench('s'), b: bench('n'), e: bench('e'), w: bench('w'), c: t.stocked('site_fume_cupboard', 5, 'site_lab_stock'),
            r: samples(), k: t.crate('site_lab_stock'), C: t.column(7), y: medic, z: t.spawn('acid_zombie'),
          },
          plan: [
            ',,,,,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,,,,',
            ',,,,,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,,,,,',
            '###################AA###################',
            '#SS.SS.......#.fff.__..LL.#....SS.SS...#',
            '#............#.fff.__.....#............#',
            '#..........__o____________o___.........#',
            '#..........__o____________o___.........#',
            '#..ssssssss__#..y..__.....#............#',
            '#..ssssssss__#.....__.....#............#',
            '###################BB###################',
            '#vvvv.vvvv...#hhuu.__.uuhh#...vvvv.vvvv#',
            '#vvvv.vvvv...#hh...__...hh#...vvvv.vvvv#',
            '#............#.....__.....#............#',
            '#bbbb........#.....__.....#........bbbb#',
            '#bbbb........######oo######........bbbb#',
            '#.................#__#.................#',
            '#.......__________o__o__________.......#',
            '#.......__________o__o__________.......#',
            '#.......__........#__#........__.......#',
            '#ee.....__.rr.....#__#.....rr.__.....ww#',
            '#ee.....__.C...kk.#__#.kk...C.__.....ww#',
            '#ee.....__.....kk.#ss#.kk.....__.....ww#',
            '#ee.....__..z.....#ss#.....z..__.....ww#',
            '#ee.....__.rr.....#ss#.....rr.__.....ww#',
            '#ee.....__........#ss#........__.....ww#',
            '#ee.....__........#ss#........__.....ww#',
            '#ee.....__........#ss#........__.....ww#',
            '#...bbbb.....ccc..#ss#..ccc.....bbbb...#',
            '#...bbbb.....ccc..####..ccc.....bbbb...#',
            '########################################',
          ],
        },
        {
          id: 'upper',
          height: 7,
          rooms: { offices: [2, 7], records: [2, 11] },
          legend: {
            N: t.window('n'), r: t.rail(), d: t.desk('desk'), S: t.shelf('site_lab_stock', 'w'),
            K: t.thing('medical_card_file', 2), y: medic,
          },
          plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          '#####NNN######**************************',
          '#.....ddd.ddd#**************************',
          '#.....ddd.ddd#**************************',
          '#..y.........#**************************',
          '#....rrrrrr..#**************************',
          '#___sssssssr.#**************************',
          '#___sssssssr.#**************************',
          '#__###########**************************',
          '#__.........S#**************************',
          '#__..S......S#**************************',
          '#__..S......S#**************************',
          '#__....KK...S#**************************',
          '##############**************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          '****************************************',
          ],
        },
      ],
      entrance: [19, 4],
    }),
  ],
}
