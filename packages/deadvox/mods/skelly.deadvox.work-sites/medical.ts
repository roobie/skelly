// Medical sites: where the district was treated, so they hold medicine and instruments.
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
const patient = t.spawn('shambler');
const couch = t.thing('medical_examination_couch', 1);
const screen = t.thing('medical_folding_screen', 2);
const cabinet = (loot = 'medical_stock', facing: Face = 'n') => t.stocked('medical_cabinet', 3, loot, facing);

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'aid_post',
    plot: { along: 16, depth: 14 },
    styles: ['work_site_render', 'work_site_timber', 'work_site_brick'],
    program: {
      treatment_room: {
        purpose: 'One room for the nurse: a desk for the cards, the dressings cupboard and a place to wash.',
        serves: ['washing'],
      },
    },
    references: [
      'Village first-aid and district-nurse posts of the 1960s to 1980s in Finland, Sweden and Austria: a rendered ' +
        'one-room building with a door and a window to the road, staffed a few days a week.',
    ],
    facade:
      'A small rendered box with a door and a window on its front, clean lines and nothing to mark it but its tidiness.',
    cover: 'One room, one door, one window. Whoever is inside sees the way in and has no other way out.',
  },
  {
    ...brief,
    id: 'clinic',
    plot: { along: 32, depth: 15 },
    styles: ['work_site_render', 'work_site_brick'],
    program: {
      waiting_room: { purpose: 'Chairs round the walls inside the front door, where patients waited to be called.' },
      consulting_room: { purpose: "The doctor's room: a couch behind a screen and the cabinet of instruments." },
      treatment_room: { purpose: "The nurse's room across the waiting room, the same couch, screen and cabinet." },
      records: {
        purpose: 'The card files of every patient on the books, with the shelf of old ledgers.',
        serves: ['storage'],
      },
      toilet: { purpose: 'One toilet and a basin off the corridor.', serves: ['toilet', 'washing'] },
      dispensary: {
        purpose: 'Shelves of medicines and dressings behind the corridor, kept from the patients.',
        serves: ['storage'],
      },
    },
    references: [
      'Rural health centres and polyclinic outposts of the 1960s to 1980s in the Nordic countries, Czechoslovakia and ' +
        'Yugoslavia: a single-storey rendered block, the waiting room and consulting rooms along the front, records, ' +
        'stores and toilets behind a corridor.',
    ],
    facade: 'A long low rendered front, the door in the middle and a window at either end.',
    cover: 'The corridor runs the length of the building behind the front rooms; every room has one doorway onto it.',
  },
  {
    ...brief,
    id: 'health_centre',
    plot: { along: 34, depth: 26 },
    storeys: [2, 2],
    styles: ['work_site_render', 'work_site_brick'],
    program: {
      forecourt: { purpose: 'The open forecourt where patients came in and the staff car stood in its bay.' },
      reception: { purpose: 'The front hall: the reception desk, the card files and chairs for the waiting.' },
      treatment_room: { purpose: 'A couch behind a screen, the instrument cabinet and a basin.', serves: ['washing'] },
      dressing_room: { purpose: 'The second treatment room, where wounds were dressed.' },
      pharmacy: { purpose: 'The locked cabinets of medicines at the back, behind the corridor.', serves: ['storage'] },
      ward: { purpose: 'Upstairs along the front: eight beds with a screen between each pair.' },
      nurse_station: {
        purpose: "The night nurse's desk and the ward's cabinets, behind the ward across the corridor.",
      },
    },
    references: [
      'District health centres and cottage hospitals of the 1960s to 1980s in the Nordic countries and Central ' +
        'Europe: a two-storey rendered block behind a forecourt, treatment below and a small ward above.',
    ],
    facade:
      'A two-storey rendered front behind an open forecourt, one door in the middle and rows of windows, a car parked to one side.',
    cover:
      'The forecourt is open ground under the front windows; inside, every room opens off one corridor per floor, and the stair is the only way up.',
  },
];

