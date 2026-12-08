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
local locker = t.stocked('footlocker', 1, 'medical_filler');
local cabinet(loot='medical_stock', facing='n') = t.stocked('medical_cabinet', 3, loot, facing);
local samples(facing='n') = t.thing('sample_rack', 3, facing);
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
