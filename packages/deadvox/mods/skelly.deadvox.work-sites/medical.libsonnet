// Medical sites: where the district was treated, and where its laboratories worked, so they hold medicine and
// instruments.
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
local patient = t.spawn('shambler');
local locker = t.stocked('footlocker', 1, 'medical_filler');
local couch = t.thing('medical_examination_couch', 1);
local cabinet(loot='medical_stock', facing='n') = t.stocked('medical_cabinet', 3, loot, facing);
local samples(facing='n') = t.thing('sample_rack', 3, facing);
{
  briefs: [
    brief {
      id: 'aid_post',
      plot: { along: 16, depth: 14 },
      styles: ['work_site_render', 'work_site_timber', 'work_site_brick'],
      program: {
        treatment_room: { purpose: 'One room for the nurse: a desk for the cards, the dressings cupboard and a place to wash.', serves: ['washing'] },
      },
      references: [
        'Village first-aid and district-nurse posts of the 1960s to 1980s in Finland, Sweden and Austria: a rendered ' +
        'one-room building with a door and a window to the road, staffed a few days a week.',
      ],
      facade: 'A small rendered box with a door and a window on its front, clean lines and nothing to mark it but its tidiness.',
      cover: 'One room, one door, one window. Whoever is inside sees the way in and has no other way out.',
    },
    brief {
      id: 'clinic',
      plot: { along: 32, depth: 15 },
      styles: ['work_site_render', 'work_site_brick'],
      program: {
        treatment_room: { purpose: 'Couches in a row under the front windows, with screens of lockers between a patient and the door.' },
        dispensary: { purpose: 'The cards, the instruments and the locked medicines, across the passage from the patients.', serves: ['storage'] },
      },
      references: [
        'Rural health centres and polyclinic outposts of the 1960s to 1980s in the Nordic countries, Czechoslovakia and ' +
        'Yugoslavia: a single-storey rendered block, a central door and passage, treatment to one side and the ' +
        'dispensary to the other.',
      ],
      facade: 'A long low rendered front, the door in the middle and a window to either side.',
      cover: 'The passage divides the building; the couches and lockers break up the treatment room, the dispensary is open floor.',
    },
    brief {
      id: 'health_centre',
      plot: { along: 34, depth: 26 },
      styles: ['work_site_render', 'work_site_brick'],
      program: {
        forecourt: { purpose: 'The open forecourt where patients waited and the ambulance turned, crossed to reach either door.' },
        ward: { purpose: 'The larger room: beds along the front, the linen and dressings stores at the back.', serves: ['storage'] },
        dispensary: { purpose: 'The second room behind the same front: the duty desk, the instruments and the medicines.' },
      },
      references: [
        'District health centres and cottage hospitals of the 1960s to 1980s in the Nordic countries and Central ' +
        'Europe: a long low rendered range behind a forecourt, a ward at one end and the dispensary at the other.',
      ],
      facade: 'A long low rendered front across the back of an open forecourt, with two doors and a window.',
      cover: 'The forecourt is open ground under both doors; inside, the beds break up the ward and the two rooms join through one doorway.',
    },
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
      plot: { along: 24, depth: 20 },
      styles: ['work_site_block', 'work_site_render'],
      program: {
        reception: { purpose: 'The front room where visitors were logged and samples signed in, before the inner door.' },
        laboratory: { purpose: 'The closed laboratory: sample racks by the door, benches at the sides, the cold stores across the back.', serves: ['cold_storage'] },
      },
      references: [
        'Closed institute and works laboratories of the 1970s and 1980s: a windowless inner room reached through an ' +
        'office, built to keep what was inside from getting out.',
      ],
      facade: 'A blank front with one door and no windows; nothing says what was done here.',
      cover: 'Two rooms in line through one inner door. Whatever was shut in the laboratory is still between a visitor and the cold stores.',
    },
  ],
  sites: [
    kit.site(site('medical_aid_post', 'aid_post', 'Tier1', ['work_site_render', 'work_site_timber', 'work_site_brick'])
             {
      legend: plans.legend(plans.hut, {
        D: t.door(), W: t.window(),
        t: t.desk('medical_filler', 's'), S: cabinet('medical_stock', 'e'), c: t.crate('medical_filler'),
        k: t.thing('medical_card_file', 2), z: medic,
      }) + { w: t.thing('washbasin', 2, 'n') },
      storeys: [{ id: 'ground', rooms: { treatment_room: plans.hut.room }, plan: [
        ',,,::::,,,,,',
        '###DD#WWW###',
        '#..__......#',
        '#..__...ttt#',
        '#S.__...ttt#',
        '#S.______..#',
        '#..______.k#',
        '#....cc.z..#',
        '#....cc..ww#',
        '############',
      ] }],
      entrance: plans.hut.entrance,
    }),
    kit.site(site('medical_clinic', 'clinic', 'Tier2', ['work_site_render', 'work_site_brick'])
             + plans.oneStorey(plans.block, {
      treatment_room: plans.block.left, dispensary: plans.block.right,
    }) {
      legend: plans.legend(plans.block, {
        D: t.door(), W: t.window(),
        b: couch, L: locker, t: t.desk('medical_filler', 's'), S: cabinet('medical_stock', 's'),
        f: t.desk('medical_filler'), k: t.crate('medical_stock'), y: patient, z: medic,
      }),
    }),
    kit.site(site('medical_health_centre', 'health_centre', 'Tier3', ['work_site_render', 'work_site_brick'])
             + plans.oneStorey(plans.compound, {
      forecourt: plans.compound.yard, ward: plans.compound.left, dispensary: plans.compound.right,
    }) {
      legend: plans.legend(plans.compound, {
        D: t.door(), E: t.door(), W: t.window(), F: { kind: 'ground' },
        b: t.thing('bed', 1), c: t.crate('medical_stock'), T: cabinet(), U: cabinet('medical_filler'),
        t: t.desk('medical_filler', 's'), S: cabinet('medical_stock', 's'), w: t.thing('kitchen_table', 2), k: t.crate('medical_stock'),
        V: t.shelf('medical_stock'), y: patient, z: medic,
      }),
    }),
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
    kit.site(site('laboratory_research_block', 'research_block', 'Tier3', ['work_site_block', 'work_site_render']) {
      legend: plans.legend(plans.bunker, {
        A: t.door(), B: t.door('steel_armoury_door'),
        f: t.desk('desk', 's'), L: locker, R: plans.floor, Q: plans.floor,
        a: t.crate('site_lab_stock'), b: t.crate('site_lab_stock'),
        H: plans.floor, G: plans.floor, y: medic, z: t.spawn('acid_zombie'),
      }) + {
        r: samples('s'), q: cabinet('site_lab_stock', 's'), h: t.stocked('fridge', 4, 'site_lab_stock'), g: t.stocked('fridge', 4, 'medical_stock'),
      },
      storeys: [{ id: 'ground', rooms: { reception: plans.bunker.front, laboratory: plans.bunker.back }, plan: [
        ',,,,,,,,::::,,,,,,,,',
        ',,,,,,,,;;;;,,,,,,,,',
        ',,,,,,,,;;;;,,,,,,,,',
        '#########AA#########',
        '#fff.....__......LL#',
        '#fff.....__........#',
        '#...____________...#',
        '#.y.____________.y.#',
        '#########BB#########',
        '#rr.qq...__...qq.rr#',
        '#........__........#',
        '#aa.____________.bb#',
        '#aa.____________.bb#',
        '#hh...z......z..gg.#',
        '#hh.............gg.#',
        '####################',
      ] }],
      entrance: plans.bunker.entrance,
    }),
  ],
}
