// Military sites: what the army built or took over when it tried to hold the district, so they hold arms and kit.
import type { BriefBase, BuildingBrief, Face, Tier } from '../../../../tools/content/lib/map-types.ts';
import type { Site } from './site-kit.ts';
import * as kit from './site-kit.ts';
import * as t from './things.ts';

const brief: BriefBase = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic', 'balkan'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
// `styles` lists the looks the site is built in, its own first; see `site-kit.ts`, `site`.
const site = (id: string, briefId: string, tier: Tier, styles: string[]) => ({
  id,
  brief: briefId,
  usage: ['Military'],
  tier,
  styles,
});
const soldier = t.spawn('military_shambler');
const rack = (facing: Face) => t.stocked('rifle_rack', 3, 'armoury_arms', facing);
const ammo = t.stocked('ammo_crate', 2, 'armoury_ammunition');
const locker = t.stocked('footlocker', 1, 'equipment_locker');
const fieldDesk = (facing: Face = 'n', loot = 'hq_field_supplies') => t.stocked('field_desk', 2, loot, facing);
const cabinet = t.stocked('hq_weapon_cabinet', 5, 'armoury_arms');
const cot = t.thing('camp_cot', 1);
const pallets = t.stocked('site_pallet_stack', 3, 'site_military_stores');
const cargoTruck = (facing: Face) => t.vehicle('military_cargo_truck', 6, facing, 'army');
const tactical = (facing: Face) => t.vehicle('light_tactical_vehicle', 5, facing, 'army');

