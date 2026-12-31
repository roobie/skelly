// The six-wheeled cargo truck and the parts the military truck family shares. It is its own file so the pieces of one
// large vehicle stand together. Parts it shares with other vehicles are in `vehicles.jsonnet`.
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local part = vehicles.part;
local opens = vehicles.opens;
local pileSize = vehicles.pileSize;
local truckHub = 'hub_10x335';
// One through-drive axle part serves both rear axles, so it names a site for each.
local wheelSite(key, end) = { vehicle+: { sites+: { [key]: { near: 'Near %s wheel' % end, far: 'Far %s wheel' % end } } } };
local wheelWork(provider, key) = { service: vehicles.wheelService(truckHub), site: { provider: provider, key: key } };
local spareWheelCarrier = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_spare_wheel_carrier.model.json';
// A bonneted cab and a cargo bed on a ladder chassis. Each wheel rests on its own axle: the release names the wheels of
// the two rear axles for their place, so they are paired with the numbered axles here.
local cargoTruckSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/military_cargo_truck.placements.json').sites;
local cargoTruckSupports = {
  chassis: [],
  cab: ['chassis'],
  windscreen: ['cab'],
  dashboard: ['cab'],
  bonnet: ['cab'],
  grille: ['chassis'],
  front_bumper: ['chassis'],
  rear_bumper: ['chassis'],
  front_axle: ['chassis'],
  rear_axle: ['chassis'],
  engine: ['chassis'],
  gearbox: ['engine'],
  transfer_case: ['chassis'],
  front_shaft: ['transfer_case', 'front_axle'],
  winch: ['chassis'],
  prop_shaft: ['transfer_case', 'rear_axle_0'],
  inter_axle_shaft: ['rear_axle_0', 'rear_axle_1'],
  radiator: ['chassis'],
  fuel_tank: ['chassis'],
  spare_wheel: ['chassis'],
  exhaust: ['engine', 'chassis'],
  instruments: ['dashboard'],
  speedometer_needle: ['instruments'],
  steering_wheel: ['dashboard'],
  clutch_pedal: ['dashboard'],
  brake_pedal: ['dashboard'],
  accelerator_pedal: ['cab'],
  levers: ['cab'],
  battery_tray: ['chassis'],
  battery: ['battery_tray'],
  front_wheel: ['front_axle'],
  middle_wheel: ['rear_axle_0'],
  rear_wheel: ['rear_axle_1'],
  driver_seat: ['cab'],
  bench: ['cab'],
  door: ['cab'],
  wing: ['chassis'],
  rear_mudguard: ['bed_floor'],
  mudflap: ['rear_mudguard'],
  mirror: ['cab'],
  headlamp: ['wing'],
  side_lamp: ['wing'],
  tail_lamp: ['rear_bumper'],
  bed_floor: ['chassis'],
  bed: ['bed_floor'],
  tailgate: ['bed_floor'],
  tilt: ['bed'],
};
local cargoTruck = { id: 'military_cargo_truck', name: 'Military cargo truck', fittings: vehicles.releasedFittings(cargoTruckSites, cargoTruckSupports, 'paint-olive', ['front_wheel', 'middle_wheel', 'rear_wheel'], drives={
  gearbox: { from: 'engine' },
  transfer_case: { from: 'gearbox' },
  front_shaft: { from: 'transfer_case', output: 'front' },
  prop_shaft: { from: 'transfer_case', output: 'rear' },
  inter_axle_shaft: { from: 'rear_axle_0', output: 'through' },
  front_axle: { from: 'front_shaft' },
  rear_axle_0: { from: 'prop_shaft' },
  rear_axle_1: { from: 'inter_axle_shaft' },
}, stowed={ spare_wheel: { wheel: 'military_truck_wheel' } }, wayIn={
  driver_seat: vehicles.through('cab', 'door_far'),
  bench: vehicles.through('cab', 'door_near'),
}, work={
  front_axle: vehicles.kindWork('axle', 'military_front_axle', 'military_truck_chassis', 'front_axle'),
  rear_axle_0: vehicles.kindWork('axle', 'military_drive_axle', 'military_truck_chassis', 'rear_axle_0'),
  rear_axle_1: vehicles.kindWork('axle', 'military_drive_axle', 'military_truck_chassis', 'rear_axle_1'),
  front_wheel: wheelWork('military_truck_front_axle', 'front_wheel'),
  middle_wheel: wheelWork('military_truck_axle', 'middle_wheel'),
  rear_wheel: wheelWork('military_truck_axle', 'rear_wheel'),
  battery: vehicles.batteryWork('truck_battery_tray'),
  bonnet: vehicles.bonnetWork('military_truck_cab', 'military_truck_bonnet'),
  gearbox: vehicles.kindWork('transmission', 'gearbox_heavy', 'engine_v8_diesel', 'gearbox'),
  transfer_case: vehicles.kindWork('transmission', 'transfer_military', 'military_truck_chassis', 'transfer_case'),
  front_shaft: vehicles.kindWork('shaft', 'shaft_military_front', 'military_truck_transfer_case', 'front_shaft'),
  prop_shaft: vehicles.kindWork('shaft', 'prop_shaft_long', 'military_truck_transfer_case', 'prop_shaft'),
  inter_axle_shaft: vehicles.kindWork('shaft', 'prop_shaft_short', 'military_truck_axle', 'inter_axle_shaft'),
  engine: vehicles.kindWork('power', 'engine_military', 'military_truck_chassis', 'engine', 'bonnet'),
  exhaust: vehicles.kindWork('exhaust', 'exhaust_side_high', 'military_truck_chassis', 'exhaust'),
})
  // The row at the tail is under the tilt's low rear edge and stays clear, as does a cell along each side.
  + [vehicles.cargoSpace('bed_cargo', [0, 1.53125, -2.1], [20, 11, 36], 'bed_floor')] };
