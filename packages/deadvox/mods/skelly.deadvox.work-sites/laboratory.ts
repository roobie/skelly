// Laboratory sites: where the district's samples were tested and its closed research was done, so they hold
// reagents, instruments and medicine.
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
  usage: ['Medical'],
  tier,
  styles,
});
const medic = t.spawn('medic_shambler');
const samples = (facing: Face = 'n') => t.thing('sample_rack', 3, facing);
const bench = (facing: Face) => t.stocked('site_lab_bench', 3, 'site_lab_stock', facing);

const reagentBench = (facing: Face) =>
  t.stocked('site_lab_bench', 3, 'site_lab_stock', facing, {
    spill: {
      chance: 0.2,
      wear: 0.8,
      radiusMetres: 0.8,
      damageKind: 'acid',
      damagePerSimSecond: 2,
      color: '#46d84a',
      rimColor: '#c4ef78',
      cause: 'a chemical spill',
    },
  });

const surveyor = t.spawn('surveyor_shambler');

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'survey_office',
    plot: { along: 12, depth: 10 },
    styles: ['work_site_render'],
    program: {
      records: {
        purpose: 'A drawing board in the light of both windows, with the district index and map shelves behind it.',
        serves: ['storage'],
      },
    },
    references: ['Rural district land offices of the 1980s, with flat plan drawers and a paper card index.'],
    facade: 'A rendered office with a pair of windows round one corner and a pale board over the offset door.',
    cover: 'The low plan chest leaves the files in sight from the entrance.',
  },
  {
    ...brief,
    id: 'field_laboratory',
    plot: { along: 20, depth: 15 },
    styles: ['work_site_render', 'work_site_block', 'work_site_sheet'],
    program: {
      laboratory: {
        purpose: 'Benches down both long walls, the sample racks between, the fridge and the generator at the far end.',
        serves: ['storage'],
      },
    },
    references: [
      'Field stations of agricultural, veterinary and water laboratories of the 1970s and 1980s: one clean room in ' +
        'a plain shed, benches along the walls and a store of reagents and sample cases.',
    ],
    facade: 'A plain shed front with one door and a window either side, cleaner and better kept than a store.',
    cover:
      'Waist-high benches and one room: clear sightlines from the door to every corner, and nowhere to stand behind but the fridge.',
  },
  {
    ...brief,
    id: 'research_block',
    plot: { along: 42, depth: 32 },
    storeys: [2, 2],
    styles: ['work_site_block', 'work_site_render'],
    program: {
      security_lobby: {
        purpose: 'Where visitors were checked and signed in at the desk, in front of the steel inner door.',
      },
      decontamination: {
        purpose: 'The passage between the lobby and the laboratories: showers and basins to wash down at either side.',
        serves: ['washing'],
      },
      laboratory: {
        purpose: 'The west laboratory: benches along the walls, a fume cupboard at the back, racks of samples.',
      },
      sample_laboratory: {
        purpose: 'The east laboratory, the same benches and cupboard, where the samples were prepared.',
      },
      offices: {
        purpose: 'Upstairs over the stair hall: the desks of the staff, with the only windows in the building.',
      },
      records: { purpose: 'The shelves of results and the card files, behind the offices.', serves: ['storage'] },
      cold_store: {
        purpose:
          'The cellar under the laboratories, down a stair at the end of their passage: fridges and sample racks.',
        cellar: true,
        serves: ['cold_storage'],
      },
    },
    references: [
      'Closed institute and works laboratories of the 1970s and 1980s: a windowless block reached through a guarded ' +
        'lobby and a wash-down passage, offices over the front and a cold store below, built to keep what was inside ' +
        'from getting out.',
    ],
    facade:
      'A long blank front with one steel door and no windows below; a small office storey with a window over one corner.',
    cover:
      'Every way in runs through the lobby and one inner door, and the laboratories open off a single passage whose ' +
      'end is the stair down: whatever was shut in below comes up between the two laboratories.',
  },
];

