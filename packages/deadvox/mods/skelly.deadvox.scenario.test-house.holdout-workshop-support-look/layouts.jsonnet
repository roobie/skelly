local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local beamLook = import '../skelly.deadvox.scenario.test-house.beam-look/layouts.jsonnet';
{
  templates: [template + { id: 'holdout_workshop_over_limit' } for template in beamLook.templates if template.id == 'test_house_beam_over_limit'],
  layouts: [layout + {
    id: 'testHouseHoldoutWorkshopSupportLook',
    buildings: layout.buildings + [
      { template: 'holdout_power_plant', position: [20, 20.5, 14], rotation: 0 },
      { template: 'workshop_office', position: [30, 20.5, 14], rotation: 0 },
      { template: 'workshop_parts_store', position: [38, 20.5, 14], rotation: 0 },
      { template: 'workshop_hall', position: [20, 20.5, 28], rotation: 0 },
      { template: 'holdout_workshop_over_limit', position: [34, 20.5, 28], rotation: 0 },
    ],
    player: { position: [24, 21, 23], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
