// The gun authoring tool's part catalogue owns which gun parts are items; this pack adds only what a player sees of each.
// A part's model carries its authored mass, so its item takes no weight.
local catalogue = import 'packages/skelly-assets/models/guns/tables/catalogue.jsonnet';
local attachmentItems = import 'items-attachments.libsonnet';
local looks = {
  ar15_upper_flattop: { name: 'AR flat-top upper receiver', size: [1, 3] },
  receiver_ar_large: { name: 'AR-10 upper receiver', size: [1, 4] },
  ar15_charging_handle: { name: 'AR charging handle', size: [1, 1] },
  charging_handle_ar_large: { name: 'AR-10 charging handle', size: [1, 1] },
  ar15_bolt_carrier: { name: 'AR bolt carrier', size: [1, 2] },
  bolt_carrier_ar_large: { name: 'AR-10 bolt carrier', size: [1, 2] },
  ar15_lower: { name: 'AR lower receiver', size: [2, 2] },
  lower_ar_large: { name: 'AR-10 lower receiver', size: [2, 2] },
  ar15_barrel_16_mid: { name: 'AR 16-inch mid-length barrel', size: [1, 4] },
  barrel_ar_large_medium: { name: 'AR-10 barrel', size: [1, 4] },
  handguard_ar_large_clamped: { name: 'AR-10 handguard', size: [1, 3], buoyancy: 'provisions' },
  handguard_ar_large_free_float: { name: 'AR-10 rail', size: [1, 4] },
  barrel_ar_large_long: { name: 'AR-10 long barrel', size: [1, 5] },
  grip_ar_long: { name: 'Long pistol grip', size: [1, 2], buoyancy: 'provisions' },
  stock_m4_long: { name: 'M4 stock, long', size: [2, 3], buoyancy: 'provisions' },
  ar15_grip: { name: 'AR pistol grip', size: [1, 2], buoyancy: 'provisions' },
  ar15_stock_collapsible: { name: 'AR collapsible stock', size: [2, 3], buoyancy: 'provisions' },
  ar15_flash_hider: { name: 'AR flash hider', size: [1, 1] },
  ar15_gas_block_low: { name: 'AR low-profile gas block', size: [1, 1] },
  ar15_handguard_free_float: { name: 'AR free-floating railed handguard', size: [1, 4] },
  ar15_port_cover: { name: 'AR ejection port cover', size: [1, 1] },
  ar15_tube_carbine: { name: 'AR carbine buffer tube', size: [1, 3] },
  receiver_ak: { name: 'AK receiver', size: [1, 3] },
  bolt_carrier_ak: { name: 'AK bolt carrier', size: [1, 2] },
  lower_ak: { name: 'AK trigger housing', size: [1, 2] },
  barrel_ak_medium: { name: 'AK barrel', size: [1, 4] },
  handguard_ak: { name: 'AK handguard', size: [1, 2], buoyancy: 'wood' },
  gas_cylinder_ak: { name: 'AK gas tube', size: [1, 2] },
  gas_block_ak: { name: 'AK gas block', size: [1, 1] },
  grip_ak: { name: 'AK pistol grip', size: [1, 2], buoyancy: 'wood' },
  stock_ak_long: { name: 'AK buttstock', size: [2, 3], buoyancy: 'wood' },
  rear_sight_ak: { name: 'AK rear sight', size: [1, 1] },
  front_sight_ak: { name: 'AK front sight', size: [1, 1] },
  receiver_pump: { name: 'Pump receiver', size: [1, 3] },
  bolt_carrier_pump: { name: 'Pump bolt carrier', size: [1, 2] },
  lower_pump: { name: 'Pump trigger housing', size: [1, 2] },
  barrel_pump_medium: { name: 'Pump shotgun barrel', size: [1, 4] },
  front_bead: { name: 'Front bead sight', size: [1, 1] },
  tube_magazine: { name: 'Shotgun magazine tube', size: [1, 3] },
  forend_pump: { name: 'Pump forend', size: [1, 2], buoyancy: 'wood' },
  stock_tapered_medium: { name: 'Tapered stock', size: [2, 3], buoyancy: 'wood' },
  pistol_frame: { name: 'Pistol frame', size: [2, 2], buoyancy: 'provisions' },
  pistol_slide: { name: 'Pistol slide', size: [1, 2] },
  barrel_pistol: { name: 'Pistol barrel', size: [1, 2] },
  revolver_frame: { name: 'Revolver frame', size: [2, 2] },
  revolver_barrel: { name: 'Revolver barrel', size: [1, 2] },
  revolver_cylinder: { name: 'Revolver cylinder', size: [1, 1] },
  revolver_crane: { name: 'Revolver crane', size: [1, 1] },
  revolver_ejector: { name: 'Revolver ejector', size: [1, 1] },
  revolver_grip: { name: 'Revolver grip', size: [1, 2], buoyancy: 'wood' },
  revolver_hammer: { name: 'Revolver hammer', size: [1, 1] },
  revolver_trigger: { name: 'Revolver trigger', size: [1, 1] },
  receiver_sporter: { name: 'Sporter receiver', size: [1, 3] },
  bolt_carrier_bolt: { name: 'Bolt carrier', size: [1, 2] },
  bolt_handle_sporter: { name: 'Bolt handle', size: [1, 1] },
  bolt_knob_sporter: { name: 'Bolt knob', size: [1, 1] },
  lower_sporter: { name: 'Sporter trigger housing', size: [1, 2] },
  barrel_sporter_long: { name: 'Sporter barrel', size: [1, 4] },
  handguard_sporter: { name: 'Sporter forend', size: [1, 3], buoyancy: 'wood' },
  integral_magazine: { name: 'Integral magazine', size: [1, 2] },
  stock_sporting_medium: { name: 'Sporting stock', size: [2, 3], buoyancy: 'wood' },
  front_sight_sporter: { name: 'Sporting front sight', size: [1, 1] },
  rear_sight_sporter: { name: 'Sporting rear sight', size: [1, 1] },
  receiver_pipe: { name: 'Pipe rifle receiver', size: [1, 3] },
  bolt_carrier_pipe: { name: 'Pipe rifle bolt carrier', size: [1, 2] },
  bolt_handle_pipe: { name: 'Pipe rifle bolt handle', size: [1, 1] },
  bolt_knob_pipe: { name: 'Pipe rifle bolt knob', size: [1, 1] },
  lower_pipe: { name: 'Pipe rifle trigger housing', size: [1, 2] },
  barrel_pipe: { name: 'Pipe rifle barrel', size: [1, 4] },
  handguard_pipe: { name: 'Pipe rifle forend', size: [1, 3], buoyancy: 'wood' },
  stock_pipe: { name: 'Pipe rifle stock', size: [2, 3], buoyancy: 'wood' },
};
// An untitled catalogue item belongs to a gun no pack ships yet, so it exports no part model.
local ids = std.set([
  entry.id
  for entry in catalogue.parts
  if std.objectHas(entry, 'params') &&
     std.objectHas(entry, 'title') &&
     !std.member([item.id for item in attachmentItems.items], entry.id)
]);
assert ids == std.set(std.objectFields(looks)) :
  'gun part looks must match the catalogue items: %s' % [std.setDiff(ids, std.objectFields(looks)) + std.setDiff(std.objectFields(looks), ids)];
{
  // A gun part is steel or alloy unless its look names the wood or polymer of its furniture.
  items: [{ id: id, category: 'misc', buoyancy: 'metal', model: id } + looks[id] for id in ids],
}