export const briefs: BuildingBrief[] = [
  {
    ...brief,
    id: 'guard_post',
    plot: { along: 18, depth: 16 },
    // Two storeys: the lookout is up the stair.
    storeys: [2, 2],
    styles: ['work_site_block', 'work_site_timber', 'work_site_sheet'],
    program: {
      watch_room: {
        purpose: 'One room for the picket: a desk for the log, a rack by the front wall and a locker for kit.',
      },
      lookout: {
        purpose: 'The tower room over the back corner, up the stair from the watch room, with a window on every face.',
      },
    },
    references: [
      'Road checkpoints and gate guardhouses of conscript armies of the 1970s and 1980s in Finland, Sweden, Austria ' +
        'and Yugoslavia: a one-room hut or blockwork box beside the road, sandbagged in front when the post was live, ' +
        'a barrier across the road and a watch tower over the hut where the road had to be seen far off.',
    ],
    facade:
      'A small flat-roofed box with a door and a window facing the road, a tower glazed on every face over its back ' +
      'corner, and sandbag walls either side of the way in.',
    cover:
      'The sandbags give cover to a crouched body in front; inside there is one door, and the only place to fall back to ' +
      'is up the stair into the tower, which sees every way and has no other way down.',
  },
  {
    ...brief,
    id: 'barrack_block',
    plot: { along: 32, depth: 15 },
    storeys: [2, 2],
    styles: ['work_site_block', 'work_site_brick', 'work_site_timber'],
    program: {
      hall: { purpose: 'The stair hall from the front door, the way to every room.' },
      day_room: {
        purpose: 'Where the section ate, was briefed and drew its stores: tables, the duty desk and the store shelves.',
        serves: ['storage'],
      },
      wash_room: {
        purpose: 'Sinks under the front window, toilets and showers at the back.',
        serves: ['washing', 'toilet', 'bathing'],
      },
      dormitory: { purpose: 'The section room upstairs: twelve cots in two rows, a locker at the foot of each.' },
      nco_room: { purpose: "The section commander's room across the stair hall: his cot, his locker and his desk." },
    },
    references: [
      'Two-storey barrack blocks of Nordic and Central European garrisons and training areas, 1950s to 1980s: a ' +
        'central door and stair, day room and washrooms below, dormitories above.',
    ],
    facade:
      'A plain two-storey block with the door in the middle and rows of windows either side, the same on every block of the camp.',
    cover:
      'The stair hall splits the block in two: each room has one doorway onto it, and upstairs the one way down is the stair.',
  },
  {
    ...brief,
    id: 'armoury',
    plot: { along: 40, depth: 32 },
    styles: ['work_site_block'],
    program: {
      guard_room: {
        purpose: 'The room every visitor passes: the duty desk and the log, in front of the barred inner door.',
      },
      issue_room: {
        purpose: 'Where arms were signed out over the counter, the clerk behind it and the stores shelf at his back.',
      },
      cleaning_room: { purpose: 'Benches where weapons were stripped and cleaned after firing, and the kit lockers.' },
      arms_store: { purpose: 'The strongroom: rifle racks down both walls, the locked cabinets across the back.' },
      ready_store: {
        purpose: 'The ready-use store at the back: a day of ammunition either side of the railed stair head.',
      },
      magazine: {
        purpose:
          'The cellar under the back store, down its stair: ammunition boxes in rows either side of the one way ' +
          'through and the reserve cabinets at the far wall, apart from the arms.',
        cellar: true,
      },
    },
    references: [
      'Unit armouries and ammunition stores of the 1960s to 1980s: a windowless reinforced-concrete block with a guard ' +
        'room in front, one barred door to the stores behind it, arms and ammunition kept in separate rooms.',
      'Magazines sunk under or beside depot stores of Cold War garrisons in Sweden, Finland and Switzerland: a concrete ' +
        'cellar below the ready-use store, reached by one stair, so a fire or a blast above leaves the reserve below.',
    ],
    facade:
      'A tall blank concrete front with one steel door, no windows, a band of sandbag blast walls across it and a ' +
      'military vehicle parked to one side.',
    cover:
      'Hard cover everywhere and one way through: the barred inner door is a choke point for whoever holds either ' +
      'side of it, and the stores open off one corridor behind it.',
  },
  {
    ...brief,
    id: 'command_post',
    plot: { along: 26, depth: 22 },
    // The blockhouse and its roof; the bunker's two levels are cellars, which the count leaves out.
    storeys: [2, 2],
    styles: ['work_site_block'],
    program: {
      duty_room: {
        purpose:
          "Inside the door: the duty officers' desks, the rack by the back wall and the stair down to the bunker.",
      },
      signals_room: { purpose: 'The radio desks under the front windows and the signal stores along the wall.' },
      roof_post: {
        purpose: 'The stair hut onto the flat roof, which is sandbagged round as a lookout over the square.',
      },
      operations_room: {
        purpose:
          "The bunker's working level: the map table, the staff desks and its stores, lit off its own generator.",
        cellar: true,
      },
      plant_room: { purpose: 'The generator and its fuel, walled off the operations room.', cellar: true },
      strongroom: {
        purpose: 'The deepest level, down a second stair: the cabinets, rack and ammunition kept for a last stand.',
        cellar: true,
      },
    },
    references: [
      'Battalion and regimental command posts of Nordic and Central European garrisons, 1960s to 1980s: a low concrete ' +
        'blockhouse at the head of the parade ground, its roof a sandbagged observation post, over a protected bunker of ' +
        'two levels, the operations room above and the reserve store below, with its own generator.',
      'Swiss and Swedish civil-defence and command bunkers of the Cold War: a stair down through a blast-proof shell, a ' +
        'plant room off the working level, and the deepest room the most protected.',
    ],
    facade:
      'A plain concrete blockhouse with one door and a window either side facing the square, sandbags either ' +
      'side of the way in and a sandbag parapet round its roof, with a stair hut at the back corner.',
    cover:
      'Above ground the duty room and the signals room part off one hall; below, each level has one stair in and ' +
      'one stair down, so whoever holds a stair head holds the level under it, and the strongroom has no other way out.',
  },
  {
    ...brief,
    id: 'vehicle_shed',
    plot: { along: 54, depth: 32 },
    styles: ['work_site_sheet', 'work_site_block'],
    program: {
      vehicle_bay: {
        purpose:
          "The tall hall the unit's trucks were parked and serviced in, a roller door to each bay and the spares stacked along the back.",
        serves: ['storage'],
      },
      workshop: {
        purpose:
          "The fitters' room off the end of the hall: benches under the front windows, spares shelving and crates of stores.",
      },
    },
    references: [
      'Motor pool sheds of Nordic and Central European garrisons, 1960s to 1980s: a long flat-roofed hall of sheet steel ' +
        'or blockwork on a grid of columns, a roller door to each vehicle bay along the front, and a workshop at one end.',
    ],
    facade: 'A long low front of three roller doors and a man door, the workshop windows at the end.',
    cover:
      'Walls part the hall into three bays, each with its parked trucks for cover, joined only by the back aisle and its ' +
      'two columns; the one door into the workshop is the only choke point, and the roller doors open every bay to the yard.',
  },
];

