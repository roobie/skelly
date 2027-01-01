// What the work sites keep that homes do not: each table is one trade's stock, so a site is worth the trip for what
// its trade used. Entry weights are relative within their table.
local rows = import 'tools/jsonnet/lib/loot-rows.libsonnet';
local item = rows.item, table = rows.table, nothing = rows.nothing;
{
  loot: [
    {
      id: 'site_construction_stock', rolls: [2, 4],
      entries: [
        item('wooden_plank', 4, count=[2, 6]), item('nail_box', 3), item('sheet_steel', 2, count=[1, 3]),
        item('sheet_steel_small', 2, count=[1, 4]), item('fastener_pack', 2), item('door_bar', 1),
        item('hinge_set', 1), item('rope', 1), item('duct_tape', 1), table('building_materials', 3), nothing(2),
      ],
    },
    {
      id: 'site_machine_stock', rolls: [1, 3],
      entries: [
        item('scrap_steel', 4, count=[2, 5]), item('sheet_steel_small', 2, count=[1, 3]), item('small_spring', 2, count=[1, 3]),
        item('fastener_pack', 3), item('old_cable', 2, count=[1, 2]), item('hacksaw', 1, condition=[0.5, 1]),
        item('wrench', 1, condition=[0.5, 1]),
        item('scissor_jack', 1, condition=[0.5, 1]), item('bottle_jack', 0.5, condition=[0.5, 1]),
        item('whetstone', 1), item('repair_kit', 1), item('blowtorch', 0.5, condition=[0.5, 1]),
        item('gas_canister', 1), item('workshop_manual', 0.5), table('building_tools', 2), nothing(3),
      ],
    },
    {
      id: 'site_fuel_stock', rolls: [1, 3],
      entries: [
        item('jerry_can', 3), item('diesel_can', 3), item('gas_canister', 3), item('lamp_oil', 3),
        item('road_flare', 2, count=[1, 3]),
        item('lighter', 1), item('matches', 1), item('rag', 2, count=[1, 3]), nothing(3),
      ],
    },
    {
      id: 'site_timber_stock', rolls: [2, 4],
      entries: [
        item('wooden_plank', 6, count=[3, 8]), item('wood_offcut', 4, count=[2, 6]), item('stick', 2, count=[2, 5]),
        item('hand_saw', 1, condition=[0.4, 1]), item('nails', 2, count=[10, 30]), item('rope', 1), nothing(2),
      ],
    },
    {
      id: 'site_freight_goods', rolls: [2, 4],
      entries: [
        item('canned_beans', 3, count=[2, 6]), item('canned_soup', 3, count=[2, 6]), item('water_bottle', 3, count=[2, 6]),
        item('crackers', 2, count=[1, 4]), item('soda_can', 2, count=[2, 6]), item('aa_battery', 2, count=[2, 6]),
        item('flashlight', 1), item('hiking_backpack', 0.5), item('jacket', 1), item('rubber_boots', 1),
        item('duct_tape', 1), item('nylon_cord', 1), table('junk', 2), nothing(3),
      ],
    },
    {
      id: 'site_lab_stock', rolls: [1, 3],
      entries: [
        item('antiseptic', 3), item('antibiotics', 2), item('morphine', 0.5), item('glass_lens', 2),
        item('circuit_board', 2), item('copper_wire', 2, count=[1, 3]), item('glowstick', 2, count=[1, 3]),
        item('electrical_repair_kit', 1), item('rechargeable_aa_battery', 1, count=[1, 4]),
        table('medical_stock', 2), nothing(4),
      ],
    },
    {
      id: 'site_survey_stock', rolls: [1, 2],
      entries: [
        item('regional_map', 4), item('compass', 1), item('field_manual', 1),
        item('dead_desk_lamp', 1), item('broken_clock', 1), item('broken_table_fan', 1), item('broken_toaster', 1),
        item('fuse', 1, count=[1, 3]), item('copper_wire', 1, count=[1, 3]), item('electrical_tape', 1),
        item('aa_battery', 2, count=[1, 4]), item('rechargeable_aa_battery', 1, count=[1, 2]),
        item('glowstick', 0.5), nothing(4),
      ],
    },
    {
      id: 'site_military_stores', rolls: [1, 3],
      entries: [
        table('hq_field_supplies', 4), table('armoury_ammunition', 2), item('field_manual', 0.5),
        item('utility_vest', 1, condition=[0.5, 1]),
        item('portable_radio', 0.5), item('frag_grenade', 0.3), item('night_vision_goggles', 0.1), nothing(4),
      ],
    },
  ],
}
