// Military sites: what the army built or took over when it tried to hold the district, so they hold arms and kit.
local kit = import 'site-kit.libsonnet';
local plans = import 'plans.libsonnet';
local t = import 'things.libsonnet';
local brief = {
  setting: 'modern_1980s',
  tags: ['late_modern', 'central_european', 'nordic', 'balkan'],
  eligibility: { settlementKinds: ['rural'] },
  storeys: [1, 1],
};
// `styles` lists the looks the site is built in, its own first; see `site-kit.libsonnet`, `site`.
local site(id, briefId, tier, styles) = { id: id, brief: briefId, usage: ['Military'], tier: tier, styles: styles };
local soldier = t.spawn('military_shambler');
local rack(facing) = t.stocked('rifle_rack', 3, 'armoury_arms', facing);
local ammo = t.stocked('ammo_crate', 2, 'armoury_ammunition');
local locker = t.stocked('footlocker', 1, 'equipment_locker');
local fieldDesk(facing='n', loot='hq_field_supplies') = t.stocked('field_desk', 2, loot, facing);
local cabinet = t.stocked('hq_weapon_cabinet', 5, 'armoury_cabinet');
local cot = t.thing('camp_cot', 1);
{
  briefs: [
    brief {
      id: 'guard_post',
      plot: { along: 18, depth: 16 },
      storeys: [1, 2],
      styles: ['work_site_block', 'work_site_timber', 'work_site_sheet'],
      program: {
        watch_room: { purpose: 'One room for the picket: a desk for the log, a rack by the front wall and a locker for kit.' },
        lookout: { purpose: 'The tower room over the back corner, up the stair from the watch room, with a window on every face.' },
      },
      references: [
        'Road checkpoints and gate guardhouses of conscript armies of the 1970s and 1980s in Finland, Sweden, Austria ' +
        'and Yugoslavia: a one-room hut or blockwork box beside the road, sandbagged in front when the post was live, ' +
        'with a watch tower over it where the road had to be seen far off.',
      ],
      facade: 'A small flat-roofed box with a door and a window facing the road, a tower glazed on every face over its back ' +
              'corner, and sandbag walls either side of the way in.',
      cover: 'The sandbags give cover to a crouched body in front; inside there is one door, and the only place to fall back to ' +
             'is up the stair into the tower, which sees every way and has no other way down.',
    },
    brief {
      id: 'barrack_block',
      plot: { along: 32, depth: 15 },
      styles: ['work_site_block', 'work_site_brick', 'work_site_timber'],
      program: {
        dormitory: { purpose: 'A section room: cots in a row under the front windows, a locker at the foot of each.' },
        day_room: { purpose: 'Where the section ate, was briefed and drew its stores: a table, the duty desk and the store shelf.', serves: ['storage'] },
      },
      references: [
        'Single-storey barrack huts and blocks of Nordic and Central European garrisons and training areas, 1950s to ' +
        '1980s: a central door and passage, a dormitory to one side and a day room to the other.',
      ],
      facade: 'A long low block with the door in the middle and one window either side, the same on every block of the camp.',
      cover: 'The passage splits the block in two: each room has one doorway onto it, so a body in either can be shut in or can hold the gap.',
    },
    brief {
      id: 'armoury',
      plot: { along: 24, depth: 20 },
      styles: ['work_site_block'],
      program: {
        guard_room: { purpose: 'The room every visitor passes: the duty desk and the issue log, in front of the inner door.' },
        arms_room: { purpose: 'The strongroom: rifle racks on the wall by the door, ammunition stacked at the sides, cabinets across the back.' },
      },
      references: [
        'Unit armouries and ammunition stores of the 1960s to 1980s: a windowless reinforced-concrete box with a guard ' +
        'room in front and one steel door into the store behind.',
      ],
      facade: 'A blank concrete front with one door, no windows, and sandbag walls flanking the way in.',
      cover: 'Hard cover everywhere and one way through: the inner door is a choke point for whoever holds either side of it.',
    },
  ],
  sites: [
    // The hut, with a tower over its back corner. The flight climbs east along the back wall from the watch room; the
    // tower is as long as the flight's well and landing, and a rail keeps the lookout off the well.
    kit.site(site('military_checkpoint', 'guard_post', 'Tier1',
                  ['work_site_timber', 'work_site_block', 'work_site_sheet'])
             {
      storeys: [
        {
          id: 'ground',
          rooms: { watch_room: [8, 9] },
          stair: { climb: 'e' },
          plan: [
            ',,,,,,::::,,,,,,',
            ',xx,,,;;;;,,,xx,',
            ',xx,,,;;;;,,,xx,',
            ',,,,,,;;;;,,,,,,',
            ',,#####DD#WWW#,,',
            ',,#RRRR__...a#,,',
            ',,#....__....#,,',
            ',,#LL..__fff.#,,',
            ',,#..____fff.#,,',
            ',,#..____.z..#,,',
            ',,#.a__ssssss#,,',
            ',,#..__ssssss#,,',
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
            ',,****##NNN###,,',
            ',,****V..z.__E,,',
            ',,****V....__E,,',
            ',,****Vrrrr__E,,',
            ',,****#sssss_#,,',
            ',,****#sssss_#,,',
            ',,****##SSS###,,',
            ',,,,,,,,,,,,,,,,',
          ],
        },
      ],
      legend: {
        D: t.door(), W: t.window(), x: t.sandbags,
        // The field supplies hold nothing at Tier1, so the picket's desk draws the stores.
        f: fieldDesk('s', 'site_military_stores'), L: locker, R: rack('s'), a: t.stocked('ammo_can', 1, 'armoury_ammunition'), z: soldier,
      },
      entrance: [8, 6],
    }),
    kit.site(site('military_barrack_block', 'barrack_block', 'Tier2',
                  ['work_site_block', 'work_site_brick', 'work_site_timber'])
             + plans.oneStorey(plans.block, {
      dormitory: plans.block.left, day_room: plans.block.right,
    }) {
      legend: plans.legend(plans.block, {
        D: t.door(), W: t.window(),
        b: cot, L: locker, t: t.thing('kitchen_table', 2), S: t.shelf('site_military_stores', 's'),
        f: fieldDesk(), k: t.crate('camp_supplies'), y: soldier, z: soldier,
      }),
    }),
    kit.site(site('military_armoury', 'armoury', 'Tier3', ['work_site_block']) + plans.oneStorey(plans.bunker, {
      guard_room: plans.bunker.front, arms_room: plans.bunker.back,
    }) {
      legend: plans.legend(plans.bunker, {
        A: t.door('steel_armoury_door'), B: t.door('steel_armoury_door'), x: t.sandbags,
        f: fieldDesk('s'), L: locker, R: rack('s'), Q: rack('s'), a: ammo, b: ammo, H: cabinet, G: cabinet,
        y: soldier, z: soldier,
      }),
    }),
    kit.site(site('military_supply_depot', 'works_depot', 'Tier3',
                  ['work_site_sheet', 'work_site_block', 'work_site_brick', 'work_site_render'])
             + plans.oneStorey(plans.compound, {
      yard: plans.compound.yard, stores_hall: plans.compound.left, work_room: plans.compound.right,
    }, 6) {
      legend: plans.legend(plans.compound, {
        D: t.door(), E: t.door(), W: t.window(), F: t.fence,
        c: ammo, m: plans.floor, b: cot, T: t.shelf('site_military_stores'), U: t.shelf('camp_supplies'),
        t: fieldDesk('s'), S: t.shelf('site_military_stores', 's'), w: t.thing('kitchen_table', 2), k: t.crate('camp_supplies'),
        V: t.shelf('equipment_locker'), y: soldier, z: soldier,
      }),
    }),
  ],
}