// The bogie twin hangs its two rear axles from a tandem bogie, whose walking beams share the load between them about a
// trunnion midway between the axles, where the truck's own axles each hang on their own springs. It weighs one bogie
// more than the truck.
local truckFittingOf(id) = [fitting for fitting in cargoTruck.fittings if fitting.id == id][0];
local tandem = ['rear_axle_0', 'rear_axle_1'];
local bogieTruck = cargoTruck + {
  id: 'military_cargo_truck_bogie',
  name: 'Military cargo truck, tandem bogie',
  fittings: [
    // An axle's place is named by what it hangs from.
    if std.member(tandem, fitting.id) then fitting + { supportedBy: ['bogie'], site+: { provider: 'tandem_bogie' } } else fitting
    for fitting in cargoTruck.fittings
  ] + [{
    id: 'bogie',
    part: 'tandem_bogie',
    // The trunnion stands at the wheels' hub height, midway between the two axles.
    at: [0, truckFittingOf('middle_wheel_near').at[1], (truckFittingOf(tandem[0]).at[2] + truckFittingOf(tandem[1]).at[2]) / 2],
    supportedBy: ['chassis'],
  } + vehicles.kindWork('suspension', 'tandem_bogie', 'military_truck_chassis', 'bogie')],
};
(import 'tools/jsonnet/lib/item-presentation.libsonnet')(
  import 'presentation/item-materials.json',
).pack((import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  models: [
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_v8_diesel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_side_high.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_chassis.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_cab.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_grille.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_front_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_transfer_case.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_front_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_winch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_fuel_tank.model.json',
    spareWheelCarrier,
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_instruments.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_speedometer_needle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_steering_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_clutch_pedal.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_brake_pedal.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_accelerator_pedal.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_levers.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_driver_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_bench.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_wing.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_rear_mudguard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_truck_mudflap.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_cargo_truck_bed_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_cargo_truck_bed.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_cargo_truck_tailgate.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/military_cargo_truck_tilt.model.json',
  ],
  vehicleMounts: [
    { id: truckHub, name: 'truck hub', capability: 'wheel' },
    { id: 'military_front_axle', name: 'military truck front axle mount', capability: 'axle' },
    { id: 'military_drive_axle', name: 'military truck drive axle mount', capability: 'axle' },
    { id: 'tandem_bogie', name: 'tandem bogie mount', capability: 'suspension' },
  ],
  items: [
    part('engine_v8_diesel', 'V8 diesel engine', pileSize, ['power'], engineVoice=vehicles.voices.engines.dieselV8) + vehicles.bulky + {
      vehicle+: {
        mount: 'engine_military',
        engine: vehicles.engineElectrics {
          idleRevs: 700,
          redlineRevs: 3000,
          torqueCurve: [[700, 700], [1300, 950], [1900, 1050], [2500, 900], [3000, 700]],
          brakingNm: 180,
          startSimSeconds: 1.2,
          fuel: 'diesel',
          idleLitresPerSimHour: 2.0,
          litresPerKilowattHour: 0.235,
        },
        sites: { gearbox: 'Gearbox' },
      },
    },
    part('exhaust_side_high', 'High side exhaust', [8, 3], ['exhaust']) + vehicles.bulky + { vehicle+: { mount: 'exhaust_side_high' } },
    part('military_truck_chassis', 'Military truck chassis', pileSize, ['structure']) + { vehicle+: { sites+: {
      transfer_case: 'Transfer case',
      front_axle: 'Front axle',
      rear_axle_0: 'Middle axle',
      rear_axle_1: 'Rear axle',
      bogie: 'Tandem bogie',
      engine: 'Engine',
      exhaust: 'Exhaust',
    } } },
    part('military_truck_cab', 'Military truck cab', pileSize, ['structure', 'protection']) + { vehicle+: { sites+: { bonnet: 'Bonnet' } } },
    part('military_truck_windscreen', 'Military truck windscreen', pileSize, ['glazing']),
    part('military_truck_dashboard', 'Military truck dashboard', pileSize, ['structure']),
    part('military_truck_bonnet', 'Military truck bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + { vehicle+: { mount: 'military_truck_bonnet' } },
    part('military_truck_grille', 'Military truck grille', pileSize, ['structure', 'protection']),
    part('military_truck_front_bumper', 'Military truck front bumper', pileSize, ['protection']),
    part('military_truck_rear_bumper', 'Military truck rear bumper', pileSize, ['structure', 'protection']),
    // A beam axle carries its wheels' steering and drive together, so both roles are the axle's. The rear axle is the
    // through-drive kind: it keeps half the drive for its own wheels and passes the rest on to the axle behind. Neither it
    // nor the transfer case has a differential between its outputs, so all three axles turn together. The case has two
    // speeds, after the classic Ural-4320 it is drawn from; the later generation's high gear is not this truck's. The low
    // range is the real low gear over the real high one, since the high range is direct here and the final drives carry
    // the rest.
    part('military_truck_front_axle', 'Military truck front axle', [12, 4], ['steered', 'structure', 'axle']) + { vehicle+: { mount: 'military_front_axle', finalDrive: 5.8 } } + vehicles.bulky + vehicles.braked(9000) + wheelSite('front_wheel', 'front'),
    part('military_truck_axle', 'Military truck rear axle', [12, 4], ['structure', 'axle']) + vehicles.bulky + { vehicle+: { mount: 'military_drive_axle', finalDrive: 5.8, split: { wheels: 0.5, through: 0.5 }, coupled: true } } + vehicles.braked(8500, 6000) + wheelSite('middle_wheel', 'middle') + wheelSite('rear_wheel', 'rear')
    + { vehicle+: { sites+: { inter_axle_shaft: 'Inter-axle shaft' } } },
    part('military_truck_transfer_case', 'Military truck transfer case', [4, 3], ['transmission', 'structure']) + {
      vehicle+: {
        mount: 'transfer_military',
        split: { front: 0.4, rear: 0.6 },
        coupled: true,
        lowRange: 2.15 / 1.3,
        sites: { front_shaft: 'Front prop shaft', prop_shaft: 'Rear prop shaft' },
      },
    } + vehicles.bulky,
    part('military_truck_front_shaft', 'Military truck front shaft', [8, 1], ['shaft']) + { vehicle+: { mount: 'shaft_military_front' } } + vehicles.bulky,
    part('military_truck_winch', 'Military truck winch', [6, 4], []),
    // A military cargo truck's tank, 270 to 360 L.
    part('military_truck_fuel_tank', 'Military truck fuel tank', [9, 5], ['fuel']) + vehicles.fuelTank(300, 'diesel'),
    part('military_truck_spare_wheel_carrier', 'Military truck spare wheel carrier', [6, 4], ['storage'])
    + { container: vehicles.stowageContainer(spareWheelCarrier) },
    part('military_truck_instruments', 'Military truck instruments', [4, 2], []),
    part('military_truck_speedometer_needle', 'Military truck speedometer needle', [1, 1], []),
    part('military_truck_steering_wheel', 'Military truck steering wheel', [5, 5], ['steering_control']),
    part('military_truck_clutch_pedal', 'Military truck clutch pedal', [2, 3], ['clutch_control']),
    part('military_truck_brake_pedal', 'Military truck brake pedal', [2, 3], ['brake_control']),
    part('military_truck_accelerator_pedal', 'Military truck accelerator pedal', [2, 3], ['throttle_control']),
    part('military_truck_levers', 'Military truck levers', [2, 3], []),
    part('military_truck_driver_seat', 'Military truck driver seat', [5, 10], ['seat']),
    part('military_truck_bench', 'Military truck bench', pileSize, ['seat']),
    part('military_truck_wheel', 'Military truck wheel', [6, 6], ['wheel'], tyreVoice=vehicles.voices.tyres.heavy) + vehicles.tyred(vehicles.tyres.heavy) + { vehicle+: { mount: truckHub } },
    part('military_truck_door', 'Military truck door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('military_truck_wing', 'Military truck wing', pileSize, ['structure', 'protection']) + { vehicle+: { group: 'wing' } },
    part('military_truck_rear_mudguard', 'Military truck rear mudguard', pileSize, ['protection']),
    part('military_truck_mudflap', 'Military truck mudflap', [4, 6], ['protection']),
    part('military_cargo_truck_bed_floor', 'Military cargo truck bed floor', pileSize, ['structure', 'load_floor']),
    part('military_cargo_truck_bed', 'Military cargo truck bed', pileSize, ['structure', 'protection']),
    part('military_cargo_truck_tailgate', 'Military cargo truck tailgate', pileSize, ['protection'], opening=opens.tailgate),
    part('military_cargo_truck_tilt', 'Military cargo truck tilt', pileSize, ['protection']),
    // The bogie draws as a prop shaft laid along the truck between its rear axles.
    part('tandem_bogie', 'Tandem bogie', [8, 1], ['structure', 'suspension']) + vehicles.bulky + {
      model: 'prop_shaft_short',
      vehicle+: {
        mount: 'tandem_bogie',
        suspension: { kind: 'bogie', articulationMetres: 0.5, pivot: [0, 0, 0] },
        sites: { rear_axle_0: 'Middle axle', rear_axle_1: 'Rear axle' },
      },
    },
  ],
  vehicleBlueprints: [cargoTruck, bogieTruck],
}))