export const sites: Site[] = [
  kit.site({
    sign: {
      title: 'FIRST AID',
      text: 'Nurse calls Tuesdays and Fridays. Otherwise ring the bell.',
      width: 4,
      color: '#e9e4d6',
    },
    ...site('medical_aid_post', 'aid_post', 'Tier1', ['work_site_render', 'work_site_timber', 'work_site_brick']),
    storeys: [
      {
        id: 'ground',
        rooms: { treatment_room: [6, 4] },
        plan: [
          ',,,,::::,,,,,,',
          '#####DD#WWW###',
          '#S...__.....k#',
          '#S...__..fbb.#',
          '#....__...bb.#',
          '#....__...bb.#',
          '#....__...bb.#',
          '#........ttt.#',
          '#ww.z....tttk#',
          '##############',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      S: cabinet('medical_stock', 'e'),
      w: t.thing('washbasin', 2, 'n'),
      b: couch,
      f: screen,
      t: t.desk('medical_filler'),
      k: t.thing('medical_card_file', 2),
      z: medic,
    },
    entrance: [6, 3],
  }),
  // A waiting room between two consulting rooms along the front, records, a toilet and the dispensary behind a corridor.
  kit.site({
    sign: { title: 'CLINIC', text: 'Surgery weekdays eight till four.', width: 4, color: '#e9e4d6' },
    ...site('medical_clinic', 'clinic', 'Tier2', ['work_site_render', 'work_site_brick']),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: {
          waiting_room: [14, 3],
          consulting_room: [5, 5],
          treatment_room: [23, 5],
          records: [5, 11],
          toilet: [14, 11],
          dispensary: [21, 11],
        },
        plan: [
          ',,,,,,,,,,,,::::,,,,,,,,,,,,',
          '##WWW########DD#######WWW###',
          '#bbbb..S#.cc.__.cc.#R..bbbb#',
          '#bbbb..S#c...__...c#R..bbbb#',
          '#f..__..#..y.__....#..__..f#',
          '#...__..#.cc.__.cc.#..__.z.#',
          '####oo#######oo#######oo####',
          '#__________________________#',
          '#__________________________#',
          '####oo#######oo#####oo######',
          '#...__.QQ.#..__#....__...xx#',
          '#...__....#TT__#.z..__...xx#',
          '#KKK...KKK#TTuu#VVVV...VV..#',
          '############################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      b: t.thing('medical_examination_couch', 1, 'e'),
      f: screen,
      S: cabinet('medical_stock', 'w'),
      R: cabinet('medical_stock', 'e'),
      c: t.thing('chair', 2),
      K: t.thing('medical_card_file', 2),
      Q: t.shelf('medical_filler', 's'),
      T: t.thing('toilet', 2),
      u: t.thing('washbasin', 2, 'n'),
      V: t.shelf('medical_stock'),
      x: t.crate('medical_stock'),
      y: patient,
      z: medic,
    },
    entrance: [14, 3],
  }),
  // A forecourt with the staff car in its bay; treatment rooms either side of the reception, the pharmacy behind a
  // corridor, and the ward and the nurse's station upstairs.
  kit.site({
    sign: { title: 'HEALTH CENTRE', text: 'Reception on the right. Ward upstairs.', width: 6, color: '#e9e4d6' },
    ...site('medical_health_centre', 'health_centre', 'Tier3', ['work_site_render', 'work_site_brick']),
    storeys: [
      {
        id: 'ground',
        height: 7,
        stair: { climb: 'e' },
        rooms: {
          forecourt: [16, 5],
          reception: [17, 13],
          treatment_room: [7, 16],
          dressing_room: [27, 16],
          pharmacy: [9, 22],
        },
        legend: {
          D: t.door(),
          W: t.window(),
          // No pickup wreck: its blueprint is a bed with no cab, chassis or wheels (#2310), so the staff car is a hatchback.
          H: { ...t.outdoors(t.vehicle('hatchback', 3, 'n', 'roadside')), pad: true },
          B: t.outdoors(t.thing('medical_bin_enclosure', 2)),
          t: t.desk('medical_filler'),
          K: t.thing('medical_card_file', 2),
          c: t.thing('chair', 2),
          b: t.thing('medical_examination_couch', 1, 'e'),
          f: screen,
          S: cabinet('medical_stock', 'w'),
          R: cabinet('medical_stock', 'e'),
          w: t.thing('washbasin', 2, 'n'),
          P: cabinet(),
          x: t.crate('medical_stock'),
          V: t.shelf('medical_stock', 's'),
          y: patient,
          z: medic,
        },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,,',
          ',,,++++++++++,,;;;;,,,,,,,,,,,,,,,',
          ',,,HHHHHHHHH+,,;;;;,,,,,,,,,,,,,,,',
          ',,,HHHHHHHHH+,,;;;;,,,,,,,,,,,,,,,',
          ',,,HHHHHHHHH+,,;;;;,,,,,,,,,,,,,,,',
          ',,,HHHHHHHHH+,,;;;;,,,,,,,,,,,,,,,',
          ',,,HHHHHHHHH+,,;;;;,,,,,,,,,BB,,,,',
          ',,,++++++++++,,;;;;,,,,,,,,,BB,,,,',
          ',,,,,,,,,,,,,,,;;;;,,,,,,,,,,,,,,,',
          ',,###WWW####WWW#DD#WWW###WWW####,,',
          ',,#bbbb...S#.ttt__..KK#R...bbbb#,,',
          ',,#bbbb...S#.ttt__....#R...bbbb#,,',
          ',,#f....z..#....__....#.......f#,,',
          ',,#........#....__.y..#........#,,',
          ',,#...__...#c...__...c#...__...#,,',
          ',,#...__.ww#c...__...c#ww.__...#,,',
          ',,####oo########oo########oo####,,',
          ',,#____________________________#,,',
          ',,#____________________________#,,',
          ',,######oo######oo##############,,',
          ',,#xx...__..VV.#__.........ttt.#,,',
          ',,#xx...__.....#__..z......ttt.#,,',
          ',,#............#__ssssssss.....#,,',
          ',,#PPPP....PPPP#__ssssssss.....#,,',
          ',,##############################,,',
        ],
      },
      {
        id: 'upper',
        height: 7,
        rooms: { ward: [10, 16], nurse_station: [9, 22] },
        legend: {
          W: t.window(),
          E: t.window('e'),
          V: t.window('w'),
          r: t.rail(),
          b: t.thing('bed', 1),
          f: screen,
          t: t.desk('medical_filler'),
          P: cabinet('medical_filler'),
          K: t.thing('medical_card_file', 2),
          z: medic,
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
          ',,###WWW####WWW####WWW###WWW####,,',
          ',,#.bbfbbfbbfbbfbbfbbfbbfbb....E,,',
          ',,#.bbfbbfbbfbbfbbfbbfbbfbb....E,,',
          ',,#.bb.bb.bb.bb.bb.bb.bb.bb....E,,',
          ',,#.bb.bb.bb.bb.bb.bb.bb.bb....#,,',
          ',,#____________________________#,,',
          ',,#____________________________#,,',
          ',,########oo##########oo########,,',
          ',,#____________________________#,,',
          ',,#____________________________#,,',
          ',,######oo###############oo#####,,',
          ',,V.....__..KK.#.........__....#,,',
          ',,V.....__.....#.rrrrrrrr__..z.#,,',
          ',,V.ttt........#.rsssssss__....#,,',
          ',,#.ttt....PPPP#.rsssssss__....#,,',
          ',,##############################,,',
        ],
      },
    ],
    entrance: [17, 12],
  }),
];
