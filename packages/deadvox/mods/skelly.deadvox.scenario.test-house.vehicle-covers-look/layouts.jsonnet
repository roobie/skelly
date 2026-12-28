local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
// The look's scene, in the open south of the garden wall. Facing north puts each nose along world +x. The tester spawns
// facing east, with the truck's side and the tactical vehicle's side along the aisle ahead and the two 4×4s past them.
local ground = 21;
local parked(blueprint, key, x, z) = { blueprint: blueprint, placementKey: 'testHouse.vehicle-covers-look.' + key, position: [x, ground, z], facing: 'n' };
{
  layouts: [layout + {
    id: 'testHouseVehicleCoversLook',
    actors: [],
    vehicles: layout.vehicles + [
      parked('light_tactical_vehicle', 'tactical', -9, 9),
      parked('military_cargo_truck', 'truck', -9, 16) + { removed: ['front_wheel_far'] },
      parked('classic_4x4', 'part-tank', -1, 9) + { liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 40000000 } } },
      parked('classic_4x4', 'empty-tank', -1, 16),
    ],
    // An empty slot row lets the bearing apply; the spawn otherwise turns to the newest showroom prop.
    player: { position: [-17, ground, 12.5], bearing: 90 },
    showroom: layout.showroom + { slots: [] },
  }],
}