export const sites: Site[] = [
  // The hut, with a tower over its back corner. The flight climbs east along the back wall from the watch room; the
  // tower is as long as the flight's well and landing, and a rail keeps the lookout off the well.
  kit.site({
    sign: { title: 'CHECKPOINT', text: 'Stop. Show your papers.', width: 4 },
    ...site('military_checkpoint', 'guard_post', 'Tier1', ['work_site_timber', 'work_site_block', 'work_site_sheet']),
    storeys: [
      {
        id: 'ground',
        height: 6,
        rooms: { watch_room: [8, 9] },
        stair: { climb: 'e' },
        plan: [
          ',,,,,,::::,,,,,,',
          ',xx,,,;;;;,,,xx,',
          ',xx,,,;;;;PP,xx,',
          ',,,,,,;;;;,,,,,,',
          ',,#####DD#WWW#,,',
          ',,#RRRR__...a#,,',
          ',,#....__....#,,',
          ',,#LL.z__fff.#,,',
          ',,#._____fff.#,,',
          ',,#._____....#,,',
          ',,#.__sssssss#,,',
          ',,#a__sssssss#,,',
          ',,############,,',
          ',,,,,,,,,,,,,,,,',
        ],
      },
      {
        id: 'tower',
        rooms: { lookout: [12, 8] },
        legend: { N: t.window('n'), S: t.window('s'), E: t.window('e'), V: t.window('w'), r: t.rail() },
        plan: [
          ',,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,',
          ',,************,,',
          ',,************,,',
          ',,***###NNN###,,',
          ',,***V.....__E,,',
          ',,***V...z.__E,,',
          ',,***Vrrrrr__E,,',
          ',,***#ssssss_#,,',
          ',,***#ssssss_#,,',
          ',,***###SSS###,,',
          ',,,,,,,,,,,,,,,,',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      x: t.sandbags,
      P: { ...t.outdoors(t.thing('site_barrier_pole', 8)), pad: true },
      // The field supplies hold nothing at Tier1, so the picket's desk draws the stores.
      f: fieldDesk('s', 'site_military_stores'),
      L: locker,
      R: rack('s'),
      a: t.stocked('ammo_can', 1, 'armoury_ammunition'),
      z: soldier,
    },
    entrance: [8, 6],
  }),
  // A stair hall from the front door between the day room and the wash room, the dormitory and the NCO's room over them.
  kit.site({
    sign: { title: 'BARRACKS', text: 'Lights out at ten.', width: 4 },
    ...site('military_barrack_block', 'barrack_block', 'Tier2', [
      'work_site_block',
      'work_site_brick',
      'work_site_timber',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 7,
        stair: { climb: 'n' },
        rooms: { hall: [17, 8], day_room: [11, 5], wash_room: [22, 5] },
        legend: {
          D: t.door(),
          W: t.window(),
          t: t.thing('kitchen_table', 2),
          c: t.thing('chair', 2),
          f: fieldDesk(),
          S: t.shelf('site_military_stores'),
          k: t.crate('camp_supplies'),
          u: t.thing('utility_sink', 2, 's'),
          T: t.thing('toilet', 2),
          h: t.thing('shower_tray', 4),
          y: soldier,
          z: soldier,
        },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,',
          '###WWW##WWW#####DD#####WWW####',
          '#.........___o______o__uuuuuu#',
          '#.........___o______o__......#',
          '#.c.c.c.c.__.#..__ss#________#',
          '#.ttt.ttt.__.#..__ss#________#',
          '#.ttt.ttt.__.#..__ss#........#',
          '#.c.c.c.c.__.#..__ss#........#',
          '#............#..__ss#.....z..#',
          '#...y........#..__ss#........#',
          '#........fff.#..__ss#........#',
          '#........fff.#..__ss#........#',
          '#......kk....#..____#TTTThhhh#',
          '#SS.SS.kk....#..____#TTTThhhh#',
          '##############################',
        ],
      },
      {
        id: 'upper',
        height: 7,
        rooms: { dormitory: [5, 8], nco_room: [22, 4] },
        legend: {
          W: t.window(),
          V: t.window('s'),
          r: t.rail(),
          b: cot,
          L: t.stocked('footlocker', 1, 'site_military_stores'),
          g: fieldDesk('s', 'site_military_stores'),
          S: t.shelf('site_military_stores'),
          z: soldier,
        },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          '###WWW##WWW############WWW####',
          '#bbbbbbbbbbbb#______o__..bb..#',
          '#bbbbbbbbbbbb#______o__..bb..#',
          '#bbbbbbbbbbbb#______#__..bb..#',
          '#bbbbbbbbbbbb#____ss#__..bb..#',
          '#LLLLLLLLLLLL#___rss#....LL..#',
          '#____________o___rss#........#',
          '#____________o___rss#........#',
          '#LLLLLLLLLLLL#...rss#...z....#',
          '#bbbbbbbbbbbb#...rss#........#',
          '#bbbbbbbbbbbb#...rss#........#',
          '#bbbbbbbbbbbb#...rrr#.ggg....#',
          '#bbbbbbbbbbbb#......#.ggg..SS#',
          '###VVV##VVV###################',
        ],
      },
    ],
    entrance: [16, 3],
  }),
  // Guard room, issue room and cleaning room across the front, a corridor behind the barred inner door, and the arms
  // store and the ready store apart at the back; the vehicle stands in the yard beside it. The magazine is the cellar
  // under the ready store, down the railed stair, and the deepest prize of the run, so its storey ranks over the rest.
  kit.site({
    sign: { title: 'ARMOURY', text: 'Authorised personnel only.', width: 4 },
    ...site('military_armoury', 'armoury', 'Tier3', ['work_site_block']),
    cellars: 1,
    storeys: [
      {
        id: 'cellar',
        height: 6,
        tier: 'Tier4',
        stair: { climb: 'n' },
        rooms: { magazine: [23, 26] },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,################,,,,,,,',
          ',,,,,,,,,,,,,,,#HHH........GGG#,,,,,,,',
          ',,,,,,,,,,,,,,,#HHH........GGG#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...ss...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...ss...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#......ss......#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...ss...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...ss.z.aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#......ss......#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...ss...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...__...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#______________#,,,,,,,',
          ',,,,,,,,,,,,,,,#______________#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...__...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,#.aa...__...aa.#,,,,,,,',
          ',,,,,,,,,,,,,,,################,,,,,,,',
        ],
      },
      {
        id: 'ground',
        height: 9,
        rooms: {
          guard_room: [17, 8],
          issue_room: [25, 9],
          cleaning_room: [5, 8],
          arms_store: [8, 20],
          ready_store: [23, 17],
        },
        legend: { r: t.rail() },
        plan: [
          ',,,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,,,,',
          'xxxxxxxxxxxxxxxx;;;;xxxxxxxxxxxxxxxxxx',
          'xxxxxxxxxxxxxxxx;;;;xxxxxxxxxxxxxxxxxx',
          'xxxxxxxxxxxxxxxx;;;;xxxxxxxxxxxxxxxxxx',
          '################AA#############,,,,,,,',
          '#www__www.#fff..__L#........V.#,,,,,,,',
          '#www__www.#fff..__L#....z...V.#,hhhhh,',
          '#...__....#.....__.#.CCCCCC...#,hhhhh,',
          '#...__....#.y...__.#....__....#,hhhhh,',
          '#kk.__..L.#.....__.#....__....#,hhhhh,',
          '#kk.__..L.#.....__.#....__....#,hhhhh,',
          '####oo##########BB######oo#####,hhhhh,',
          '#_____________________________#,hhhhh,',
          '#_____________________________#,hhhhh,',
          '#######oo#############oo#######,hhhhh,',
          '#......__......#.aa...__..aa..#,hhhhh,',
          '#......__......#.aa...__..aa..#,,,,,,,',
          '#R.....__.....Q#......__......#,,,,,,,',
          '#R.....__.....Q#.aa...ss..aa..#,,,,,,,',
          '#R.....__.....Q#.aa..rssr.aa..#,,,,,,,',
          '#R..z..__.....Q#.....rssr.....#,,,,,,,',
          '#R.....__.....Q#....yrssr.....#,,,,,,,',
          '#R.....__.....Q#.aa..rssr.aa..#,,,,,,,',
          '#R.....__.....Q#.aa..rssr.aa..#,,,,,,,',
          '#R.....__.....Q#.....rrrr.....#,,,,,,,',
          '#R.....__.....Q#.aa........aa.#,,,,,,,',
          '#R.....__.....Q#.aa........aa.#,,,,,,,',
          '#R..HHH..GGG..Q#..............#,,,,,,,',
          '#R..HHH..GGG..Q#.............c#,,,,,,,',
          '###############################,,,,,,,',
        ],
      },
    ],
    legend: {
      A: t.door('steel_armoury_door'),
      B: t.door('steel_armoury_door'),
      x: t.sandbags,
      f: fieldDesk('s'),
      // Guard-room equipment footlocker carries riot protection (stab vests and helmets) under Police anchor usage.
      L: t.stocked('footlocker', 1, 'equipment_locker', 'e', { lootUsage: ['Police'] }),
      w: t.thing('workbench', 2),
      k: t.crate('camp_supplies'),
      C: t.thing('counter', 2, 's'),
      V: t.shelf('site_military_stores', 'w'),
      R: rack('e'),
      Q: rack('w'),
      H: cabinet,
      G: cabinet,
      a: ammo,
      c: t.stocked('ammo_can', 1, 'armoury_ammunition'),
      h: t.outdoors(tactical('e')),
      y: soldier,
      z: soldier,
    },
    entrance: [17, 6],
  }),
  // A blockhouse at the head of the parade square over a bunker of two levels. The duty room's stair goes down to the
  // operations room, its slab carried on two columns, with the generator and its fuel in the plant room beside it, and
  // a second stair goes from there to the strongroom, cut into the solid concrete that carries the operations room's
  // floor; the signals room's stair goes up to the hut on the sandbagged roof. The strongroom ranks a tier above the
  // floors over it, so it is the run's second find after the armoury's magazine.
  kit.site({
    sign: { title: 'COMMAND POST', text: 'Report to the duty officer.', width: 6 },
    ...site('military_command_post', 'command_post', 'Tier2', ['work_site_block']),
    cellars: 2,
    storeys: [
      {
        id: 'strongroom',
        height: 6,
        tier: 'Tier3',
        stair: { climb: 'n' },
        rooms: { strongroom: [21, 13] },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',######################,',
          ',#############HHHGGG..#,',
          ',#############HHHGGGss#,',
          ',#############......ss#,',
          ',#############aa....ss#,',
          ',#############aa..z.ss#,',
          ',#############.l....ss#,',
          ',#############aa....ss#,',
          ',#############aa....ss#,',
          ',#############________#,',
          ',#############RRRR.l__#,',
          ',######################,',
          ',######################,',
          ',######################,',
          ',######################,',
          ',######################,',
          ',######################,',
        ],
      },
      {
        id: 'operations',
        height: 6,
        stair: { climb: 'n' },
        rooms: { operations_room: [5, 5], plant_room: [5, 16] },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',######################,',
          ',#..__________________#,',
          ',#ss__________________#,',
          ',#ss__l.............ss#,',
          ',#ss__..pppp.......rss#,',
          ',#ss__..pppp..fff..rss#,',
          ',#ss__..pppp..fff..rss#,',
          ',#ss__...C....C...zrss#,',
          ',#ss__..fff..fff...rss#,',
          ',#____..fff..fff..lrrr#,',
          ',#______..........kk..#,',
          ',###oo####........kk..#,',
          ',#gg__ddd#....SS..SS..#,',
          ',#gg__ddd#............#,',
          ',#....ddd#..LL....l...#,',
          ',#l......#..LL........#,',
          ',######################,',
        ],
      },
      {
        id: 'ground',
        height: 6,
        stair: { climb: 's' },
        rooms: { duty_room: [7, 6], signals_room: [15, 10] },
        plan: [
          ',,,,,,,,,,,::,,,,,,,,,,,',
          ',,,,,,xxxxx;;xxxxx,,,,,,',
          ',,,,,,,,,,,;;,,,,,,,,,,,',
          ',###WWW####DD###WWW####,',
          ',#........#__#..fff...#,',
          ',#________o__#..fff...#,',
          ',#ss______o__#........#,',
          ',#ssr.fff.#__#SS....SS#,',
          ',#ssr.fff.#__#........#,',
          ',#ssr.....#__o________#,',
          ',#ssr..fff#__o________#,',
          ',#ssr..fff#__#..y...ss#,',
          ',#rr..z...#__#......ss#,',
          ',#........#__#SS....ss#,',
          ',#LL..LL..#__#......ss#,',
          ',#........#__#SS....ss#,',
          ',#........#__#......ss#,',
          ',#.....kk.#__#kk....ss#,',
          ',#RRRR.kk.#__#kk......#,',
          ',######################,',
        ],
      },
      {
        id: 'roof',
        rooms: { roof_post: [21, 18] },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,',
          ',xxxxxxxxxxxxxxxxxxxxxx,',
          ',x********************x,',
          ',x********************x,',
          ',x********************x,',
          ',x********************x,',
          ',x********************x,',
          ',x********************x,',
          ',x****************#####,',
          ',x****************#rss#,',
          ',x****************#rss#,',
          ',x****************#rss#,',
          ',x****************#rss#,',
          ',x****************#rss#,',
          ',x****************#.ss#,',
          ',x****************o___#,',
          ',x****************o___#,',
          ',xxxxxxxxxxxxxxxxx#####,',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      x: t.sandbags,
      r: t.rail(),
      C: t.column(6),
      f: fieldDesk('s'),
      p: t.stocked('site_plan_table', 2, 'hq_field_supplies'),
      L: locker,
      S: t.shelf('site_military_stores'),
      k: t.crate('site_military_stores'),
      R: rack('n'),
      H: cabinet,
      G: cabinet,
      a: ammo,
      g: t.thing('fuel_generator', 2, 's', { fixed: true }),
      d: t.stocked('site_drum_stack', 3, 'site_fuel_stock'),
      l: t.thing('electric_lamp', 3, null, { fixed: true }),
      y: soldier,
      z: soldier,
    },
    entrance: [12, 2],
  }),
  // A fenced yard with a gate hut, a hall of stores on columns, and the work room under the office storey at its east end.
  kit.site({
    sign: { title: 'SUPPLY DEPOT', text: 'Sign for everything you take.', width: 6 },
    ...site('military_supply_depot', 'works_depot', 'Tier3', [
      'work_site_sheet',
      'work_site_block',
      'work_site_brick',
      'work_site_render',
    ]),
    storeys: [
      {
        id: 'ground',
        height: 6,
        stair: { climb: 'e' },
        rooms: { yard: [17, 6], stores_hall: [17, 15], work_room: [26, 14] },
        legend: {
          D: t.door(),
          E: t.door(),
          W: t.window(),
          F: t.fence,
          C: t.column(6),
          H: t.outdoors(cargoTruck('n')),
          h: t.outdoors(tactical('n')),
          p: pallets,
          q: t.outdoors(pallets),
          a: ammo,
          c: t.crate('camp_supplies'),
          U: t.shelf('site_military_stores', 's'),
          T: t.shelf('equipment_locker'),
          w: t.thing('workbench', 2),
          V: t.shelf('site_military_stores', 'w'),
          y: soldier,
          z: soldier,
        },
        plan: [
          ',,,,,,,,,,,,,,,::::,,,,,,,,,,,,,,,',
          'FFFFFFFFFFFFFFF;;;;FFFFFFFFFFFFFFF',
          'F,,,,,,,,,,,,,,;;;;####,qqq,qqq,,F',
          'FHHHHHHHHHHHHHHH;;;o__#,qqq,qqq,,F',
          'FHHHHHHHHHHHHHHH;;;o__#,,,,,,,,,,F',
          'FHHHHHHHHHHHHHHH;;;####hhhhhhhhhhF',
          'FHHHHHHHHHHHHHHH;;;,,,,hhhhhhhhhhF',
          'FHHHHHHHHHHHHHHH;;;,,,,hhhhhhhhhhF',
          'FHHHHHHHHHHHHHHH;;;,,,,hhhhhhhhhhF',
          'F,,,,,,,,,,,,,,;;;;,,,,hhhhhhhhhhF',
          'F,,,,,,,,,,,,,,;;;;;;;;;;;;,,,,,,F',
          'F,,,,,,,,,,,,,,;;;;;;;;;;;;,,,,,,F',
          '#####WWW##WWW###DD#######EE#######',
          '#ppp.aa.aa.aa...__UU.#...__.www..#',
          '#ppp.aa.aa.aa...__...#...__.www..#',
          '#ppp............__...#...__......#',
          '#ppp....C.y.C...__...#...__....V.#',
          '#...............__...#...__....V.#',
          '#..._________________#...__......#',
          '#..._________________#...__..z...#',
          '#...............__...#...__......#',
          '#cc.cc..C...C...__...#_____......#',
          '#cc.cc.......aa.__...#_____......#',
          '#ppp.ppp.ppp.aa.__...#__sssssss..#',
          '#ppp.ppp.ppp....__TT.#__sssssss..#',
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
          f: fieldDesk('s'),
          V: t.shelf('equipment_locker', 'w'),
          z: soldier,
        },
        plan: [
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,****,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,****,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,****,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,****,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
          '*********************###NNN#NNN###',
          '*********************#..........V#',
          '*********************#.fff..fff.V#',
          '*********************#.fff..fff..#',
          '*********************#...........E',
          '*********************#...........E',
          '*********************#...z.......E',
          '*********************#.......____#',
          '*********************#.......____#',
          '*********************#.......____#',
          '*********************#rrrrrrrr___#',
          '*********************#rrssssss___#',
          '*********************#rrssssss___#',
          '*********************#############',
        ],
      },
    ],
    entrance: [17, 14],
  }),
  // A tall hall of three vehicle bays behind roller doors, parted by walls that carry the roof's span, a back aisle on
  // a row of columns with spares along it, and the workshop through a doorway at its east end.
  kit.site({
    sign: { title: 'MOTOR POOL', text: 'Keys from the duty office.', width: 4 },
    ...site('military_vehicle_shed', 'vehicle_shed', 'Tier2', ['work_site_sheet']),
    storeys: [
      {
        id: 'ground',
        height: 7,
        rooms: { vehicle_bay: [36, 3], workshop: [45, 23] },
        plan: [
          ',,::::::::::::::::::::::::::::::::::::::::::::::::,,',
          '###RRRRRR######RRRRRR######RRRRRR##DD#####WWW##WWW##',
          '#...........#...........#..........__..#...........#',
          '#...........#...........#..........__..#...........#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#..www..www.#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#..www..www.#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#..........V#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#..........V#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#..........V#',
          '#..HHHHHH.z.#...hhhhh...#..HHHHHH..__..#..........V#',
          '#..HHHHHH...#...hhhhh...#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...........#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...........#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...........#..HHHHHH..__..#.....z.....#',
          '#..HHHHHH...#...........#..HHHHHH..__..#...........#',
          '#..HHHHHH...#...........#..HHHHHH..__..#...........#',
          '#...........#...........#..........__..#...........#',
          '#...........#...........#.....y....__..#...........#',
          '#...........#...........#..........__..#...........#',
          '#______________________________________o___________#',
          '#______________________________________o___________#',
          '#......................................#...........#',
          '#......................................#...........#',
          '#.ppp.ppp...C..cc.cc....C...aa.aa......#..kk.kk....#',
          '#.ppp.ppp......cc.cc........aa.aa......#..kk.kk....#',
          '#.................................SSSS.#...........#',
          '####################################################',
        ],
      },
    ],
    legend: {
      D: t.door(),
      W: t.window(),
      R: { ...t.thing('workshop_roller_door', 5), wall: true },
      C: t.column(7),
      H: cargoTruck('e'),
      h: tactical('e'),
      p: pallets,
      c: t.crate('site_military_stores'),
      a: ammo,
      S: t.shelf('site_military_stores'),
      w: t.thing('workbench', 2),
      V: t.shelf('equipment_locker', 'w'),
      k: t.crate('camp_supplies'),
      y: soldier,
      z: soldier,
    },
    entrance: [36, 3],
  }),
];