export const sites: Site[] = [
  // The drawing board and the plan chest by the windows, the card files and the map shelf along the back wall: what a
  // district's laboratories left of the trade's records, with no bench in it.
  kit.site({
    sign: { title: 'FIELD SURVEY', text: 'District maps and records.', width: 6, color: '#e9e4d6' },
    ...site('laboratory_survey_office', 'survey_office', 'Tier1', ['work_site_render']),
    entrance: [9, 3],
    storeys: [
      {
        id: 'ground',
        rooms: { records: [6, 6] },
        plan: [
          ',,,,,,,::::,',
          '##WWW###DD##',
          '#pppp...__.#',
          'Vpppp...__.#',
          'Vpppp...__.#',
          'V.________.#',
          '#.________.#',
          '#....z.....#',
          '#.KKK.SSSS.#',
          '############',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      V: t.window('w'),
      p: t.stocked('site_plan_table', 2, 'site_survey_stock', 's'),
      K: t.thing('medical_card_file', 2),
      S: t.shelf('site_survey_stock'),
      z: surveyor,
    },
  }),
  // Laboratory benches down both long walls, the cold and the power at the far end.
  kit.site({
    sign: { title: 'FIELD STATION', text: 'Samples in the cold box by the door.', width: 6, color: '#e9e4d6' },
    ...site('laboratory_field_station', 'field_laboratory', 'Tier2', [
      'work_site_render',
      'work_site_block',
      'work_site_sheet',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { laboratory: [10, 5] },
        plan: [
          ',,,,,,,,::::,,,,,,,,',
          '###WWW###DD##WWW####',
          '#vvvvvvvv__.vvvv.FF#',
          '#vvvvvvvv__.vvvv.FF#',
          '#........__........#',
          '#._______________.S#',
          '#._______________.S#',
          '#rr...z..__.rr.....#',
          '#........__........#',
          '#bbbbbbbb__.bbbb.gg#',
          '#bbbbbbbb__.bbbb.gg#',
          '####################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      v: bench('s'),
      b: bench('n'),
      F: t.stocked('fridge', 4, 'medical_stock'),
      g: t.thing('fuel_generator', 2),
      S: t.shelf('site_lab_stock', 'w'),
      r: samples(),
      z: medic,
    },
    entrance: [10, 3],
  }),
  // A lobby and a wash-down passage in front of two laboratories, the passage between them ending in the stair down
  // to the cold store; the offices and records stand over the stair hall at the front corner.
  kit.site({
    sign: {
      title: 'AGRICULTURAL RESEARCH INSTITUTE',
      text: 'Visitors report to reception.',
      width: 8,
      color: '#e9e4d6',
    },
    ...site('laboratory_research_block', 'research_block', 'Tier3', ['work_site_block', 'work_site_render']),
    cellars: 1,
    storeys: [
      {
        id: 'cellar',
        height: 7,
        stair: { climb: 'n' },
        rooms: { cold_store: [18, 22] },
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
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#FF.__ss__.FF#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#..z__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...__ss__...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#...______...#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,#____________#,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,##############,,,,,,,,,,,,,',
        ],
      },
      {
        id: 'ground',
        height: 7,
        stair: { climb: 'w' },
        rooms: { security_lobby: [20, 5], decontamination: [20, 12], laboratory: [9, 20], sample_laboratory: [31, 20] },
        legend: {
          A: t.door('steel_armoury_door'),
          B: t.door('steel_armoury_door'),
          f: t.desk('desk', 's'),
          L: t.stocked('footlocker', 1, 'medical_filler', 's'),
          S: t.shelf('medical_stock', 's'),
          h: t.thing('shower_tray', 4),
          u: t.thing('washbasin', 2, 's'),
          v: bench('s'),
          b: bench('n'),
          e: reagentBench('e'),
          w: reagentBench('w'),
          c: t.stocked('site_fume_cupboard', 5, 'site_lab_stock'),
          r: samples(),
          k: t.crate('site_lab_stock'),
          C: t.column(7),
          y: medic,
          z: t.spawn('acid_zombie'),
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
          '#ee.....__.C...kk.#ss#.kk...C.__.....ww#',
          '#ee.....__.....kk.#ss#.kk.....__.....ww#',
          '#ee.....__..z.....#ss#.....z..__.....ww#',
          '#ee.....__.rr.....#ss#.....rr.__.....ww#',
          '#ee.....__........#ss#........__.....ww#',
          '#ee.....__........#ss#........__.....ww#',
          '#ee.....__........#ss#........__.....ww#',
          '#...bbbb.....ccc..####..ccc.....bbbb...#',
          '#...bbbb.....ccc..####..ccc.....bbbb...#',
          '########################################',
        ],
      },
      {
        id: 'upper',
        height: 7,
        rooms: { offices: [2, 8], records: [2, 11] },
        legend: {
          N: t.window('n'),
          r: t.rail(),
          d: t.desk('desk'),
          S: t.shelf('site_lab_stock', 'w'),
          K: t.thing('medical_card_file', 2),
          y: medic,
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
    entrance: [20, 4],
  }),
];
