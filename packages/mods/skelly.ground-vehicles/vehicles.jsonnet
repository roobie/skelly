// Vehicle parts are items whose exported models carry mass, baked collision and datums; blueprints
// place them by item id in the model frame (metres; z forward, y up, the near side at -x).
local finishes = (import 'packages/skelly-assets/built/manifest.json').finishes;
local surfaces = import 'packages/skelly-assets/models/finishes.jsonnet';
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local part = vehicles.part;
local opens = vehicles.opens;
local voices = vehicles.voices;
local tyres = vehicles.tyres;
local tyred = vehicles.tyred;
local braked = vehicles.braked;
local releasedFittings = vehicles.releasedFittings;
local fitting(id, part, at, supportedBy=[], service=null, site=null, openings=null, fillers=null) =
  { id: id, part: part, at: at, supportedBy: supportedBy } +
  (if service == null then {} else { service: service }) +
  (if site == null then {} else { site: site }) +
  (if openings == null then {} else { openings: openings }) +
  (if fillers == null then {} else { fillers: fillers });
// A part's doorways, each shut by the door of the same name.
local doors(names) = { [name]: [name] for name in names };
// A part's fuel cap, filling the tank at `tank`.
local cap(tank='fuel_tank') = { filler: tank };
local through = vehicles.through;
// The seats of a two-row car, each by the door beside it. A bench across the car takes the near door.
local seatedBy(fitted, opening, owner='shell') = fitted + { wayIn: through(owner, opening) };
// Which part-provided site a fitting is. The providing part names it (its item's `vehicle.sites`); the blueprint
// only places parts, so it says which site and, on a pair, which side, but carries no site text.
local site(provider, key) = { provider: provider, key: key };
local sided(site, side) = if site == null then null else site + { position: side };
local wheelService = vehicles.wheelService;
local carHub = 'hub_5x112';
local fieldHub = 'hub_5x165';
local wideCarHub = 'hub_5x114';
local cabOverHub = 'hub_5x139';
local lightTruckHub = 'hub_6x205';
local tacticalHub = 'hub_8x165';
local roadWheelHub = 'hub_road_wheel';
local trackRun = 'track_run';
local wheelWork(hub, provider, key='wheel') = { service: wheelService(hub), site: site(provider, key) };
// A site a part provides for the wheel `end` names, on each side.
local wheelSite(key, end) = { vehicle+: { sites+: { [key]: { near: 'Near %s' % end, far: 'Far %s' % end } } } };
local batteryWork = vehicles.batteryWork;
local bonnetWork = vehicles.bonnetWork;
// The places the parts that hold a battery or a bonnet name.
local holdsBattery = { vehicle+: { sites+: { battery: 'Battery' } } };
local holdsBonnet = { vehicle+: { sites+: { bonnet: 'Bonnet' } } };
local fitsAs(mount) = { vehicle+: { mount: mount } };
// The places a part names for what rests on it.
local holds(sites) = { vehicle+: { sites+: sites } };
local holdsGearbox = holds({ gearbox: 'Gearbox' });
local holdsShafts = holds({ front_prop_shaft: 'Front prop shaft', rear_prop_shaft: 'Rear prop shaft' });
local kindWork = vehicles.kindWork;
// A refusal reads each name inside a sentence.
local mount(id, name, capability) = { id: id, name: name, capability: capability };
// A near-side fitting and its far-side twin, reflected across the centre plane. `0 - x` rather than `-x`
// keeps a centred twin at 0: -0 doesn't survive a JSON round trip, so the admitted registry would differ.
local pair(id, part, at, supportedBy, service=null, site=null) = [
  fitting(id + '_near', part, at, [support + '_near' for support in supportedBy.paired] + supportedBy.shared, service, sided(site, 'near')),
  fitting(id + '_far', part, [0 - at[0], at[1], at[2]], [support + '_far' for support in supportedBy.paired] + supportedBy.shared, service, sided(site, 'far')) + { mirror: true },
];
local on(shared=[], paired=[]) = { shared: shared, paired: paired };
local batteryBay(tray, at, supportedBy=[]) = [
  fitting('battery_tray', tray, at, supportedBy),
  fitting('battery', 'car_battery', [at[0], at[1] + 0.03, at[2]], ['battery_tray']),
];
local headlamps(x, y, z, supportedBy=[]) = pair('headlamp', 'car_headlamp', [x, y, z], on(supportedBy));
// A factory cargo space: `at` is the centre of its footprint on the load floor, `cells` its size in inventory
// cells along x, y and z (`packages/engine/src/core/cargoSpace.ts`).
local cargoSpace(id, at, cells, floor) = fitting(id, 'cargo_space', at, [floor]) + { cargo: cells };
// A wheel turns about its axle, the model's x axis through its place, as the vehicle travels.
local rolling(fittings) = [fitting { spin: true } for fitting in fittings];
// A host's own panels are pressed for its body and authored where they sit on it, so they fit at its origin; shared
// parts are placed by their own frames.
local origin = [0, 0, 0];
local pileSize = vehicles.pileSize;
// A load plate is bolted down and unbolted alike, on any vehicle.
local plateService = { mount: 'mounting_plate', timeGameMinutes: 5, qualities: { wrenching: 1 } };
// A place left empty for a load plate, `at` the middle of its underside on `floor`
// (`packages/deadvox/docs/vehicles.md`, "Places the factory leaves empty").
local platePlace(position, at, floor, provider) = {
  id: 'load_plate_' + position,
  at: at,
  supportedBy: [floor],
  service: plateService,
  site: site(provider, 'load_plate') + { position: position },
};
// A portal axle gears down twice, at its differential and again in the drop box at each hub, and its final drive is
// the product of the two.
local portalAxle(id, name, finalDrive, capabilities=['structure', 'axle']) =
  part(id, name, [12, 4], capabilities) + vehicles.bulky + { vehicle+: { finalDrive: finalDrive } };
local wheelSites(end) = wheelSite('wheel', '%s wheel' % end);
// The places a part names for the brakes of the wheels it carries, `end` naming which of its wheels they are at.
local brakeSites(end, disc='brake_disc', caliper='brake_caliper') = {
  vehicle+: { sites+: {
    [disc]: { near: 'Near %s brake disc' % end, far: 'Far %s brake disc' % end },
    [caliper]: { near: 'Near %s brake caliper' % end, far: 'Far %s brake caliper' % end },
  } },
};
// The places that have to be filled for a part's brakes to hold, after `braked`: its own, or those of `provider`.
local brakesNeed(keys, provider=null) = {
  vehicle+: { brake+: { needs: [{ key: key } + (if provider == null then {} else { provider: provider }) for key in keys] } },
};
local discBrakes = brakesNeed(['brake_disc', 'brake_caliper']);
// The 4×4's brake gear is one part, fitted to its shell, that works all four wheels.
local shellBrakes = brakesNeed(['brakes'], 'classic_4x4_shell');
// The places a car body names for its struts and its rear axle.
local carBodySites = holds({ front_strut: { near: 'Near front strut', far: 'Far front strut' }, rear_axle: 'Rear axle' });
// Road wheel rows are numbered from the rear.
local roadWheelOrdinals = ['seventh', 'sixth', 'fifth', 'fourth', 'third', 'second', 'first'];
// A strut or axle is too bulky for one hand. A part names its own mount where no other fits in its place.
local strutOn(mount) = fitsAs(mount) + vehicles.bulky;
local axleOn(mount) = fitsAs(mount) + vehicles.bulky;
// An ordinary road car rides softly, so that a small rut leaves its driven wheels on the ground: behind an open
// differential one wheel in the air strands it.
local roadSprung = { vehicle+: { springCyclesPerSimSecond: 1.3 } };
local frontStrut = part('front_strut', 'Front strut', [4, 6], ['steered', 'structure', 'strut']) + { vehicle+: { finalDrive: 4.1 } }
                   + wheelSites('front') + brakeSites('front') + braked(900) + discBrakes + roadSprung + strutOn('strut_car_front');
// A car axle's bar, as stiff at the wheels as a road car's.
local carAntiRoll = { stiffnessNewtonsPerMetre: 20000, dampingNewtonSimSecondsPerMetre: 1000 };
// One beam carries both wheels and rolls as they meet the ground; its springs sit inboard of the wheels, so a bar
// across the axle gives back some of the roll stiffness they lose there.
local liveAxle = {
  vehicle+: {
    finalDrive: 3.5,
    suspension: { kind: 'solid', articulationMetres: 0.4, springTrackMetres: 1 },
    antiRoll: carAntiRoll,
  },
};
// What an engine and a gearbox give the drive (`packages/engine/src/core/schema/items.ts`, `VehicleEngineSchema`,
// `VehicleGearboxSchema`).
local engine(id, name, size, voice, data) = part(id, name, size, ['power'], engineVoice=voice) + vehicles.bulky + { vehicle+: { engine: vehicles.engineElectrics + data } };
// An accessory or exhaust section is its own mount: it goes wherever the same part goes and nowhere else.
local accessory(id, name, size) = part(id, name, size, ['engine_accessory']) + fitsAs(id);
local exhaustSection(id, name, size) = part(id, name, size, ['exhaust']) + fitsAs(id);
local holdsEngine = holds({ engine: 'Engine' });
local holdsExhaust = holds({ exhaust: 'Exhaust' });
// An engine with these places needs them filled for its jobs; nothing depends on the air box.
local ancillaryNeeds = {
  start: [{ key: 'starter_motor' }],
  run: [{ key: 'fuel_pump' }],
  charge: [{ key: 'alternator' }, { key: 'drive_belt' }],
};
local holdsAncillaries = holds({ alternator: 'Alternator', starter_motor: 'Starter motor', air_box: 'Air box', fuel_pump: 'Fuel pump', drive_belt: 'Drive belt' })
                         + { vehicle+: { engine+: { needs: ancillaryNeeds } } };
local ancillaries = vehicles.ancillaries;
local gearbox(id, name, size, data) = part(id, name, size, ['transmission']) + vehicles.bulky + { vehicle+: { gearbox: data } };
// Who shifts a box. A box shifted by hand leaves the drive open for a moment at each shift, and its clutch slips only so
// long under the throttle before the engine stalls; a heavy box is slower through its gate.
local byHand = { shift: 'manual', shiftSimSeconds: 0.25, slipSimSeconds: 1.5 };
local byHandHeavy = byHand { shiftSimSeconds: 0.4 };
local byItself = { shift: 'automatic', shiftMargin: 0.05 };
// The same box with an automatic shift, in the box's own model, as the release has none for it.
local automatic(box) = box + {
  id: box.id + '_automatic',
  name: 'Automatic ' + std.asciiLower(box.name),
  vehicle+: { gearbox: { ratios: box.vehicle.gearbox.ratios, reverseRatio: box.vehicle.gearbox.reverseRatio } + byItself },
};
// A transfer case divides the drive evenly between the front and rear shafts. One with no differential turns the two
// shafts together, so an axle that loses its grip cannot take the drive from the one that holds. One with a
// differential has a lock for its driver, which these come with engaged, as four-wheel drive for the rough.
local halves = { split: { front: 0.5, rear: 0.5 } };
local coupledHalves = halves { coupled: true };
local lockableHalves = halves { lockable: { role: 'centre', initiallyLocked: true } };
// The LT230's low range, the case of the upright British 4x4s.
local lt230LowRange = 3.32 / 1.22;
// A four-wheel-drive build's gearbox also divides the drive between its front and rear shafts, in the gearbox's own
// model, as the release has no transfer case for it. `lowRange` is for a build whose real case has two speeds. It is
// the real low gear over the real high one, not the low gear itself, because the high range is direct here and the
// final drives already carry what a real case's high gear adds.
local withTransferCase(box, lowRange=null, case=coupledHalves) = box + {
  id: box.id + '_4wd',
  name: box.name + ' with transfer case',
  vehicle+: case + { [if lowRange != null then 'lowRange']: lowRange },
};
local gearboxInline = gearbox('gearbox_inline', 'Inline gearbox', [4, 3], { ratios: [2.9, 1.9, 1.4, 1.0, 0.8], reverseRatio: 2.6 } + byHand)
                      + fitsAs('gearbox_longitudinal_car') + holds({ prop_shaft: 'Prop shaft' });
local gearboxTruck = gearbox('gearbox_truck', 'Truck gearbox', [4, 3], { ratios: [4.8, 2.7, 1.6, 1.0, 0.75], reverseRatio: 4.4 } + byHandHeavy);
local gearboxTransaxle = gearbox('gearbox_transaxle', 'Transaxle gearbox', [4, 3], { ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 3.3 } + byHand)
                         + fitsAs('transaxle_car');
// The fire engine's two shafts both rest on the box.
local gearboxHeavy = gearbox('gearbox_heavy', 'Heavy gearbox', [6, 4], { ratios: [6.5, 3.8, 2.4, 1.55, 1.0, 0.75], reverseRatio: 6.0 } + byHandHeavy)
                     + fitsAs('gearbox_heavy') + holdsShafts;
local linked = vehicles.linked;
// A rear-driven build's drive: the engine feeds the gearbox, which feeds the rear axle by a prop shaft.
local rearDriven = { gearbox: 'engine', prop_shaft: 'gearbox', rear_axle: 'prop_shaft' };
// A blueprint's or release's liquids are no fittings: a part is solid kit a player can take out, and the fuel is the
// tank's vessel contents.
local liquids = ['fuel', 'engine_oil', 'gear_oil', 'front_axle_oil', 'rear_axle_oil', 'coolant'];
// The hatchback takes its parts, places and supports from the blueprint skelly-assets authors it by, so the two cannot
// drift apart.
local hatchbackSites = vehicles.blueprintSites([
  site
  for site in (import 'packages/skelly-assets/models/vehicle-blueprints/hatchback.json').fittings
  if !std.member(liquids, site.id)
]);
// The rear has no struts: one beam axle carries both wheels, so it is the rear's serviceable suspension part. A disc or
// drum turns with its wheel; the caliper and shoes stay put.
local hatchbackFittings = releasedFittings(hatchbackSites, null, null, ['front_wheel', 'rear_wheel', 'front_wheel_brake_disc', 'rear_wheel_brake_drum'], drives={
  gearbox: { from: 'engine' },
  half_shaft_near: { from: 'gearbox', output: 'near' },
  half_shaft_far: { from: 'gearbox', output: 'far' },
  front_strut: { from: 'half_shaft' },
}, wayIn={
  front_seat_near: through('shell', 'front_door_near'),
  front_seat_far: through('shell', 'front_door_far'),
  rear_seat: through('shell', 'rear_door_near'),
}, work={
  front_strut: kindWork('strut', 'hatchback_front_strut', 'hatchback_shell', 'front_strut'),
  rear_axle: kindWork('axle', 'hatchback_rear_axle', 'hatchback_shell', 'rear_axle'),
  front_wheel: { service: wheelService(carHub), site: site('hatchback_front_strut', 'wheel') },
  rear_wheel: { service: wheelService(carHub), site: site('hatchback_rear_axle', 'wheel') },
  front_wheel_brake_disc: kindWork('brake', 'brake_disc_compact', 'hatchback_front_strut', 'brake_disc'),
  front_wheel_caliper: kindWork('brake', 'brake_caliper_compact', 'hatchback_front_strut', 'brake_caliper'),
  rear_wheel_brake_drum: kindWork('brake', 'brake_drum_compact', 'hatchback_rear_axle', 'brake_drum'),
  rear_wheel_brake_shoes: kindWork('brake', 'brake_shoe_assembly_compact', 'hatchback_rear_axle', 'brake_shoes'),
  battery: batteryWork('hatchback_battery_platform', under='bonnet'),
  bonnet: bonnetWork('hatchback_shell', 'hatchback_bonnet'),
  gearbox: kindWork('transmission', 'transaxle_hatchback', 'hatchback_gearbox_mount', 'gearbox'),
  half_shaft_near: kindWork('shaft', 'hatchback_half_shaft_near', 'hatchback_gearbox', 'half_shaft'),
  half_shaft_far: kindWork('shaft', 'hatchback_half_shaft_far', 'hatchback_gearbox', 'half_shaft'),
  engine: kindWork('power', 'engine_hatchback', 'hatchback_engine_mount', 'engine', 'bonnet'),
  exhaust: kindWork('exhaust', 'hatchback_exhaust', 'hatchback_engine', 'exhaust'),
});
// The blueprint rests each door mirror on the shell, where it would stay behind as its door opens or comes off.
local hatchbackDoorsOfMirrors = { door_mirror_near: 'front_door_near', door_mirror_far: 'front_door_far' };
local hatchback = [
  if std.objectHas(hatchbackDoorsOfMirrors, fitting.id) then fitting { supportedBy: [hatchbackDoorsOfMirrors[fitting.id]] } else fitting
  for fitting in hatchbackFittings
];
// The crane truck's parts are authored where they sit on it, near-side ones for their `pair`; the
// crossmembers and wheels repeat, so they are placed by their own frames.
local rails = ['frame_rail_near', 'frame_rail_far'];
local hoistFittings = pair('frame_rail', 'hoist_frame_rail', origin, on()) + [
  fitting('crossmember_rear', 'hoist_crossmember', [0.4375, 0.40625, -2.875], rails),
  fitting('crossmember_mid', 'hoist_crossmember', [0.4375, 0.40625, -2.125], rails),
  fitting('crossmember_gearbox', 'hoist_crossmember', [0.4375, 0.40625, 0.8125], rails),
  fitting('crossmember_front', 'hoist_crossmember', [0.4375, 0.40625, 2.6875], rails),
  fitting('front_axle', 'hoist_front_axle', origin, rails),
  fitting('rear_axle', 'hoist_rear_axle', origin, rails),
  fitting('engine', 'hoist_engine', origin, rails),
  fitting('gearbox', 'hoist_gearbox', origin, ['engine', 'crossmember_gearbox']),
  fitting('prop_shaft', 'hoist_prop_shaft', origin, ['gearbox', 'rear_axle']),
  fitting('fuel_tank', 'hoist_fuel_tank', origin, ['frame_rail_far'], fillers=cap()),
  fitting('exhaust', 'hoist_exhaust', origin, ['frame_rail_near']),
  fitting('radiator', 'hoist_radiator', origin, ['crossmember_front']),
  fitting('cab_floor', 'hoist_cab_floor', origin, rails, openings=doors(['door_near', 'door_far'])),
  fitting('cab_back', 'hoist_cab_back', origin, ['cab_floor']),
  fitting('front_panel', 'hoist_front_panel', origin, ['cab_floor']),
  fitting('windscreen', 'hoist_windscreen', origin, ['a_post_near', 'a_post_far', 'front_panel']),
  fitting('roof', 'hoist_roof', origin, ['a_post_near', 'a_post_far', 'cab_back']),
  fitting('front_bumper', 'hoist_front_bumper', origin, rails),
  fitting('dashboard', 'hoist_dashboard', origin, ['front_panel']),
  fitting('steering_wheel', 'steering_wheel', [-0.4375, 1.55, 2.51], ['dashboard']),
  fitting('engine_cover', 'hoist_engine_cover', origin, ['cab_floor']),
  fitting('gear_lever', 'gear_lever', [0, 1.25, 2.09375], ['engine_cover']),
  // The bench spans the cab, so a body gets to it from either door.
  seatedBy(fitting('bench', 'hoist_bench', origin, ['cab_floor']), 'door_near', 'cab_floor')
  + { wayIn+: through('cab_floor', 'door_far') },
  fitting('deck_floor', 'hoist_deck_floor', origin, rails),
  fitting('headboard', 'hoist_headboard', origin, ['deck_floor']),
  fitting('rear_underrun', 'hoist_rear_underrun', origin, rails),
  fitting('crane_base', 'hoist_crane_base', origin, rails),
  fitting('crane_column', 'hoist_crane_column', origin, ['crane_base']),
  fitting('boom_rest', 'hoist_boom_rest', origin, ['deck_floor']),
  fitting('boom', 'hoist_boom', origin, ['crane_column']),
  fitting('boom_extension', 'hoist_boom_extension', origin, ['boom', 'boom_rest']),
  fitting('luff_ram', 'hoist_luff_ram', origin, ['crane_column']),
  fitting('winch', 'hoist_winch', origin, ['crane_column']),
  fitting('hook_block', 'hoist_hook_block', origin, ['boom_extension']),
] + rolling(pair('rear_wheel', 'hoist_wheel', [-0.703125, 0.375, -1.5], on(['rear_axle'])))
  + rolling(pair('front_wheel', 'hoist_wheel', [-0.703125, 0.375, 1.90625], on(['front_axle'])))
  + pair('cab_skirt', 'hoist_cab_skirt', origin, on(['cab_floor']))
  + pair('a_post', 'hoist_a_post', origin, on(['front_panel']))
  + pair('door', 'hoist_door', origin, on(paired=['a_post']))
  + pair('mudguard', 'hoist_mudguard', origin, on(['deck_floor']))
  + pair('tail_lamp', 'hoist_tail_lamp', origin, on(['rear_underrun']))
  + pair('stabiliser', 'hoist_stabiliser', origin, on(['crane_base']))
  + headlamps(-0.64, 1.125, 2.88, ['front_panel'])
  + batteryBay('pickup_battery_tray', [-0.6825, 0.40625, 1.3125], ['frame_rail_near']);
local hoist = vehicles.worked(hoistFittings, {
  front_axle: kindWork('axle', 'hoist_front_axle', 'hoist_frame_rail', 'front_axle'),
  rear_axle: kindWork('axle', 'hoist_rear_axle', 'hoist_frame_rail', 'rear_axle'),
  front_wheel: wheelWork(lightTruckHub, 'hoist_front_axle'),
  rear_wheel: wheelWork(lightTruckHub, 'hoist_rear_axle'),
  battery: batteryWork('pickup_battery_tray'),
  gearbox: kindWork('transmission', 'gearbox_light_truck', 'hoist_engine', 'gearbox'),
  prop_shaft: kindWork('shaft', 'shaft_light_truck', 'hoist_gearbox', 'prop_shaft'),
  engine: kindWork('power', 'engine_light_truck', 'hoist_frame_rail', 'engine'),
  exhaust: kindWork('exhaust', 'hoist_exhaust', 'hoist_frame_rail', 'exhaust'),
});
// The deck has room for a plate on each side behind the wheels, and two on each side ahead of them.
local hoistPlatePlaces = [
  platePlace('%s_%s' % [side.id, row.id], [side.x, 0.9375, row.z], 'deck_floor', 'hoist_deck_floor')
  for side in [{ id: 'near', x: -0.65 }, { id: 'far', x: 0.65 }]
  for row in [{ id: 'rear', z: -2.55 }, { id: 'middle', z: -0.85 }, { id: 'front', z: -0.35 }]
];
// The bed's factory cargo space runs between the wheel tubs; the strips beside them stay free floor.
local pickup = vehicles.worked(batteryBay('pickup_battery_tray', [-0.35, 0.8, 1.9]) + headlamps(-0.65, 0.85, 2.35) + [
  fitting('bed_floor', 'pickup_bed_floor', origin),
  fitting('bed_front', 'pickup_bed_front', origin, ['bed_floor']),
  cargoSpace('bed_cargo', [0, 0.85, -1.15], [12, 4, 21], 'bed_floor'),
] + pair('bed_side', 'pickup_bed_side', origin, on(['bed_floor'])), {
  battery: batteryWork('pickup_battery_tray'),
});
// The van's cargo box: its factory cargo space covers the whole floor up to the roof.
local boxVan = [
  fitting('box_floor', 'box_van_floor', origin),
  fitting('box_front', 'box_van_front', origin, ['box_floor']),
  fitting('box_roof', 'box_van_roof', origin, ['box_front', 'box_side_near', 'box_side_far']),
  cargoSpace('box_cargo', [0, 1, -0.9], [20, 20, 42], 'box_floor'),
] + pair('box_side', 'box_van_side', origin, on(['box_floor']));
local tacticalSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/light_tactical_vehicle.placements.json').sites;
local tacticalSupports = {
  frame: [],
  hull: ['frame'],
  bonnet: ['hull'],
  front_body: ['hull'],
  grille: ['front_body'],
  brush_guard: ['frame'],
  bed_floor: ['frame'],
  tailgate: ['bed_floor'],
  windscreen: ['hull'],
  dashboard: ['hull'],
  roof_hatch: ['hull'],
  steering_box: ['frame'],
  front_axle: ['frame'],
  rear_axle: ['frame'],
  engine: ['frame'],
  gearbox: ['engine'],
  rear_prop_shaft: ['gearbox', 'rear_axle'],
  front_prop_shaft: ['gearbox', 'front_axle'],
  radiator: ['frame'],
  fuel_tank: ['frame'],
  exhaust: ['engine', 'frame'],
  steering_wheel: ['dashboard'],
  gear_lever: ['dashboard'],
  front_wheel: ['front_axle', 'steering_box'],
  rear_wheel: ['rear_axle'],
  front_door: ['hull'],
  rear_door: ['hull'],
  front_seat: ['hull'],
  rear_seat: ['hull'],
  mirror: ['hull'],
  headlamp: ['front_body'],
  side_lamp: ['front_body'],
  tail_lamp: ['hull'],
  battery_tray: ['frame'],
  battery: ['battery_tray'],
};
local lightTacticalVehicle = releasedFittings(tacticalSites, tacticalSupports, 'paint-fde', ['front_wheel', 'rear_wheel'], drives={
  gearbox: { from: 'engine' },
  rear_prop_shaft: { from: 'gearbox', output: 'rear' },
  front_prop_shaft: { from: 'gearbox', output: 'front' },
  rear_axle: { from: 'rear_prop_shaft' },
  front_axle: { from: 'front_prop_shaft' },
}, parts={ gearbox: 'gearbox_truck_4wd', fuel_tank: 'light_tactical_vehicle_fuel_tank' }, wayIn={
  front_seat_near: through('hull', 'front_door_near'),
  front_seat_far: through('hull', 'front_door_far'),
  rear_seat_near: through('hull', 'rear_door_near'),
  rear_seat_far: through('hull', 'rear_door_far'),
}, work={
  front_axle: kindWork('axle', 'portal_axle', 'light_tactical_vehicle_frame', 'front_axle'),
  rear_axle: kindWork('axle', 'portal_axle', 'light_tactical_vehicle_frame', 'rear_axle'),
  steering_box: kindWork('suspension', 'steering_box_tactical', 'light_tactical_vehicle_frame', 'steering_box'),
  front_wheel: wheelWork(tacticalHub, 'light_tactical_vehicle_portal_axle', 'front_wheel'),
  rear_wheel: wheelWork(tacticalHub, 'light_tactical_vehicle_portal_axle', 'rear_wheel'),
  battery: batteryWork('truck_battery_tray', under='bonnet'),
  bonnet: bonnetWork('light_tactical_vehicle_hull', 'light_tactical_vehicle_bonnet'),
  gearbox: kindWork('transmission', 'gearbox_truck_integral_transfer', 'engine_i6_diesel', 'gearbox'),
  rear_prop_shaft: kindWork('shaft', 'shaft_tactical_rear', 'gearbox_truck_4wd', 'rear_prop_shaft'),
  front_prop_shaft: kindWork('shaft', 'prop_shaft_short', 'gearbox_truck_4wd', 'front_prop_shaft'),
  engine: kindWork('power', 'engine_tactical', 'light_tactical_vehicle_frame', 'engine', 'bonnet'),
  exhaust: kindWork('exhaust', 'exhaust_military', 'light_tactical_vehicle_frame', 'exhaust'),
});
// The tracked fighting vehicle's hull is welded plate, so its panels rest on the belly; the running gear hangs from
// the hull on each side, and each track rests on the sprocket, idler and road wheels it wraps. What a track rests on is
// what it runs round, and resting on the driven sprocket is what makes it driven, so the supports say how the vehicle
// rolls and steers.
local fightingVehicleSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/cv9040.placements.json').sites;
local fightingVehicleSupports = {
  belly: [],
  nose: ['belly'],
  rear: ['belly'],
  side: ['belly'],
  roof: ['side_near', 'side_far'],
  engine_deck: ['nose', 'roof'],
  rear_door: ['rear'],
  side_skirt: ['side'],
  turret_ring: ['roof'],
  turret: ['turret_ring'],
  main_gun: ['turret'],
  coaxial_machine_gun: ['turret'],
  gunner_sight: ['turret'],
  commander_sight: ['turret'],
  turret_periscope: ['turret'],
  commander_hatch: ['turret'],
  gunner_hatch: ['turret'],
  smoke_launcher: ['turret'],
  engine: ['belly'],
  alternator: ['engine'],
  starter_motor: ['engine'],
  air_box: ['engine'],
  fuel_pump: ['engine'],
  drive_belt: ['engine'],
  radiator: ['belly'],
  transmission: ['belly'],
  fuel_tank: ['belly'],
  ammo_rack: ['belly'],
  battery_tray: ['belly'],
  battery: ['battery_tray'],
  driver_hatch: ['roof'],
  driver_periscope: ['roof'],
  driver_seat: ['belly'],
  troop_seat: ['belly'],
  troop_hatch: ['roof'],
  headlamp: ['nose'],
  tail_lamp: ['rear'],
  road_arm: ['belly'],
  road_wheel: ['road_arm'],
  sprocket: ['transmission'],
  idler: ['side'],
  track: ['sprocket', 'idler', 'road_wheel'],
};
// The links do not scroll, so the track band stays put while the wheels it wraps turn.
local fightingVehicle = releasedFittings(fightingVehicleSites, fightingVehicleSupports, 'paint-olive', ['sprocket', 'idler', 'road_wheel'], drives={
  transmission: { from: 'engine' },
  sprocket: { from: 'transmission' },
}, wayIn={
  driver_seat: through('roof', 'driver_hatch'),
  troop_seat: through('rear', 'rear_door'),
}, work={
  ['road_wheel_%d' % row]: wheelWork(roadWheelHub, 'cv9040_road_arm', 'road_wheel_%d' % row)
  for row in std.range(0, 6)
} + {
  ['road_arm_%d' % row]: kindWork('suspension', 'road_arm_cv9040', 'cv9040_hull_belly', 'road_arm_%d' % row)
  for row in std.range(0, 6)
} + {
  track: { service: vehicles.kindService('track', trackRun), site: site('track_sprocket_armoured', 'track') },
  battery: batteryWork('truck_battery_tray'),
  transmission: kindWork('transmission', 'transmission_tracked', 'cv9040_hull_belly', 'transmission'),
  sprocket: kindWork('sprocket', 'sprocket_armoured', 'cv9040_transmission', 'sprocket'),
  engine: kindWork('power', 'engine_tracked', 'cv9040_hull_belly', 'engine'),
} + ancillaries('engine_v8_diesel_narrow_core', 'plant'));
local spareWheelCarrier = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/spare_wheel_wall_carrier_205r16.model.json';
// The classic 4×4's body stands on a ladder chassis, which carries the engine and, on its links and arms, both beam
// axles.
local classic4x4Sites = [
  site
  for site in (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/classic_4x4.placements.json').sites
  if !std.member(liquids, site.id)
];
local classic4x4Supports = {
  chassis: [],
  shell: ['chassis'],
  windscreen: ['shell'],
  tailgate_upper: ['shell'],
  tailgate_lower: ['shell'],
  bonnet: ['shell'],
  grille: ['shell'],
  front_bumper: ['shell'],
  rear_bumper: ['shell'],
  dashboard: ['shell'],
  instruments: ['dashboard'],
  fuel_needle: ['instruments'],
  engine: ['chassis'],
  alternator: ['engine'],
  starter_motor: ['engine'],
  air_box: ['engine'],
  fuel_pump: ['engine'],
  drive_belt: ['engine'],
  gearbox: ['engine'],
  transfer_case: ['gearbox'],
  front_axle: ['chassis'],
  rear_axle: ['chassis'],
  front_spring: ['front_axle'],
  rear_spring: ['rear_axle'],
  radius_arm: ['front_axle', 'chassis'],
  trailing_link: ['rear_axle', 'chassis'],
  a_frame: ['rear_axle', 'chassis'],
  levelling_unit: ['a_frame', 'chassis'],
  steering: ['front_axle', 'chassis'],
  panhard_rod: ['front_axle', 'chassis'],
  brakes: ['shell'],
  heater: ['shell'],
  wipers: ['shell'],
  wiring: ['shell'],
  prop_shaft: ['transfer_case', 'rear_axle'],
  front_prop_shaft: ['transfer_case', 'front_axle'],
  radiator: ['shell'],
  fuel_tank: ['shell'],
  exhaust: ['engine', 'shell'],
  steering_wheel: ['dashboard'],
  levers: ['shell'],
  hand_brake: ['shell'],
  rear_bench: ['shell'],
  rear_squab: ['rear_bench'],
  spare_wheel: ['shell'],
  tow_hitch: ['shell'],
  front_wing: ['shell'],
  front_lamp: ['front_wing'],
  front_door: ['shell'],
  tail_lamp: ['shell'],
  front_wheel: ['front_axle'],
  rear_wheel: ['rear_axle'],
  front_seat: ['shell'],
  front_seat_back: ['front_seat'],
  door_mirror: ['front_door'],
  sun_visor: ['shell'],
  interior_mirror: ['shell'],
  headlamp: ['grille'],
  battery_tray: ['shell'],
  battery: ['battery_tray'],
};
local classic4x4 = releasedFittings(classic4x4Sites, classic4x4Supports, 'paint-sand', ['front_wheel', 'rear_wheel'], drives={
  gearbox: { from: 'engine' },
  transfer_case: { from: 'gearbox' },
  prop_shaft: { from: 'transfer_case', output: 'rear' },
  front_prop_shaft: { from: 'transfer_case', output: 'front' },
  rear_axle: { from: 'prop_shaft' },
  front_axle: { from: 'front_prop_shaft' },
}, stowed={ spare_wheel: { wheel: 'wheel_205r16' } }, wayIn={
  front_seat_near: through('shell', 'front_door_near'),
  front_seat_far: through('shell', 'front_door_far'),
}, work={
  front_axle: kindWork('axle', 'classic_4x4_front_axle', 'classic_4x4_chassis', 'front_axle'),
  rear_axle: kindWork('axle', 'classic_4x4_rear_axle', 'classic_4x4_chassis', 'rear_axle'),
  front_spring: kindWork('suspension', 'classic_4x4_front_spring', 'classic_4x4_front_axle', 'front_spring'),
  rear_spring: kindWork('suspension', 'classic_4x4_rear_spring', 'classic_4x4_rear_axle', 'rear_spring'),
  radius_arm: kindWork('suspension', 'classic_4x4_radius_arm', 'classic_4x4_front_axle', 'radius_arm'),
  trailing_link: kindWork('suspension', 'classic_4x4_trailing_link', 'classic_4x4_rear_axle', 'trailing_link'),
  a_frame: kindWork('suspension', 'classic_4x4_a_frame', 'classic_4x4_rear_axle', 'a_frame'),
  levelling_unit: kindWork('suspension', 'classic_4x4_levelling_unit', 'classic_4x4_a_frame', 'levelling_unit'),
  steering: kindWork('suspension', 'classic_4x4_steering', 'classic_4x4_front_axle', 'steering'),
  panhard_rod: kindWork('suspension', 'classic_4x4_panhard_rod', 'classic_4x4_front_axle', 'panhard_rod'),
  brakes: kindWork('brake', 'classic_4x4_brakes', 'classic_4x4_shell', 'brakes'),
  front_wheel: { service: wheelService(fieldHub), site: site('classic_4x4_front_axle', 'wheel') },
  rear_wheel: { service: wheelService(fieldHub), site: site('classic_4x4_rear_axle', 'wheel') },
  battery: batteryWork('battery_tray', under='bonnet'),
  bonnet: bonnetWork('classic_4x4_shell', 'classic_4x4_bonnet'),
  gearbox: kindWork('transmission', 'gearbox_classic_4x4', 'classic_4x4_engine', 'gearbox'),
  transfer_case: kindWork('transmission', 'transfer_classic_4x4', 'classic_4x4_gearbox', 'transfer_case'),
  prop_shaft: kindWork('shaft', 'shaft_classic_rear', 'classic_4x4_transfer_case', 'rear_prop_shaft'),
  front_prop_shaft: kindWork('shaft', 'shaft_classic_front', 'classic_4x4_transfer_case', 'front_prop_shaft'),
  engine: kindWork('power', 'engine_classic_4x4', 'classic_4x4_chassis', 'engine', 'bonnet'),
  exhaust: kindWork('exhaust', 'classic_4x4_exhaust', 'classic_4x4_engine', 'exhaust'),
} + ancillaries('classic_4x4_engine', 'light', 'bonnet'));
// The fuel tank hangs in its straps; the exhaust runs pipe to pipe from the engine, each section on the one before.
local saloonSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/saloon.placements.json').sites;
local saloonSupports = {
  shell: [],
  windscreen: ['shell'],
  boot_lid: ['shell'],
  bonnet: ['shell'],
  front_bumper: ['shell'],
  rear_bumper: ['shell'],
  dashboard: ['shell'],
  engine: ['shell'],
  alternator: ['engine'],
  starter_motor: ['engine'],
  air_box: ['engine'],
  fuel_pump: ['engine'],
  drive_belt: ['engine'],
  gearbox: ['engine'],
  radiator: ['shell'],
  cooling_fan: ['radiator'],
  radiator_hose_upper: ['radiator', 'engine'],
  radiator_hose_lower: ['radiator', 'engine'],
  fuel_tank_strap_front: ['shell'],
  fuel_tank_strap_rear: ['shell'],
  fuel_tank: ['fuel_tank_strap_front', 'fuel_tank_strap_rear'],
  fuel_tank_filler_neck: ['fuel_tank'],
  exhaust_front_pipe: ['engine'],
  catalytic_converter: ['exhaust_front_pipe', 'shell'],
  exhaust_mid_pipe: ['catalytic_converter', 'shell'],
  muffler: ['exhaust_mid_pipe', 'shell'],
  exhaust_tailpipe: ['muffler'],
  rear_axle: ['shell'],
  steering_wheel: ['dashboard'],
  gear_lever: ['dashboard'],
  rear_bench: ['shell'],
  front_wing: ['shell'],
  front_door: ['shell'],
  rear_door: ['shell'],
  tail_lamp: ['shell'],
  front_strut: ['shell'],
  front_wheel: ['front_strut'],
  front_wheel_brake_disc: ['front_strut'],
  front_wheel_caliper: ['front_strut'],
  rear_wheel: ['rear_axle'],
  rear_wheel_brake_disc: ['rear_axle'],
  rear_wheel_caliper: ['rear_axle'],
  front_seat: ['shell'],
  door_mirror: ['front_door'],
  headlamp: ['shell'],
  battery_tray: ['shell'],
  battery: ['battery_tray'],
};
// The police car and the taxi are the saloon's body with their own kit, which `supports` holds up. A brake disc turns
// with its wheel; the caliper that grips it stays put.
local saloonBody(sites, finish=null, supports={}, parts={}) =
  local shell = [entry.part for entry in sites if entry.id == 'shell'][0];
  releasedFittings(sites, saloonSupports + supports, finish, ['front_wheel', 'rear_wheel', 'front_wheel_brake_disc', 'rear_wheel_brake_disc'], drives={
    gearbox: { from: 'engine' },
    front_strut: { from: 'gearbox' },
  }, parts=parts, wayIn={
    front_seat_near: through('shell', 'front_door_near'),
    front_seat_far: through('shell', 'front_door_far'),
    rear_bench: through('shell', 'rear_door_near'),
  }, work={
    front_strut: kindWork('strut', 'strut_car_front', shell, 'front_strut'),
    rear_axle: kindWork('axle', 'twist_beam_car', shell, 'rear_axle'),
    front_wheel_brake_disc: kindWork('brake', 'brake_disc_light', 'front_strut', 'brake_disc'),
    front_wheel_caliper: kindWork('brake', 'brake_caliper_light', 'front_strut', 'brake_caliper'),
    rear_wheel_brake_disc: kindWork('brake', 'brake_disc_light', 'twist_beam', 'brake_disc'),
    rear_wheel_caliper: kindWork('brake', 'brake_caliper_light', 'twist_beam', 'brake_caliper'),
    front_wheel: { service: wheelService(carHub), site: site('front_strut', 'wheel') },
    rear_wheel: { service: wheelService(carHub), site: site('twist_beam', 'wheel') },
    battery: batteryWork('battery_tray', under='bonnet'),
    bonnet: bonnetWork(shell, 'saloon_bonnet'),
    gearbox: kindWork('transmission', 'transaxle_car', 'engine_i4_petrol_core', 'gearbox'),
    engine: kindWork('power', 'engine_car_four', shell, 'engine', 'bonnet'),
    radiator_hose_upper: kindWork('engine_accessory', 'radiator_hose_light', 'engine_i4_petrol_core', 'radiator_hose_upper', 'bonnet'),
    radiator_hose_lower: kindWork('engine_accessory', 'radiator_hose_light', 'engine_i4_petrol_core', 'radiator_hose_lower', 'bonnet'),
    // The exhaust runs pipe to pipe, each section at a place the one before it names.
    exhaust_front_pipe: kindWork('exhaust', 'exhaust_saloon_front_pipe', 'engine_i4_petrol_core', 'exhaust_front_pipe'),
    catalytic_converter: kindWork('exhaust', 'catalytic_converter_light', 'exhaust_saloon_front_pipe', 'catalytic_converter'),
    exhaust_mid_pipe: kindWork('exhaust', 'exhaust_saloon_mid_pipe', 'catalytic_converter_light', 'exhaust_mid_pipe'),
    muffler: kindWork('exhaust', 'muffler_light', 'exhaust_saloon_mid_pipe', 'muffler'),
    exhaust_tailpipe: kindWork('exhaust', 'exhaust_saloon_tailpipe', 'muffler_light', 'exhaust_tailpipe'),
  } + ancillaries('engine_i4_petrol_core', 'light', 'bonnet'));
local saloon = saloonBody(saloonSites, 'paint-silver');
// Patrol cars and cabs shift by themselves.
local automaticTransaxle = { gearbox: 'gearbox_transaxle_automatic' };
local policeCarSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/police_car.placements.json').sites;
local policeCar = saloonBody(policeCarSites, supports={
  light_bar: ['shell'],
  push_bar: ['shell'],
  beacon: ['shell'],
}, parts=automaticTransaxle);
local taxiSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/taxi.placements.json').sites;
local taxi = saloonBody(taxiSites, supports={
  roof_sign: ['shell'],
  front_door_band: ['front_door'],
  rear_door_band: ['rear_door'],
}, parts=automaticTransaxle);
// The muscle car drives its rear wheels by a prop shaft. No door leads to its rear bench, so it has no way in.
local muscleCarSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/muscle_car.placements.json').sites;
local muscleCarSupports = {
  shell: [],
  windscreen: ['shell'],
  boot_lid: ['shell'],
  bonnet: ['shell'],
  front_bumper: ['shell'],
  rear_bumper: ['shell'],
  dashboard: ['shell'],
  engine: ['shell'],
  alternator: ['engine'],
  starter_motor: ['engine'],
  air_box: ['engine'],
  fuel_pump: ['engine'],
  drive_belt: ['engine'],
  gearbox: ['engine'],
  rear_axle: ['shell'],
  prop_shaft: ['gearbox', 'rear_axle'],
  radiator: ['shell'],
  fuel_tank: ['shell'],
  steering_wheel: ['dashboard'],
  gear_lever: ['dashboard'],
  rear_bench: ['shell'],
  front_wing: ['shell'],
  front_door: ['shell'],
  tail_lamp: ['shell'],
  exhaust: ['shell'],
  front_strut: ['shell'],
  front_wheel: ['front_strut'],
  rear_wheel: ['rear_axle'],
  front_seat: ['shell'],
  door_mirror: ['front_door'],
  headlamp: ['shell'],
  battery_tray: ['shell'],
  battery: ['battery_tray'],
};
local muscleCar = releasedFittings(muscleCarSites, muscleCarSupports, null, ['front_wheel', 'rear_wheel'], drives={
  gearbox: { from: 'engine' },
  prop_shaft: { from: 'gearbox' },
  rear_axle: { from: 'prop_shaft' },
}, wayIn={
  front_seat_near: through('shell', 'front_door_near'),
  front_seat_far: through('shell', 'front_door_far'),
}, work={
  front_strut: kindWork('strut', 'strut_car_front', 'muscle_car_shell', 'front_strut'),
  rear_axle: kindWork('axle', 'beam_axle_light', 'muscle_car_shell', 'rear_axle'),
  front_wheel: wheelWork(wideCarHub, 'front_strut'),
  rear_wheel: wheelWork(wideCarHub, 'beam_axle_light'),
  battery: batteryWork('battery_tray', under='bonnet'),
  bonnet: bonnetWork('muscle_car_shell', 'muscle_car_bonnet'),
  gearbox: kindWork('transmission', 'gearbox_longitudinal_car', 'engine_v8_petrol_core', 'gearbox'),
  prop_shaft: kindWork('shaft', 'prop_shaft_short', 'gearbox_inline', 'prop_shaft'),
  engine: kindWork('power', 'engine_car_v8', 'muscle_car_shell', 'engine', 'bonnet'),
  exhaust: kindWork('exhaust', 'exhaust_small', 'muscle_car_shell', 'exhaust'),
} + ancillaries('engine_v8_petrol_core', 'light', 'bonnet'));
// The cab-over 4×4 is body-on-frame on two portal axles, with a transfer case of its own behind the gearbox. Its forward
// air box sits between the rails under the cab floor; the jerry can's bracket hangs outboard of the rear door on the
// body, and the spare wheel's carrier rides the door alone, as a part carried by a moving part rests on nothing else.
// The carrier and the bracket are stowage parts holding the vehicle's own wheel and a jerry can.
local cabOverSites = (import 'packages/skelly-assets/built/skelly.ground-vehicles/vehicles/cab_over_field_car.placements.json').sites;
// The release's spec (its x axis is this frame's z) gives the axles' springs and the arches the wheels rise into.
local cabOver = import 'packages/skelly-assets/models/vehicles/cab_over_field_car.spec.libsonnet';
local cabOverSupports = {
  frame: [],
  hull: ['frame'],
  front_bumper: ['frame'],
  rear_bumper: ['frame'],
  front_axle: ['frame'],
  rear_axle: ['frame'],
  engine: ['frame'],
  transfer_case: ['frame'],
  radiator: ['frame'],
  fuel_tank: ['frame'],
  forward_air_box: ['frame'],
  grille: ['hull'],
  windscreen: ['hull'],
  dashboard: ['hull'],
  engine_cover: ['hull'],
  rear_door: ['hull'],
  cab_door: ['hull'],
  side_door: ['hull'],
  front_seat: ['hull'],
  crew_seat: ['hull'],
  headlamp: ['hull'],
  indicator: ['hull'],
  wiper: ['hull'],
  door_mirror: ['hull'],
  blackout_lamp: ['hull'],
  jerry_can: ['hull'],
  battery_tray: ['hull'],
  alternator: ['engine'],
  starter_motor: ['engine'],
  fuel_pump: ['engine'],
  drive_belt: ['engine'],
  gearbox: ['engine'],
  downpipe: ['engine'],
  exhaust: ['downpipe', 'frame'],
  front_prop_shaft: ['transfer_case', 'front_axle'],
  rear_prop_shaft: ['transfer_case', 'rear_axle'],
  front_wheel: ['front_axle'],
  rear_wheel: ['rear_axle'],
  spare_wheel: ['rear_door'],
  tail_lamp: ['rear_bumper'],
  steering_wheel: ['dashboard'],
  gear_lever: ['engine_cover'],
  transfer_lever: ['engine_cover'],
  battery: ['battery_tray'],
};
// The release draws both axles with one model; each is fitted as its own part, because steering belongs to the part type
// and only the front one steers. It has no steering box.
local cabOverFieldCar = releasedFittings(cabOverSites, cabOverSupports, 'paint-olive', ['front_wheel', 'rear_wheel'], drives={
  gearbox: { from: 'engine' },
  transfer_case: { from: 'gearbox' },
  front_prop_shaft: { from: 'transfer_case', output: 'front' },
  rear_prop_shaft: { from: 'transfer_case', output: 'rear' },
  front_axle: { from: 'front_prop_shaft' },
  rear_axle: { from: 'rear_prop_shaft' },
}, stowed={ spare_wheel: { wheel: 'cab_over_field_car_wheel' }, jerry_can: { can: 'jerry_can' } }, stowedFill={ jerry_can: { can: [0, 1] } }, parts={
  front_axle: 'cab_over_field_car_front_axle',
  rear_axle: 'cab_over_field_car_rear_axle',
  fuel_tank: 'cab_over_field_car_fuel_tank',
}, wayIn={
  front_seat_near: through('hull', 'cab_door_near'),
  front_seat_far: through('hull', 'cab_door_far'),
  crew_seat_near: through('hull', 'side_door_near'),
  crew_seat_far: through('hull', 'side_door_far'),
}, work={
  front_axle: kindWork('axle', 'cab_over_front_axle', 'cab_over_field_car_frame', 'front_axle'),
  rear_axle: kindWork('axle', 'cab_over_rear_axle', 'cab_over_field_car_frame', 'rear_axle'),
  front_wheel: wheelWork(cabOverHub, 'cab_over_field_car_front_axle'),
  rear_wheel: wheelWork(cabOverHub, 'cab_over_field_car_rear_axle'),
  battery: batteryWork('battery_tray'),
  gearbox: kindWork('transmission', 'gearbox_longitudinal_car', 'engine_i6_petrol_core', 'gearbox'),
  transfer_case: kindWork('transmission', 'transfer_cab_over', 'cab_over_field_car_frame', 'transfer_case'),
  front_prop_shaft: kindWork('shaft', 'shaft_cab_over_front', 'cab_over_field_car_transfer_case', 'front_prop_shaft'),
  rear_prop_shaft: kindWork('shaft', 'shaft_cab_over_rear', 'cab_over_field_car_transfer_case', 'rear_prop_shaft'),
  engine: kindWork('power', 'engine_cab_over', 'cab_over_field_car_frame', 'engine'),
  // The air box stands on the frame, under the cab floor.
  forward_air_box: kindWork('engine_accessory', 'air_box_light', 'cab_over_field_car_frame', 'air_box'),
  downpipe: kindWork('exhaust', 'cab_over_field_car_downpipe', 'engine_i6_petrol_core', 'downpipe'),
  exhaust: kindWork('exhaust', 'exhaust_military', 'cab_over_field_car_downpipe', 'exhaust'),
} + std.objectRemoveKey(ancillaries('engine_i6_petrol_core', 'light'), 'air_box'));
local cabOverSpareCarrier = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_spare_wheel_carrier.model.json';
local cabOverCanBracket = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_jerry_can_bracket.model.json';
// The cab-over's six as its own part, so its axles can be geared from its curve. It is the release's 3-litre pushrod six
// of about 85 kW (`packages/skelly-assets/models/vehicles/engines.libsonnet`, `i6_petrol`), and its curve's power
// peaks near that.
local i6PetrolCore = engine('engine_i6_petrol_core', 'Six-cylinder petrol engine block', [8, 6], voices.engines.petrolSix, {
  idleRevs: 750,
  redlineRevs: 5000,
  torqueCurve: [[750, 150], [1500, 195], [2500, 220], [3800, 205], [5000, 160]],
  brakingNm: 50,
  startSimSeconds: 0.8,
  fuel: 'gasoline',
  idleLitresPerSimHour: 1.1,
  litresPerKilowattHour: 0.34,
}) + holdsGearbox + fitsAs('engine_cab_over') + holdsAncillaries + holds({ downpipe: 'Downpipe' });
// The revs at which a torque curve, straight between its points, gives its most power: at a point, or inside a falling
// stretch where revs times torque turns over.
local peakPowerRevs(curve) =
  local stretches = [[curve[i], curve[i + 1]] for i in std.range(0, std.length(curve) - 2)];
  local turning = [
    local slope = (b[1] - a[1]) / (b[0] - a[0]);
    local revs = (slope * a[0] - a[1]) / (2 * slope);
    if slope < 0 && revs > a[0] && revs < b[0] then [[revs, revs * (a[1] + slope * (revs - a[0]))]] else []
    for stretch in stretches
    for a in [stretch[0]]
    for b in [stretch[1]]
  ];
  local candidates = [[point[0], point[0] * point[1]] for point in curve] + std.flattenArrays(turning);
  std.sort(candidates, function(candidate) candidate[1])[std.length(candidates) - 1][0];
// The radius the game rolls the wheel on: from its axle to the bottom of its exported collision
// (`packages/engine/src/core/vehicleBlueprint.ts`, `rollingRadius`).
local cabOverWheelModel = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_wheel.model.json';
local cabOverRollingRadius = -std.minArray(std.flattenArrays([[box.min[1] for box in body.collision] for body in std.objectValues(cabOverWheelModel.parts)]));
local cabOverSite(id) = [site for site in cabOverSites if site.id == id][0];
// An 85 kW forward-control 4×4 of about 2.3 t tops out near 115 km/h, so its axles are geared for the engine to reach its
// peak power there in the inline gearbox's top gear.
local cabOverTopSpeedKmh = 115;
local cabOverFinalDrive =
  local wheelRevs = cabOverTopSpeedKmh / 3.6 / (2 * std.pi * cabOverRollingRadius) * 60;
  local topRatio = gearboxInline.vehicle.gearbox.ratios[std.length(gearboxInline.vehicle.gearbox.ratios) - 1];
  peakPowerRevs(i6PetrolCore.vehicle.engine.torqueCurve) / (topRatio * wheelRevs);
// How far an axle end may rise before its tyre, rolled on the game's radius about the wheel's place, meets the arch over
// it. The hull lines each arch along the spec's trapezoid: a roof between its heads and a bar up each side from base to
// head. For each edge the rise is the least at which the circle, moving straight up, touches it, along its run or at an
// end.
local archRise(centre, radius, arch) =
  local edges = [[arch.aftBase, arch.aftHead], [arch.aftHead, arch.foreHead], [arch.foreHead, arch.foreBase]];
  local riseTo(p, q) =
    local run = [q[0] - p[0], q[1] - p[1]];
    local length = std.sqrt(run[0] * run[0] + run[1] * run[1]);
    // The edge's normal on the centre's side, and the centre's distance from its line.
    local normal0 = [-run[1] / length, run[0] / length];
    local side = if normal0[0] * (centre[0] - p[0]) + normal0[1] * (centre[1] - p[1]) < 0 then -1 else 1;
    local normal = [side * normal0[0], side * normal0[1]];
    local away = normal[0] * (centre[0] - p[0]) + normal[1] * (centre[1] - p[1]);
    // Along the run: the rise that brings the line to the circle, if the circle closes on it and then touches within it.
    local alongRise = (radius - away) / normal[1];
    local along = (centre[0] - p[0]) * run[0] + (centre[1] + alongRise - p[1]) * run[1];
    local onRun = if normal[1] < 0 && alongRise >= 0 && along >= 0 && along <= length * length then [alongRise] else [];
    // At an end the circle reaches from below.
    local atEnd(point) =
      local across = point[0] - centre[0];
      if std.abs(across) <= radius && point[1] - centre[1] - std.sqrt(radius * radius - across * across) >= 0
      then [point[1] - centre[1] - std.sqrt(radius * radius - across * across)] else [];
    onRun + atEnd(p) + atEnd(q);
  local rises = std.flattenArrays([riseTo(edge[0], edge[1]) for edge in edges]);
  assert std.length(rises) > 0 : 'the tyre rises clear of its arch';
  std.minArray(rises);
// Each axle is a solid beam on leaf springs, whose seats the spec places either side of the middle. One end rises as far
// as its arch lets its tyre and the other drops as far, so the beam articulates by twice that rise; the model has no
// anti-roll bar, so the axle has none. The spec's x axis is this frame's z.
local cabOverBeam(wheel, arch) = {
  local at = cabOverSite(wheel).at,
  suspension: {
    kind: 'solid',
    articulationMetres: 2 * archRise([at[2], at[1]], cabOverRollingRadius, arch),
    springTrackMetres: 2 * cabOver.springZ,
  },
};
(import 'tools/jsonnet/lib/item-presentation.libsonnet')(
  import 'presentation/item-materials.json',
).pack((import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  models: [
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_frame.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_hull.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_front_body.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_grille.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_brush_guard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_bed_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_tailgate.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_roof_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_steering_box.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_portal_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_rear_prop_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_front_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_rear_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/light_tactical_vehicle_headlamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_i6_diesel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/gearbox_truck.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_van.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_military.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/marker_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/tail_lamp_small.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/truck_battery_tray.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/car_battery.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/car_headlamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/battery_tray.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/pickup_battery_tray.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_205_55r16.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/front_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/door_mirror.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/steering_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/gear_lever.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_shell.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_front_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_rear_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_tailgate.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_front_wing.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_front_strut.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_rear_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_engine.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_gearbox.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_radiator.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_fuel_tank.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_exhaust.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_rear_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_engine_mount.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_gearbox_mount.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_torque_stay.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_dash_beam.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_instruments.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_steering_column.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_parcel_shelf.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_half_shaft_near.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_half_shaft_far.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hatchback_battery_platform.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_205_55r16_steel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_disc_compact.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_caliper_compact.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_drum_compact.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_shoe_assembly_compact.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_frame_rail.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_crossmember.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_front_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_rear_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_engine.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_gearbox.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_prop_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_fuel_tank.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_exhaust.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_radiator.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_cab_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_cab_skirt.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_cab_back.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_front_panel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_a_post.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_roof.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_engine_cover.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_bench.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_deck_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_headboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_mudguard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_rear_underrun.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_crane_base.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_stabiliser.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_crane_column.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_boom.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_boom_extension.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_luff_ram.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_winch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_hook_block.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hoist_boom_rest.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cargo_space.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/mounting_plate.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/pickup_bed_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/pickup_bed_side.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/pickup_bed_front.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/box_van_floor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/box_van_side.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/box_van_front.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/box_van_roof.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/beacon_blue.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/beam_axle_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/bench_seat_2.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/bench_seat_3.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_v8_petrol_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_small.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/front_strut.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_tank_car.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_tank_van.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/gearbox_inline.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/gearbox_transaxle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_boot_lid.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_front_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_front_wing.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_shell.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muscle_car_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/police_car_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/police_car_light_bar.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/police_car_push_bar.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/police_car_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/police_car_shell.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/prop_shaft_short.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_car.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_front_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_front_wing.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_rear_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_shell.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/taxi_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/taxi_front_door_band.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/taxi_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/taxi_rear_door_band.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/taxi_roof_sign.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/twist_beam.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_235_75r15.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_hull_belly.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_hull_nose.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_hull_roof.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_hull_side.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_hull_rear.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_engine_deck.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_rear_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_side_skirt.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_turret_ring.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_turret_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/bofors_40mm_l70_autocannon.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/ksp_m39_machine_gun.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/ifv_gunner_sight.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/ifv_commander_sight.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/ifv_turret_periscope.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/ifv_turret_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/galix_launcher_76mm.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_v8_diesel_narrow_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/alternator_plant.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/starter_motor_plant.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/air_box_plant.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_pump_plant.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/drive_belt_plant.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_truck.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_transmission.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_fuel_tank.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_ammo_rack.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_driver_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_troop_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_periscope.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_troop_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/headlamp_military.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_road_arm.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/road_wheel_armoured.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/track_sprocket_armoured.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/track_idler_armoured.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cv9040_track_band.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_chassis.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_shell.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_tailgate_upper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_tailgate_lower.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_bonnet.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_grille.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_instruments.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_fuel_needle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_steering_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_sun_visor.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_interior_mirror.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/transfer_levers.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/hand_brake_pull_up.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_wing.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_seat_back.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_bench.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_squab.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_engine.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/alternator_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/starter_motor_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/air_box_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_pump_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/drive_belt_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_gearbox.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_transfer_case.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_front_spring.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_rear_spring.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_radius_arm.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_trailing_link.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_a_frame.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_levelling_unit.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_steering.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_panhard_rod.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_brakes.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_heater.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_wipers.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_wiring.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_radiator.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_fuel_tank.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/classic_4x4_exhaust.model.json',
    spareWheelCarrier,
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/tow_hitch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_205r16.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/headlamp_sealed_beam.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_boot_lid.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/saloon_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_i4_petrol_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_car_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cooling_fan_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_hose_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_tank_car_body.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_filler_neck_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_tank_car_strap.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_saloon_front_pipe.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_saloon_mid_pipe.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_saloon_tailpipe.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/catalytic_converter_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/muffler_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_disc_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_caliper_light.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hull_belly.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hull_nose.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hull_roof.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hull_rear.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hull_side.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_ramp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_turret_ring.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_turret_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/kpvt_heavy_machine_gun.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/pkt_machine_gun.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/turret_day_sight.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/turret_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/smoke_launcher_81mm.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_cupola.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_driver_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_hatch.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_engine_deck.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_v8_turbo_diesel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/gearbox_heavy.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_driver_panel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_axle_steered.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_axle_driven.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_military_22_5.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_applique.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_bench.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/apc_fuel_tank.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/steered_axle_heavy_bare.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/beam_axle_truck_bare.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_i6_heavy_diesel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/fuel_tank_truck.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/exhaust_long.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/prop_shaft_long.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/wheel_295_80r22_5.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_disc_heavy.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/brake_caliper_heavy.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/seat_riser.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/instrument_binnacle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/door_mirror_large.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_frame.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_hull.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_front_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_rear_bumper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_grille.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_windscreen.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_dashboard.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_engine_cover.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_cab_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_side_door.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_rear_door.model.json',
    cabOverSpareCarrier,
    cabOverCanBracket,
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_blackout_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_headlamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_tail_lamp.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_wiper.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_door_mirror.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_crew_seat.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_axle.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_transfer_case.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_front_prop_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_rear_prop_shaft.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_downpipe.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/cab_over_field_car_wheel.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/engine_i6_petrol_core.model.json',
    import 'packages/skelly-assets/built/skelly.ground-vehicles/things/radiator_small.model.json',
  ],
  vehiclePartKinds: vehicles.partKindRows,
  // What the shares a player meets come to, the chances below having been set by counting drawn wrecks.
  local groups = {
    wheel: { gone: 0.25, together: true },
    battery: { gone: 0.85, together: true },
    power: { gone: 0.3 },
    transmission: { gone: 0.23 },
    seat: { gone: 0.25 },
    entry: { gone: 0.25, standsOpen: 0.35 },
    light: { gone: 0.45 },
    bonnet: { gone: 0.3, standsOpen: 0.2, openWhenGone: ['power'] },
    wing: { gone: 0.2 },
    mirror: { gone: 0.5 },
    radiator: { gone: 0.4 },
  },
  local wreck = {
    severitySwing: 0.9,
    groups: groups,
    mustTake: ['wheel', 'battery', 'power', 'transmission'],
    condition: { mean: 0.25, spread: 0.02 },
    damaged: { share: 0.2, mean: 0.08, spread: 0.45 },
    fuel: { dry: 0.7, most: 0.05 },
    battery: { flat: 0.5, most: 0.5 },
    kit: 0.15,
  },
  vehicleStates: [
    // Left where it stopped, and picked over by whoever passed.
    wreck { id: 'roadside' },
    // Stripped for parts where someone could take their time.
    wreck { id: 'yard', groups+: { entry+: { gone: 0.35 }, light+: { gone: 0.55 }, radiator+: { gone: 0.5 } } },
    // Cannibalised to keep other vehicles running, its cab mostly left shut.
    wreck { id: 'army', groups+: { entry+: { gone: 0.15, standsOpen: 0.2 }, seat+: { gone: 0.15 }, mirror+: { gone: 0.3 } } },
  ],
  vehicleMounts: [
    mount(carHub, 'car hub', 'wheel'),
    mount(fieldHub, '4×4 hub', 'wheel'),
    mount(wideCarHub, 'five-stud 114 mm hub', 'wheel'),
    mount(cabOverHub, 'five-stud 139 mm hub', 'wheel'),
    mount(lightTruckHub, 'six-stud hub', 'wheel'),
    mount(tacticalHub, 'wide eight-stud hub', 'wheel'),
    mount(vehicles.truckRimHub, 'ten-stud 285 mm hub', 'wheel'),
    mount(vehicles.smallCircleRimHub, 'ten-stud 225 mm hub', 'wheel'),
    mount(roadWheelHub, 'road-wheel hub', 'wheel'),
    mount(trackRun, 'track run', 'track'),
    mount('hatchback_front_strut', 'hatchback front strut mount', 'strut'),
    mount('strut_car_front', 'car front strut mount', 'strut'),
    mount('hatchback_rear_axle', 'hatchback rear axle mount', 'axle'),
    mount('twist_beam_car', 'car twist beam mount', 'axle'),
    mount('beam_axle_light', 'live axle mount', 'axle'),
    mount('hoist_front_axle', 'truck front axle mount', 'axle'),
    mount('hoist_rear_axle', 'truck rear axle mount', 'axle'),
    mount('portal_axle', 'portal axle mount', 'axle'),
    mount('classic_4x4_front_axle', '4×4 front axle mount', 'axle'),
    mount('classic_4x4_rear_axle', '4×4 rear axle mount', 'axle'),
    mount('cab_over_front_axle', 'cab-over front axle mount', 'axle'),
    mount('cab_over_rear_axle', 'cab-over rear axle mount', 'axle'),
    mount('apc_axle_steered', 'steered axle mount', 'axle'),
    mount('apc_axle_driven', 'driven axle mount', 'axle'),
    mount('steered_axle_heavy', 'heavy steered axle mount', 'axle'),
    mount('beam_axle_truck', 'heavy drive axle mount', 'axle'),
    mount('brake_disc_compact', 'compact brake disc mount', 'brake'),
    mount('brake_caliper_compact', 'compact brake caliper mount', 'brake'),
    mount('brake_drum_compact', 'compact brake drum mount', 'brake'),
    mount('brake_shoe_assembly_compact', 'compact brake shoes mount', 'brake'),
    mount('brake_disc_light', 'brake disc mount', 'brake'),
    mount('brake_caliper_light', 'brake caliper mount', 'brake'),
    mount('brake_disc_heavy', 'heavy brake disc mount', 'brake'),
    mount('brake_caliper_heavy', 'heavy brake caliper mount', 'brake'),
    mount('classic_4x4_brakes', '4×4 brake gear mount', 'brake'),
    mount('steering_box_tactical', 'tactical vehicle steering box mount', 'suspension'),
    mount('road_arm_cv9040', 'fighting vehicle road arm mount', 'suspension'),
    mount('classic_4x4_front_spring', '4×4 front spring mount', 'suspension'),
    mount('classic_4x4_rear_spring', '4×4 rear spring mount', 'suspension'),
    mount('classic_4x4_radius_arm', '4×4 radius arm mount', 'suspension'),
    mount('classic_4x4_trailing_link', '4×4 trailing link mount', 'suspension'),
    mount('classic_4x4_a_frame', '4×4 A-frame mount', 'suspension'),
    mount('classic_4x4_levelling_unit', '4×4 levelling unit mount', 'suspension'),
    mount('classic_4x4_steering', '4×4 steering gear mount', 'suspension'),
    mount('classic_4x4_panhard_rod', '4×4 panhard rod mount', 'suspension'),
    mount('car_battery', 'battery mount', 'battery'),
    mount('hatchback_bonnet', 'hatchback bonnet mount', 'bonnet'),
    mount('muscle_car_bonnet', 'muscle car bonnet mount', 'bonnet'),
    mount('saloon_bonnet', 'saloon bonnet mount', 'bonnet'),
    mount('light_tactical_vehicle_bonnet', 'tactical vehicle bonnet mount', 'bonnet'),
    mount('classic_4x4_bonnet', '4×4 bonnet mount', 'bonnet'),
    mount('military_truck_bonnet', 'military truck bonnet mount', 'bonnet'),
    mount('cargo_space', 'cargo space mount', 'storage'),
    mount('mounting_plate', 'load plate mount', 'structure'),
    // A drive mount is one interface and one job: a box whose outputs differ has its own.
    mount('transaxle_hatchback', 'hatchback transaxle mount', 'transmission'),
    mount('transaxle_car', 'car transaxle mount', 'transmission'),
    mount('gearbox_longitudinal_car', 'longitudinal car gearbox mount', 'transmission'),
    mount('gearbox_classic_4x4', '4×4 gearbox mount', 'transmission'),
    mount('gearbox_light_truck', 'light truck gearbox mount', 'transmission'),
    mount('gearbox_truck_integral_transfer', 'truck four-wheel-drive gearbox mount', 'transmission'),
    mount('gearbox_heavy', 'heavy gearbox mount', 'transmission'),
    mount('gearbox_heavy_integral', 'heavy four-wheel-drive gearbox mount', 'transmission'),
    mount('transmission_tracked', 'tracked transmission mount', 'transmission'),
    mount('transfer_classic_4x4', '4×4 transfer case mount', 'transmission'),
    mount('transfer_cab_over', 'cab-over transfer case mount', 'transmission'),
    mount('transfer_military', 'military transfer case mount', 'transmission'),
    mount('hatchback_half_shaft_near', 'hatchback near half shaft mount', 'shaft'),
    mount('hatchback_half_shaft_far', 'hatchback far half shaft mount', 'shaft'),
    mount('shaft_light_truck', 'light truck prop shaft mount', 'shaft'),
    mount('prop_shaft_short', 'short prop shaft mount', 'shaft'),
    mount('prop_shaft_long', 'long prop shaft mount', 'shaft'),
    mount('shaft_tactical_rear', 'tactical vehicle rear prop shaft mount', 'shaft'),
    mount('shaft_classic_front', '4×4 front prop shaft mount', 'shaft'),
    mount('shaft_classic_rear', '4×4 rear prop shaft mount', 'shaft'),
    mount('shaft_cab_over_front', 'cab-over front prop shaft mount', 'shaft'),
    mount('shaft_cab_over_rear', 'cab-over rear prop shaft mount', 'shaft'),
    mount('shaft_military_front', 'military truck front shaft mount', 'shaft'),
    mount('sprocket_armoured', 'armoured drive sprocket mount', 'sprocket'),
    mount('engine_hatchback', 'hatchback engine mount', 'power'),
    mount('engine_car_four', 'four-cylinder car engine mount', 'power'),
    mount('engine_car_v8', 'V8 car engine mount', 'power'),
    mount('engine_cab_over', 'cab-over engine mount', 'power'),
    mount('engine_classic_4x4', '4×4 engine mount', 'power'),
    mount('engine_tactical', 'tactical vehicle engine mount', 'power'),
    mount('engine_light_truck', 'light truck engine mount', 'power'),
    mount('engine_heavy_six', 'heavy truck engine mount', 'power'),
    mount('engine_military', 'military truck engine mount', 'power'),
    mount('engine_troop_carrier', 'troop carrier engine mount', 'power'),
    mount('engine_tracked', 'fighting vehicle engine mount', 'power'),
    mount('alternator_light', 'alternator bracket', 'engine_accessory'),
    mount('starter_motor_light', 'starter motor flange', 'engine_accessory'),
    mount('air_box_light', 'air box mount', 'engine_accessory'),
    mount('fuel_pump_light', 'fuel pump flange', 'engine_accessory'),
    mount('drive_belt_light', 'drive belt run', 'engine_accessory'),
    mount('alternator_plant', 'heavy alternator bracket', 'engine_accessory'),
    mount('starter_motor_plant', 'heavy starter motor flange', 'engine_accessory'),
    mount('air_box_plant', 'heavy air box mount', 'engine_accessory'),
    mount('fuel_pump_plant', 'heavy fuel pump flange', 'engine_accessory'),
    mount('drive_belt_plant', 'heavy drive belt run', 'engine_accessory'),
    mount('radiator_hose_light', 'radiator hose union', 'engine_accessory'),
    mount('hatchback_exhaust', 'hatchback exhaust mount', 'exhaust'),
    mount('hoist_exhaust', 'light truck exhaust mount', 'exhaust'),
    mount('exhaust_small', 'twin exhaust mount', 'exhaust'),
    mount('exhaust_military', 'military exhaust mount', 'exhaust'),
    mount('classic_4x4_exhaust', '4×4 exhaust mount', 'exhaust'),
    mount('exhaust_saloon_front_pipe', 'saloon front exhaust pipe joint', 'exhaust'),
    mount('catalytic_converter_light', 'catalytic converter joint', 'exhaust'),
    mount('exhaust_saloon_mid_pipe', 'saloon middle exhaust pipe joint', 'exhaust'),
    mount('muffler_light', 'silencer joint', 'exhaust'),
    mount('exhaust_saloon_tailpipe', 'saloon tailpipe joint', 'exhaust'),
    mount('cab_over_field_car_downpipe', 'cab-over downpipe joint', 'exhaust'),
    mount('exhaust_long', 'long exhaust mount', 'exhaust'),
    mount('exhaust_side_high', 'high side exhaust mount', 'exhaust'),
  ],
  items: [
    // 60 Ah at 12 V.
    part('car_battery', 'Car battery', [3, 2], ['battery'], 'Twelve volts, if it still holds a charge.') + fitsAs('car_battery') + {
      consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 2592000000000 } },
    },
    part('car_headlamp', 'Headlamp unit', [2, 2], ['light', 'glazing'], 'A sealed lamp and its lens.'),
    part('battery_tray', 'Battery tray', [3, 2], ['structure'], 'A pressed steel shelf for a battery.') + holdsBattery,
    part('pickup_battery_tray', 'Pickup battery tray', [4, 3], ['structure'], 'A heavy steel shelf for a battery.') + holdsBattery,
    part('wheel_205_55r16', 'Wheel 205/55 R16', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.road) + { vehicle+: { mount: carHub } },
    part('wheel_205_55r16_steel', 'Steel wheel 205/55 R16', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.road) + { vehicle+: { mount: carHub } },
    part('brake_disc_compact', 'Compact brake disc', [3, 3], ['structure', 'brake']) + fitsAs('brake_disc_compact'),
    part('brake_caliper_compact', 'Compact brake caliper', [2, 2], ['structure', 'brake']) + fitsAs('brake_caliper_compact'),
    part('brake_drum_compact', 'Compact brake drum', [3, 3], ['structure', 'brake']) + fitsAs('brake_drum_compact'),
    part('brake_shoe_assembly_compact', 'Compact brake shoes', [3, 3], ['structure', 'brake']) + fitsAs('brake_shoe_assembly_compact'),
    part('front_seat', 'Front seat', [5, 10], ['seat']),
    part('door_mirror', 'Door mirror', [2, 2], []) + { vehicle+: { group: 'mirror' } },
    part('steering_wheel', 'Steering wheel', [4, 4], ['steering_control']),
    part('gear_lever', 'Gear lever', [1, 3], []),
    // A body panel is larger than a floor pile; until carrying one is designed, panels take the pile's whole size.
    // A part names the work sites it provides, per side where a site has a twin.
    part('hatchback_shell', 'Hatchback body shell', pileSize, ['structure', 'protection', 'storage']) + carBodySites + holdsBonnet,
    part('hatchback_front_door', 'Hatchback front door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('hatchback_rear_door', 'Hatchback rear door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('hatchback_tailgate', 'Hatchback tailgate', pileSize, ['entry', 'glazing'], opening=opens.lid),
    part('hatchback_windscreen', 'Hatchback windscreen', pileSize, ['glazing']),
    part('hatchback_bonnet', 'Hatchback bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + fitsAs('hatchback_bonnet'),
    part('hatchback_front_wing', 'Hatchback front wing', pileSize, ['protection']) + { vehicle+: { group: 'wing' } },
    part('hatchback_front_bumper', 'Hatchback front bumper', pileSize, ['protection']),
    part('hatchback_rear_bumper', 'Hatchback rear bumper', pileSize, ['protection']),
    part('hatchback_tail_lamp', 'Hatchback tail lamp', [3, 2], ['light']),
    part('hatchback_front_strut', 'Hatchback front strut', [4, 6], ['steered', 'structure', 'strut']) + {
      vehicle+: { finalDrive: 4.4, sites: { wheel: { near: 'Near front wheel', far: 'Far front wheel' } } },
    } + brakeSites('front') + braked(950) + discBrakes + roadSprung + strutOn('hatchback_front_strut'),
    // A twist beam, like the saloons': its twist is the axle's anti-roll bar.
    part('hatchback_rear_axle', 'Hatchback rear axle', [12, 4], ['structure', 'axle']) + axleOn('hatchback_rear_axle') + {
      vehicle+: {
        sites: {
          wheel: { near: 'Near rear wheel', far: 'Far rear wheel' },
          brake_drum: { near: 'Near rear brake drum', far: 'Far rear brake drum' },
          brake_shoes: { near: 'Near rear brake shoes', far: 'Far rear brake shoes' },
        },
        antiRoll: carAntiRoll,
      },
    } + braked(800, 2000) + brakesNeed(['brake_drum', 'brake_shoes']) + roadSprung,
    engine('hatchback_engine', 'Hatchback engine', [6, 5], voices.engines.petrolSmall, {
      idleRevs: 850,
      redlineRevs: 6000,
      torqueCurve: [[850, 80], [2000, 100], [3500, 118], [5000, 110], [6000, 90]],
      brakingNm: 30,
      startSimSeconds: 0.8,
      fuel: 'gasoline',
      idleLitresPerSimHour: 0.6,
      litresPerKilowattHour: 0.28,
    }) + fitsAs('engine_hatchback') + holdsExhaust,
    // Each half shaft has an output of its own, so either one missing cuts its own wheel.
    gearbox('hatchback_gearbox', 'Hatchback gearbox', [3, 3], { ratios: [3.6, 2.05, 1.36, 1.0, 0.8], reverseRatio: 3.3 } + byHand)
    + { vehicle+: { split: { near: 0.5, far: 0.5 } } } + fitsAs('transaxle_hatchback') + holds({ half_shaft: { near: 'Near half shaft', far: 'Far half shaft' } }),
    part('hatchback_radiator', 'Hatchback radiator', [10, 4], []) + { vehicle+: { group: 'radiator' } },
    // A hatchback's tank, 40 to 50 L.
    part('hatchback_fuel_tank', 'Hatchback fuel tank', [5, 4], ['fuel']) + vehicles.fuelTank(45, 'gasoline'),
    exhaustSection('hatchback_exhaust', 'Hatchback exhaust', [12, 2]) + vehicles.bulky,
    part('hatchback_dashboard', 'Hatchback dashboard', pileSize, ['structure']),
    part('hatchback_rear_seat', 'Hatchback rear seat', pileSize, ['seat']),
    part('hatchback_engine_mount', 'Hatchback engine mount', [4, 2], ['structure']) + holdsEngine,
    part('hatchback_gearbox_mount', 'Hatchback gearbox mount', [2, 2], ['structure']) + holdsGearbox,
    part('hatchback_torque_stay', 'Hatchback torque stay', [3, 2], ['structure']),
    part('hatchback_dash_beam', 'Hatchback dashboard beam', [12, 1], ['structure']),
    part('hatchback_instruments', 'Hatchback instruments', [3, 2], []),
    part('hatchback_steering_column', 'Hatchback steering column', [3, 3], []),
    part('hatchback_parcel_shelf', 'Hatchback parcel shelf', pileSize, []),
    part('hatchback_half_shaft_near', 'Hatchback near half shaft', [8, 1], ['shaft']) + fitsAs('hatchback_half_shaft_near') + vehicles.bulky,
    part('hatchback_half_shaft_far', 'Hatchback far half shaft', [2, 1], ['shaft']) + fitsAs('hatchback_half_shaft_far'),
    part('hatchback_battery_platform', 'Hatchback battery platform', [3, 2], ['structure']) + holdsBattery,
    part('hoist_frame_rail', 'Truck frame rail', pileSize, ['structure']) + holds({ front_axle: 'Front axle', rear_axle: 'Rear axle' })
    + holdsEngine + holdsExhaust,
    part('hoist_crossmember', 'Truck crossmember', [4, 2], ['structure']),
    part('hoist_wheel', 'Truck wheel', [6, 6], ['wheel'], tyreVoice=voices.tyres.heavy) + tyred(tyres.heavy) + { vehicle+: { mount: lightTruckHub } },
    part('hoist_front_axle', 'Truck front axle', [12, 4], ['steered', 'structure', 'axle']) + axleOn('hoist_front_axle') + wheelSites('front') + braked(3900),
    part('hoist_rear_axle', 'Truck rear axle', [12, 4], ['structure', 'axle']) + axleOn('hoist_rear_axle') + { vehicle+: { finalDrive: 5.1 } } + wheelSites('rear') + braked(1100, 2900),
    engine('hoist_engine', 'Truck diesel engine', [8, 6], voices.engines.dieselSix, {
      idleRevs: 700,
      redlineRevs: 2900,
      torqueCurve: [[700, 380], [1200, 560], [1800, 640], [2400, 580], [2900, 430]],
      brakingNm: 110,
      startSimSeconds: 1.2,
      fuel: 'diesel',
      idleLitresPerSimHour: 1.8,
      litresPerKilowattHour: 0.235,
    }) + holdsGearbox + fitsAs('engine_light_truck'),
    gearbox('hoist_gearbox', 'Hoist truck gearbox', [4, 3], { ratios: [6.2, 3.5, 2.1, 1.35, 1.0, 0.78], reverseRatio: 5.6 } + byItself)
    + fitsAs('gearbox_light_truck') + holds({ prop_shaft: 'Prop shaft' }),
    part('hoist_prop_shaft', 'Truck prop shaft', [12, 1], ['shaft']) + fitsAs('shaft_light_truck') + vehicles.bulky,
    // A truck-mounted crane's tank, 250 to 400 L.
    part('hoist_fuel_tank', 'Truck fuel tank', [8, 4], ['fuel']) + vehicles.fuelTank(300, 'diesel'),
    exhaustSection('hoist_exhaust', 'Truck exhaust', [8, 2]) + vehicles.bulky,
    part('hoist_radiator', 'Truck radiator', [6, 6], []) + { vehicle+: { group: 'radiator' } },
    part('hoist_cab_floor', 'Truck cab floor', pileSize, ['structure']),
    part('hoist_cab_skirt', 'Truck cab skirt', [8, 2], ['protection']),
    part('hoist_cab_back', 'Truck cab back', pileSize, ['structure']),
    part('hoist_front_panel', 'Truck front panel', pileSize, ['structure']),
    part('hoist_a_post', 'Truck A-post', [2, 6], ['structure']),
    part('hoist_windscreen', 'Truck windscreen', pileSize, ['glazing']),
    part('hoist_roof', 'Truck cab roof', pileSize, ['protection']),
    part('hoist_door', 'Truck cab door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('hoist_front_bumper', 'Truck front bumper', pileSize, ['protection']),
    part('hoist_dashboard', 'Truck dashboard', pileSize, ['structure']),
    part('hoist_engine_cover', 'Truck engine cover', [6, 3], []) + { vehicle+: { group: 'bonnet' } },
    part('hoist_bench', 'Truck bench seat', pileSize, ['seat']),
    part('hoist_deck_floor', 'Truck flat deck', pileSize, ['structure']) + holds({ load_plate: {
      near_rear: 'Near rear load plate',
      near_middle: 'Near middle load plate',
      near_front: 'Near front load plate',
      far_rear: 'Far rear load plate',
      far_middle: 'Far middle load plate',
      far_front: 'Far front load plate',
    } }),
    part('hoist_headboard', 'Truck headboard', pileSize, ['protection']),
    part('hoist_mudguard', 'Truck mudguard', [4, 3], ['protection']),
    part('hoist_rear_underrun', 'Truck rear underrun bar', [12, 2], ['structure']),
    part('hoist_tail_lamp', 'Truck tail lamp', [3, 2], ['light']),
    part('hoist_crane_base', 'Crane base', [8, 6], ['structure']),
    part('hoist_stabiliser', 'Crane stabiliser leg', [4, 8], ['stabiliser']),
    // One rating rather than a chart over reach; the reason is in `packages/deadvox/docs/vehicles.md`, "The crane truck from content".
    part('hoist_crane_column', 'Crane column', [4, 8], ['lift']) + { vehicle+: { ratedLoadKg: 850 } },
    part('hoist_boom', 'Crane boom', [12, 2], ['structure']),
    part('hoist_boom_extension', 'Crane boom extension', [12, 2], ['structure']),
    part('hoist_luff_ram', 'Crane luffing ram', [6, 2], []),
    part('hoist_winch', 'Crane winch', [4, 3], []),
    part('hoist_hook_block', 'Crane hook block', [2, 3], []),
    part('hoist_boom_rest', 'Crane boom rest', [3, 4], ['structure']),
    part('cargo_space', 'Cargo space', [1, 1], ['storage'], 'Room marked out on a load floor for what the vehicle carries.') + {
      vehicle+: {
        mount: 'cargo_space',
        service: { mount: 'cargo_space', timeGameMinutes: 80 / 60, qualities: {} },
        addon: { requires: 'load_floor', openClearanceCells: 20 },
        // A fitted space is a reservation with nothing to meet, so it blocks no channel.
        obstruction: { sight: false, light: 0, sound: false, combat: false },
        cargoSpace: {
          handlingSimSeconds: 1.2,
          wideReason: 'A cargo space is as wide as the floor it covers, not a carried bag.',
          loadedSize: pileSize,
          handLimitKg: 30,
        },
      },
    },
    part('mounting_plate', 'Load plate', [5, 5], ['structure', 'load_floor'], 'Half a metre of steel plate that bolts on as a load floor.') + {
      vehicle+: {
        mount: 'mounting_plate',
        service: plateService,
      },
    },
    part('pickup_bed_floor', 'Pickup bed floor', pileSize, ['structure', 'load_floor']),
    part('pickup_bed_side', 'Pickup bed side', pileSize, ['protection']),
    part('pickup_bed_front', 'Pickup headboard', pileSize, ['protection']),
    part('box_van_floor', 'Box van floor', pileSize, ['structure', 'load_floor']),
    part('box_van_side', 'Box van side wall', pileSize, ['protection']),
    part('box_van_front', 'Box van front wall', pileSize, ['protection']),
    part('box_van_roof', 'Box van roof', pileSize, ['protection']),
    part('beacon_blue', 'Blue beacon', [2, 2], ['light']),
    part('beam_axle_light', 'Live axle', [12, 3], ['structure', 'axle']) + axleOn('beam_axle_light') + liveAxle + wheelSites('rear') + braked(1700, 3400) + roadSprung,
    part('bench_seat_2', 'Two-seat rear bench', pileSize, ['seat']),
    part('bench_seat_3', 'Three-seat rear bench', pileSize, ['seat']),
    engine('engine_v8_petrol_core', 'V8 petrol engine block', [8, 6], voices.engines.petrolV8, {
      idleRevs: 750,
      redlineRevs: 6200,
      torqueCurve: [[750, 300], [2000, 400], [3500, 460], [5000, 430], [6200, 330]],
      brakingNm: 75,
      startSimSeconds: 0.8,
      fuel: 'gasoline',
      idleLitresPerSimHour: 1.5,
      litresPerKilowattHour: 0.32,
    }) + holdsGearbox + fitsAs('engine_car_v8') + holdsAncillaries,
    exhaustSection('exhaust_small', 'Twin exhaust', [4, 2]),
    frontStrut,
    // A full-size car's tank, 55 to 70 L; only full-size cars may share it.
    part('fuel_tank_car', 'Car fuel tank', [6, 3], ['fuel']) + vehicles.fuelTank(65, 'gasoline'),
    // A light tactical vehicle's tank, 80 to 100 L, holding more in the car tank's model.
    part('light_tactical_vehicle_fuel_tank', 'Tactical vehicle fuel tank', [6, 3], ['fuel'])
    + vehicles.fuelTank(95, 'diesel') + { model: 'fuel_tank_car' },
    // A field car's tank, 100 to 125 L, in the van tank's model the cab-over release places.
    part('cab_over_field_car_fuel_tank', 'Cab-over 4×4 fuel tank', [6, 3], ['fuel'])
    + vehicles.fuelTank(110, 'gasoline') + { model: 'fuel_tank_van' },
    gearboxInline,
    gearboxTransaxle,
    automatic(gearboxTransaxle),
    part('muscle_car_bonnet', 'Muscle car bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + fitsAs('muscle_car_bonnet'),
    part('muscle_car_boot_lid', 'Muscle car boot lid', pileSize, ['protection'], opening=opens.lid),
    part('muscle_car_dashboard', 'Muscle car dashboard', pileSize, ['structure']),
    part('muscle_car_front_bumper', 'Muscle car front bumper', pileSize, ['protection']),
    part('muscle_car_front_door', 'Muscle car front door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('muscle_car_front_wing', 'Muscle car front wing', pileSize, ['protection']) + { vehicle+: { group: 'wing' } },
    part('muscle_car_rear_bumper', 'Muscle car rear bumper', pileSize, ['protection']),
    part('muscle_car_shell', 'Muscle car body shell', pileSize, ['structure', 'protection', 'storage']) + carBodySites + holdsBonnet
    + holdsEngine + holds({ exhaust: { near: 'Near exhaust', far: 'Far exhaust' } }),
    part('muscle_car_tail_lamp', 'Muscle car tail lamp', [3, 2], ['light']),
    part('muscle_car_windscreen', 'Muscle car windscreen', pileSize, ['glazing']),
    part('police_car_front_bumper', 'Police car front bumper', pileSize, ['protection']),
    part('police_car_light_bar', 'Light bar', [8, 2], ['light']),
    part('police_car_push_bar', 'Police car push bar', pileSize, ['protection']),
    part('police_car_rear_bumper', 'Police car rear bumper', pileSize, ['protection']),
    part('police_car_shell', 'Police car body shell', pileSize, ['structure', 'protection', 'storage']) + carBodySites + holdsBonnet + holdsEngine,
    part('prop_shaft_short', 'Prop shaft', [8, 1], ['shaft']) + fitsAs('prop_shaft_short') + vehicles.bulky,
    part('radiator_car', 'Car radiator', [8, 3], []) + { vehicle+: { group: 'radiator' } },
    part('saloon_bonnet', 'Saloon bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + fitsAs('saloon_bonnet'),
    part('saloon_dashboard', 'Saloon dashboard', pileSize, ['structure']),
    part('saloon_front_door', 'Saloon front door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('saloon_front_wing', 'Saloon front wing', pileSize, ['protection']) + { vehicle+: { group: 'wing' } },
    part('saloon_rear_door', 'Saloon rear door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('saloon_shell', 'Saloon body shell', pileSize, ['structure', 'protection', 'storage']) + carBodySites + holdsBonnet + holdsEngine,
    part('saloon_tail_lamp', 'Saloon tail lamp', [3, 2], ['light']),
    part('saloon_windscreen', 'Saloon windscreen', pileSize, ['glazing']),
    part('taxi_front_bumper', 'Taxi front bumper', pileSize, ['protection']),
    part('taxi_rear_bumper', 'Taxi rear bumper', pileSize, ['protection']),
    part('taxi_roof_sign', 'Taxi roof sign', [3, 2], []),
    part('taxi_front_door_band', 'Taxi front door band', pileSize, []),
    part('taxi_rear_door_band', 'Taxi rear door band', pileSize, []),
    // The beam joining the two trailing arms twists as they part, so it is the axle's anti-roll bar.
    part('twist_beam', 'Twist beam axle', [12, 3], ['structure', 'axle']) + axleOn('twist_beam_car') + { vehicle+: { antiRoll: carAntiRoll } } + wheelSites('rear') + brakeSites('rear') + braked(1300, 2800) + discBrakes + roadSprung,
    part('wheel_235_75r15', 'Wheel 235/75 R15', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.allTerrain) + { vehicle+: { mount: wideCarHub } },
    part('light_tactical_vehicle_frame', 'Tactical vehicle frame', pileSize, ['structure']) + holds({ front_axle: 'Front axle', rear_axle: 'Rear axle', steering_box: 'Steering box' })
    + holdsEngine + holdsExhaust,
    part('light_tactical_vehicle_hull', 'Tactical vehicle hull', pileSize, ['structure', 'protection', 'storage']) + holdsBonnet,
    part('light_tactical_vehicle_bonnet', 'Tactical vehicle bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + fitsAs('light_tactical_vehicle_bonnet'),
    part('light_tactical_vehicle_front_body', 'Tactical vehicle front body', pileSize, ['structure', 'protection']),
    part('light_tactical_vehicle_grille', 'Tactical vehicle grille', pileSize, ['protection']),
    part('light_tactical_vehicle_brush_guard', 'Tactical vehicle brush guard', pileSize, ['protection']),
    part('light_tactical_vehicle_bed_floor', 'Tactical vehicle bed floor', pileSize, ['structure', 'load_floor']),
    part('light_tactical_vehicle_tailgate', 'Tactical vehicle tailgate', pileSize, ['protection'], opening=opens.tailgate),
    part('light_tactical_vehicle_windscreen', 'Tactical vehicle windscreen', pileSize, ['glazing']),
    part('light_tactical_vehicle_dashboard', 'Tactical vehicle dashboard', pileSize, ['structure']),
    part('light_tactical_vehicle_roof_hatch', 'Tactical vehicle roof hatch', pileSize, ['entry', 'protection'], opening=opens.hatch),
    part('light_tactical_vehicle_steering_box', 'Tactical vehicle steering box', [4, 3], ['steered', 'suspension']) + fitsAs('steering_box_tactical'),
    // One part front and rear, so its handbrake holds both axles.
    portalAxle('light_tactical_vehicle_portal_axle', 'Portal axle', 4.6) + fitsAs('portal_axle') + wheelSite('front_wheel', 'front wheel') + wheelSite('rear_wheel', 'rear wheel') + braked(3600, 2500),
    part('light_tactical_vehicle_rear_prop_shaft', 'Tactical vehicle rear prop shaft', [12, 1], ['shaft']) + fitsAs('shaft_tactical_rear') + vehicles.bulky,
    part('light_tactical_vehicle_wheel', 'Tactical vehicle wheel', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.allTerrain) + { vehicle+: { mount: tacticalHub } },
    part('light_tactical_vehicle_front_door', 'Tactical vehicle front door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('light_tactical_vehicle_rear_door', 'Tactical vehicle rear door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('light_tactical_vehicle_headlamp', 'Tactical vehicle headlamp', [2, 2], ['light', 'glazing']),
    engine('engine_i6_diesel', 'Six-cylinder diesel engine', [8, 6], voices.engines.dieselSix, {
      idleRevs: 750,
      redlineRevs: 3600,
      torqueCurve: [[750, 260], [1400, 380], [2200, 420], [3000, 360], [3600, 280]],
      brakingNm: 90,
      startSimSeconds: 1.2,
      fuel: 'diesel',
      idleLitresPerSimHour: 1.2,
      litresPerKilowattHour: 0.25,
    }) + holdsGearbox + fitsAs('engine_tactical'),
    gearboxTruck,
    // The light tactical vehicle's case, after the NP242 of the HMMWV, whose high range is direct.
    withTransferCase(gearboxTruck, lowRange=2.72, case=lockableHalves) + fitsAs('gearbox_truck_integral_transfer') + holdsShafts,
    part('radiator_van', 'Van radiator', [8, 4], []) + { vehicle+: { group: 'radiator' } },
    exhaustSection('exhaust_military', 'Military exhaust', [10, 2]) + vehicles.bulky,
    part('marker_lamp', 'Marker lamp', [2, 1], ['light']),
    part('tail_lamp_small', 'Small tail lamp', [3, 2], ['light']),
    part('truck_battery_tray', 'Truck battery tray', [4, 3], ['structure']) + holdsBattery,
    part('cv9040_hull_belly', 'Fighting vehicle hull belly', pileSize, ['structure', 'protection', 'storage']) + holds({ transmission: 'Transmission' }) + holdsEngine
    + std.foldl(function(sites, row) sites + wheelSite('road_arm_%d' % row, '%s road arm' % roadWheelOrdinals[row]), std.range(0, 6), {}),
    part('cv9040_hull_nose', 'Fighting vehicle hull nose', pileSize, ['structure', 'protection']),
    part('cv9040_hull_roof', 'Fighting vehicle hull roof', pileSize, ['structure', 'protection']),
    part('cv9040_hull_side', 'Fighting vehicle hull side', pileSize, ['structure', 'protection']),
    part('cv9040_hull_rear', 'Fighting vehicle hull rear', pileSize, ['structure', 'protection']),
    part('cv9040_engine_deck', 'Fighting vehicle engine deck', pileSize, ['protection']) + { vehicle+: { group: 'bonnet' } },
    part('cv9040_rear_door', 'Fighting vehicle rear door', pileSize, ['entry', 'protection'], opening=opens.hatch),
    part('cv9040_side_skirt', 'Fighting vehicle side skirt', pileSize, ['protection']),
    part('cv9040_turret_ring', 'Fighting vehicle turret ring', pileSize, ['structure']),
    part('cv9040_turret_core', 'Fighting vehicle turret', pileSize, ['structure', 'protection']),
    part('bofors_40mm_l70_autocannon', '40 mm autocannon', pileSize, []),
    part('ksp_m39_machine_gun', 'Turret machine gun', [10, 2], []),
    part('ifv_gunner_sight', 'Gunner sight', [3, 3], ['glazing']),
    part('ifv_commander_sight', 'Commander sight', [3, 4], ['glazing']),
    part('ifv_turret_periscope', 'Turret periscope', [3, 2], ['glazing']),
    part('ifv_turret_hatch', 'Turret hatch', [6, 6], ['entry', 'protection'], opening=opens.hatch),
    part('galix_launcher_76mm', 'Smoke grenade launcher', [2, 2], []),
    engine('engine_v8_diesel_narrow_core', 'Heavy V8 diesel engine', pileSize, voices.engines.dieselV8, {
      idleRevs: 700,
      redlineRevs: 2600,
      torqueCurve: [[700, 1400], [1200, 2100], [1800, 2400], [2200, 2200], [2600, 1700]],
      brakingNm: 300,
      startSimSeconds: 1.2,
      fuel: 'diesel',
      idleLitresPerSimHour: 5.0,
      litresPerKilowattHour: 0.24,
    }) + fitsAs('engine_tracked') + holdsAncillaries,
    accessory('alternator_plant', 'Heavy alternator', [2, 3]),
    accessory('starter_motor_plant', 'Heavy starter motor', [4, 2]),
    accessory('air_box_plant', 'Heavy air box', [4, 4]),
    accessory('fuel_pump_plant', 'Heavy fuel pump', [2, 2]),
    accessory('drive_belt_plant', 'Heavy drive belt', [6, 5]),
    part('radiator_truck', 'Heavy radiator', [9, 6], []) + { vehicle+: { group: 'radiator' } },
    gearbox('cv9040_transmission', 'Fighting vehicle transmission', pileSize, { ratios: [4.2, 2.5, 1.6, 1.0], reverseRatio: 4.0 } + byItself)
    + fitsAs('transmission_tracked') + holds({ sprocket: { near: 'Near drive sprocket', far: 'Far drive sprocket' } }),
    // One of a tracked fighting vehicle's pair of tanks, 450 to 600 L between them.
    part('cv9040_fuel_tank', 'Fighting vehicle fuel tank', [10, 3], ['fuel']) + vehicles.fuelTank(260, 'diesel'),
    part('cv9040_ammo_rack', 'Fighting vehicle ammo rack', [6, 6], ['storage']),
    part('cv9040_driver_hatch', 'Driver hatch', [6, 6], ['entry', 'protection'], opening=opens.hatch),
    part('cv9040_troop_hatch', 'Troop hatch', [6, 6], ['entry', 'protection'], opening=opens.hatch),
    part('apc_periscope', 'Hull periscope', [3, 2], ['glazing']),
    part('cv9040_troop_seat', 'Troop seat', [4, 10], ['seat']),
    part('headlamp_military', 'Military headlamp', [2, 2], ['light', 'glazing']),
    // One arm part serves every row, so it names a site for each.
    part('cv9040_road_arm', 'Fighting vehicle road arm', [5, 3], ['structure', 'suspension']) + fitsAs('road_arm_cv9040')
    // The rows are numbered from the rear and a player counts from the front.
    + std.foldl(function(sites, row) sites + wheelSite('road_wheel_%d' % row, '%s road wheel' % roadWheelOrdinals[row]), std.range(0, 6), {}),
    part('road_wheel_armoured', 'Armoured road wheel', [6, 6], ['wheel']) + tyred(tyres.track) + { vehicle+: { mount: roadWheelHub } },
    part('track_sprocket_armoured', 'Track drive sprocket', [6, 6], ['sprocket']) + fitsAs('sprocket_armoured') + vehicles.bulky
    + { vehicle+: { finalDrive: 5.6 } } + wheelSite('track', 'track') + braked(32000, 20000),
    part('track_idler_armoured', 'Track idler', [6, 6], []),
    part('cv9040_track_band', 'Fighting vehicle track', pileSize, ['track']) + tyred(tyres.track) + { vehicle+: { mount: trackRun } },
    part('classic_4x4_chassis', '4×4 chassis', pileSize, ['structure']) + holds({ front_axle: 'Front axle', rear_axle: 'Rear axle' }) + holdsEngine,
    part('classic_4x4_shell', '4×4 body shell', pileSize, ['structure', 'protection', 'storage']) + holdsBonnet + holds({ brakes: 'Brake gear' }),
    part('classic_4x4_windscreen', '4×4 windscreen', pileSize, ['glazing']),
    part('classic_4x4_tailgate_upper', '4×4 upper tailgate', pileSize, ['entry', 'glazing'], opening=opens.lid),
    part('classic_4x4_tailgate_lower', '4×4 lower tailgate', pileSize, ['entry', 'protection'], opening=opens.tailgate),
    part('classic_4x4_bonnet', '4×4 bonnet', pileSize, ['bonnet', 'protection'], opening=opens.lid) + fitsAs('classic_4x4_bonnet'),
    part('classic_4x4_grille', '4×4 grille', pileSize, ['structure', 'protection']),
    part('classic_4x4_front_bumper', '4×4 front bumper', pileSize, ['protection']),
    part('classic_4x4_rear_bumper', '4×4 rear bumper', pileSize, ['protection']),
    part('classic_4x4_dashboard', '4×4 dashboard', pileSize, ['structure']),
    part('classic_4x4_instruments', '4×4 instruments', [4, 2], []),
    part('classic_4x4_fuel_needle', '4×4 fuel needle', [1, 1], []),
    part('classic_4x4_steering_wheel', '4×4 steering wheel', [4, 4], ['steering_control']),
    part('classic_4x4_sun_visor', '4×4 sun visor', [4, 2], []),
    part('classic_4x4_interior_mirror', '4×4 interior mirror', [2, 1], []) + { vehicle+: { group: 'mirror' } },
    part('transfer_levers', 'Gear and transfer levers', [2, 3], []),
    part('hand_brake_pull_up', 'Handbrake lever', [1, 3], []),
    part('classic_4x4_front_wing', '4×4 front wing', pileSize, ['protection']) + { vehicle+: { group: 'wing' } },
    part('classic_4x4_front_lamp', '4×4 front lamp', [2, 2], ['light']),
    part('classic_4x4_front_door', '4×4 front door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('classic_4x4_tail_lamp', '4×4 tail lamp', [3, 2], ['light']),
    // The front seat slides and its back tips, and the rear squab and bench fold, to clear the way past them. Only the
    // cushion and the bench are seats, so a body sits on the cushion.
    part('classic_4x4_front_seat', '4×4 front seat', [5, 10], ['seat'], opening=opens.seat { verbs: { open: 'Slide forward', close: 'Slide back' } }),
    part('classic_4x4_front_seat_back', '4×4 front seat back', [5, 10], [], opening=opens.seat),
    part('classic_4x4_rear_bench', '4×4 rear bench', pileSize, ['seat'], opening=opens.seat),
    part('classic_4x4_rear_squab', '4×4 rear seat back', pileSize, [], opening=opens.seat),
    engine('classic_4x4_engine', '4×4 V8 petrol engine', [8, 6], voices.engines.petrolV8, {
      idleRevs: 700,
      redlineRevs: 5200,
      torqueCurve: [[700, 280], [1800, 360], [3000, 400], [4200, 370], [5200, 290]],
      brakingNm: 70,
      startSimSeconds: 0.8,
      fuel: 'gasoline',
      idleLitresPerSimHour: 1.5,
      litresPerKilowattHour: 0.34,
    }) + holdsGearbox + fitsAs('engine_classic_4x4') + holdsAncillaries + holdsExhaust,
    accessory('alternator_light', 'Alternator', [2, 3]),
    accessory('starter_motor_light', 'Starter motor', [3, 2]),
    accessory('air_box_light', 'Air box', [4, 3]),
    accessory('fuel_pump_light', 'Fuel pump', [2, 2]),
    accessory('drive_belt_light', 'Drive belt', [6, 4]),
    gearbox('classic_4x4_gearbox', '4×4 gearbox', [4, 3], gearboxInline.vehicle.gearbox)
    + fitsAs('gearbox_classic_4x4') + holds({ transfer_case: 'Transfer case' }),
    part('classic_4x4_transfer_case', '4×4 transfer case', [4, 3], ['transmission', 'structure']) + {
      vehicle+: lockableHalves + { lowRange: lt230LowRange },
    } + fitsAs('transfer_classic_4x4') + holdsShafts + vehicles.bulky,
    part('classic_4x4_front_shaft', '4×4 front prop shaft', [8, 1], ['shaft']) + fitsAs('shaft_classic_front') + vehicles.bulky,
    part('classic_4x4_rear_shaft', '4×4 rear prop shaft', [8, 1], ['shaft']) + fitsAs('shaft_classic_rear') + vehicles.bulky,
    // Live axles at both ends, the front one also steering.
    part('classic_4x4_front_axle', '4×4 front axle', [12, 3], ['steered', 'structure', 'axle']) + axleOn('classic_4x4_front_axle') + liveAxle + wheelSites('front') + braked(1800) + shellBrakes + { vehicle+: { steeringNeeds: [{ key: 'steering' }] } }
    + holds({ front_spring: { near: 'Near front spring', far: 'Far front spring' }, radius_arm: { near: 'Near radius arm', far: 'Far radius arm' }, steering: 'Steering gear', panhard_rod: 'Panhard rod' }),
    part('classic_4x4_rear_axle', '4×4 rear axle', [12, 3], ['structure', 'axle']) + axleOn('classic_4x4_rear_axle') + liveAxle + wheelSites('rear') + braked(1700, 3400) + shellBrakes
    + holds({ rear_spring: { near: 'Near rear spring', far: 'Far rear spring' }, trailing_link: { near: 'Near trailing link', far: 'Far trailing link' }, a_frame: 'A-frame' }),
    part('classic_4x4_front_spring', '4×4 front spring', [2, 4], ['suspension']) + fitsAs('classic_4x4_front_spring'),
    part('classic_4x4_rear_spring', '4×4 rear spring', [2, 4], ['suspension']) + fitsAs('classic_4x4_rear_spring'),
    part('classic_4x4_radius_arm', '4×4 radius arm', [10, 2], ['structure', 'suspension']) + fitsAs('classic_4x4_radius_arm') + vehicles.bulky,
    part('classic_4x4_trailing_link', '4×4 trailing link', [8, 2], ['structure', 'suspension']) + fitsAs('classic_4x4_trailing_link') + vehicles.bulky,
    part('classic_4x4_a_frame', '4×4 A-frame', [6, 4], ['structure', 'suspension']) + fitsAs('classic_4x4_a_frame') + vehicles.bulky + holds({ levelling_unit: 'Levelling unit' }),
    part('classic_4x4_levelling_unit', '4×4 levelling unit', [2, 4], ['suspension']) + fitsAs('classic_4x4_levelling_unit'),
    part('classic_4x4_steering', '4×4 steering gear', [8, 4], ['suspension']) + fitsAs('classic_4x4_steering') + vehicles.bulky,
    part('classic_4x4_panhard_rod', '4×4 panhard rod', [10, 1], ['structure', 'suspension']) + fitsAs('classic_4x4_panhard_rod') + vehicles.bulky,
    part('classic_4x4_brakes', '4×4 brake gear', [6, 4], ['brake']) + fitsAs('classic_4x4_brakes'),
    part('classic_4x4_heater', '4×4 heater', [4, 3], []),
    part('classic_4x4_wipers', '4×4 wipers', [6, 2], []),
    part('classic_4x4_wiring', '4×4 wiring loom', [6, 4], []),
    part('classic_4x4_radiator', '4×4 radiator', [8, 4], []) + { vehicle+: { group: 'radiator' } },
    // A 4x4's tank, 70 to 90 L.
    part('classic_4x4_fuel_tank', '4×4 fuel tank', [8, 4], ['fuel']) + vehicles.fuelTank(75, 'gasoline'),
    exhaustSection('classic_4x4_exhaust', '4×4 exhaust', [10, 2]) + vehicles.bulky,
    part('spare_wheel_wall_carrier_205r16', 'Spare wheel carrier', [3, 3], ['storage'])
    + { container: vehicles.stowageContainer(spareWheelCarrier) },
    part('tow_hitch', 'Tow hitch', [3, 2], []),
    part('wheel_205r16', 'Wheel 205 R16', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.allTerrain) + { vehicle+: { mount: fieldHub } },
    part('headlamp_sealed_beam', 'Sealed beam headlamp', [2, 2], ['light', 'glazing']),
    part('saloon_boot_lid', 'Saloon boot lid', pileSize, ['protection'], opening=opens.lid),
    part('saloon_front_bumper', 'Saloon front bumper', pileSize, ['protection']),
    part('saloon_rear_bumper', 'Saloon rear bumper', pileSize, ['protection']),
    engine('engine_i4_petrol_core', 'Four-cylinder petrol engine block', [6, 5], voices.engines.petrolFour, {
      idleRevs: 800,
      redlineRevs: 6500,
      torqueCurve: [[800, 110], [2000, 150], [4000, 180], [5500, 165], [6500, 130]],
      brakingNm: 40,
      startSimSeconds: 0.8,
      fuel: 'gasoline',
      idleLitresPerSimHour: 0.7,
      litresPerKilowattHour: 0.28,
    }) + holdsGearbox + fitsAs('engine_car_four') + holdsAncillaries
    + holds({ radiator_hose_upper: 'Upper radiator hose', radiator_hose_lower: 'Lower radiator hose', exhaust_front_pipe: 'Front exhaust pipe' }),
    part('radiator_car_core', 'Radiator core', [8, 3], []) + { vehicle+: { group: 'radiator' } },
    part('cooling_fan_light', 'Cooling fan', [4, 4], []),
    accessory('radiator_hose_light', 'Radiator hose', [4, 1]),
    // A saloon's tank, 55 to 70 L.
    part('fuel_tank_car_body', 'Saloon fuel tank', [6, 3], ['fuel']) + vehicles.fuelTank(60, 'gasoline'),
    part('fuel_filler_neck_light', 'Fuel filler neck', [3, 1], []),
    part('fuel_tank_car_strap', 'Fuel tank strap', [6, 1], ['structure']),
    exhaustSection('exhaust_saloon_front_pipe', 'Exhaust front pipe', [4, 1]) + holds({ catalytic_converter: 'Catalytic converter' }),
    exhaustSection('exhaust_saloon_mid_pipe', 'Exhaust mid pipe', [10, 1]) + holds({ muffler: 'Silencer' }) + vehicles.bulky,
    exhaustSection('exhaust_saloon_tailpipe', 'Exhaust tailpipe', [3, 1]),
    exhaustSection('catalytic_converter_light', 'Catalytic converter', [4, 2]) + holds({ exhaust_mid_pipe: 'Middle exhaust pipe' }),
    exhaustSection('muffler_light', 'Silencer box', [5, 2]) + holds({ exhaust_tailpipe: 'Tailpipe' }),
    part('brake_disc_light', 'Brake disc', [3, 3], ['brake']) + fitsAs('brake_disc_light'),
    part('brake_caliper_light', 'Brake caliper', [2, 2], ['brake']) + fitsAs('brake_caliper_light'),
    part('apc_hull_belly', 'Troop carrier hull belly', pileSize, ['structure', 'protection', 'storage'])
    + holds({ axle_0: 'First axle', axle_1: 'Second axle', axle_2: 'Third axle', axle_3: 'Rear axle' }) + holdsEngine,
    part('apc_hull_nose', 'Troop carrier hull nose', pileSize, ['structure', 'protection']),
    part('apc_hull_roof', 'Troop carrier hull roof', pileSize, ['structure', 'protection']),
    part('apc_hull_rear', 'Troop carrier hull rear', pileSize, ['structure', 'protection']),
    part('apc_hull_side', 'Troop carrier hull side', pileSize, ['structure', 'protection']),
    part('apc_ramp', 'Troop carrier ramp', pileSize, ['entry', 'protection'], opening=opens.hatch),
    part('apc_turret_ring', 'Troop carrier turret ring', pileSize, ['structure']),
    part('apc_turret_core', 'Troop carrier turret', pileSize, ['structure', 'protection']),
    part('kpvt_heavy_machine_gun', 'Heavy machine gun', [12, 2], []),
    part('pkt_machine_gun', 'Coaxial machine gun', [10, 2], []),
    part('turret_day_sight', 'Turret day sight', [3, 3], ['glazing']),
    // Narrower than a player, so it opens for a gunner's head and shoulders rather than as a way in.
    part('turret_hatch', 'Troop carrier turret hatch', [6, 6], ['protection'], opening=opens.hatch),
    part('smoke_launcher_81mm', '81 mm smoke launcher', [2, 2], []),
    part('apc_cupola', 'Commander cupola', [6, 6], ['glazing', 'protection']),
    part('apc_driver_hatch', 'Troop carrier driver hatch', [6, 6], ['entry', 'protection'], opening=opens.hatch),
    part('apc_hatch', 'Troop carrier hatch', [6, 6], ['entry', 'protection'], opening=opens.hatch),
    part('apc_engine_deck', 'Troop carrier engine deck', pileSize, ['protection']) + { vehicle+: { group: 'bonnet' } },
    engine('engine_v8_turbo_diesel', 'V8 turbo diesel engine', pileSize, voices.engines.dieselV8, {
      idleRevs: 700,
      redlineRevs: 3200,
      torqueCurve: [[700, 600], [1300, 900], [2000, 1000], [2700, 900], [3200, 700]],
      brakingNm: 160,
      startSimSeconds: 1.2,
      fuel: 'diesel',
      idleLitresPerSimHour: 2.5,
      litresPerKilowattHour: 0.23,
    }) + holdsGearbox + fitsAs('engine_troop_carrier') + holdsExhaust,
    gearboxHeavy,
    automatic(gearboxHeavy),
    withTransferCase(automatic(gearboxHeavy)) + fitsAs('gearbox_heavy_integral'),
    part('apc_driver_panel', 'Troop carrier driver panel', pileSize, ['structure']),
    part('apc_axle_steered', 'Steered axle', [12, 4], ['steered', 'structure', 'axle']) + axleOn('apc_axle_steered') + wheelSite('wheel_0', 'front wheel') + wheelSite('wheel_1', 'second wheel') + braked(11500),
    part('apc_axle_driven', 'Driven axle', [12, 4], ['structure', 'axle']) + axleOn('apc_axle_driven') + { vehicle+: { finalDrive: 5.8 } } + wheelSite('wheel_2', 'third wheel') + wheelSite('wheel_3', 'rear wheel') + braked(4000, 6000),
    part('wheel_military_22_5', 'Military wheel 22.5 in', [6, 6], ['wheel'], tyreVoice=voices.tyres.heavy) + tyred(tyres.heavy) + { vehicle+: { mount: vehicles.smallCircleRimHub } },
    part('apc_applique', 'Appliqué armour plate', pileSize, ['protection']),
    part('apc_bench', 'Troop bench', pileSize, ['seat']),
    // A wheeled troop carrier's tank, 250 to 400 L.
    part('apc_fuel_tank', 'Troop carrier fuel tank', [8, 4], ['fuel']) + vehicles.fuelTank(300, 'diesel'),
    part('steered_axle_heavy_bare', 'Heavy steered axle', [12, 4], ['steered', 'structure', 'axle']) + axleOn('steered_axle_heavy') + wheelSites('front') + brakeSites('front') + braked(23000) + discBrakes,
    part('beam_axle_truck_bare', 'Heavy drive axle', [12, 3], ['structure', 'axle']) + axleOn('beam_axle_truck') + brakeSites('rear inner') + { vehicle+: { finalDrive: 5.6 } } + wheelSite('rear_wheel', 'rear outer wheel') + wheelSite('rear_inner_wheel', 'rear inner wheel') + braked(16000, 16000) + discBrakes,
    engine('engine_i6_heavy_diesel', 'Heavy six-cylinder diesel engine', pileSize, voices.engines.dieselSix, {
      idleRevs: 650,
      redlineRevs: 2800,
      torqueCurve: [[650, 700], [1200, 1100], [1700, 1250], [2300, 1050], [2800, 800]],
      brakingNm: 220,
      startSimSeconds: 1.2,
      fuel: 'diesel',
      idleLitresPerSimHour: 2.4,
      litresPerKilowattHour: 0.23,
    }) + holdsGearbox + fitsAs('engine_heavy_six'),
    // A heavy truck's tank, 250 to 400 L.
    part('fuel_tank_truck', 'Heavy truck fuel tank', [9, 6], ['fuel']) + vehicles.fuelTank(300, 'diesel'),
    exhaustSection('exhaust_long', 'Long exhaust', [12, 2]) + vehicles.bulky,
    part('prop_shaft_long', 'Long prop shaft', [12, 1], ['shaft']) + fitsAs('prop_shaft_long') + vehicles.bulky,
    part('wheel_295_80r22_5', 'Wheel 295/80 R22.5', [6, 6], ['wheel'], tyreVoice=voices.tyres.heavy) + tyred(tyres.heavy) + { vehicle+: { mount: vehicles.truckRimHub } },
    part('brake_disc_heavy', 'Heavy brake disc', [4, 4], ['brake']) + fitsAs('brake_disc_heavy'),
    part('brake_caliper_heavy', 'Heavy brake caliper', [2, 4], ['brake']) + fitsAs('brake_caliper_heavy'),
    part('seat_riser', 'Seat riser', [4, 5], ['structure']),
    part('instrument_binnacle', 'Instrument binnacle', [4, 3], []),
    part('door_mirror_large', 'Large door mirror', [3, 4], []) + { vehicle+: { group: 'mirror' } },
    part('cab_over_field_car_frame', 'Cab-over 4×4 frame', pileSize, ['structure'])
    + holds({ transfer_case: 'Transfer case', front_axle: 'Front axle', rear_axle: 'Rear axle', air_box: 'Air box' }) + holdsEngine,
    part('cab_over_field_car_hull', 'Cab-over 4×4 body', pileSize, ['structure', 'protection', 'storage']),
    part('cab_over_field_car_front_bumper', 'Cab-over 4×4 front bumper', pileSize, ['protection']),
    part('cab_over_field_car_rear_bumper', 'Cab-over 4×4 rear bumper', pileSize, ['structure', 'protection']),
    part('cab_over_field_car_grille', 'Cab-over 4×4 grille', pileSize, ['protection']),
    part('cab_over_field_car_windscreen', 'Cab-over 4×4 windscreen', pileSize, ['glazing']),
    part('cab_over_field_car_dashboard', 'Cab-over 4×4 dashboard', pileSize, ['structure']),
    part('cab_over_field_car_engine_cover', 'Cab-over 4×4 engine cover', pileSize, []) + { vehicle+: { group: 'bonnet' } },
    part('cab_over_field_car_cab_door', 'Cab-over 4×4 cab door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('cab_over_field_car_side_door', 'Cab-over 4×4 side door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('cab_over_field_car_rear_door', 'Cab-over 4×4 rear door', pileSize, ['entry', 'glazing', 'protection'], opening=opens.door),
    part('cab_over_field_car_spare_wheel_carrier', 'Cab-over 4×4 spare wheel carrier', [3, 3], ['storage'])
    + { container: vehicles.stowageContainer(cabOverSpareCarrier) },
    part('cab_over_field_car_jerry_can_bracket', 'Cab-over 4×4 jerry can bracket', [3, 3], ['storage'])
    + { container: vehicles.stowageContainer(cabOverCanBracket) },
    part('cab_over_field_car_blackout_lamp', 'Cab-over 4×4 blackout lamp', [2, 1], ['light']),
    part('cab_over_field_car_headlamp', 'Cab-over 4×4 headlamp', [2, 2], ['light', 'glazing']),
    part('cab_over_field_car_tail_lamp', 'Cab-over 4×4 tail lamp', [3, 2], ['light']),
    part('cab_over_field_car_wiper', 'Cab-over 4×4 wiper', [6, 1], []),
    part('cab_over_field_car_door_mirror', 'Cab-over 4×4 door mirror', [2, 4], []) + { vehicle+: { group: 'mirror' } },
    part('cab_over_field_car_crew_seat', 'Cab-over 4×4 crew seat', [4, 10], ['seat']),
    // Its brakes are the classic 4×4's scaled by mass, 2.3 t against 1.8 t, and by rolling radius, 0.44 m against
    // 0.375 m, since a brake's torque stops the car through its wheel; the handbrake is on the rear axle.
    portalAxle('cab_over_field_car_rear_axle', 'Cab-over 4×4 rear axle', cabOverFinalDrive) + {
      model: 'cab_over_field_car_axle',
      vehicle+: cabOverBeam('rear_wheel_near', cabOver.rearArch) + { lockable: { role: 'rear' } },
    } + fitsAs('cab_over_rear_axle') + wheelSites('rear') + braked(2550, 5100),
    portalAxle('cab_over_field_car_front_axle', 'Cab-over 4×4 front axle', cabOverFinalDrive, ['steered', 'structure', 'axle']) + {
      model: 'cab_over_field_car_axle',
      vehicle+: cabOverBeam('front_wheel_near', cabOver.frontArch) + { lockable: { role: 'front' } },
    } + fitsAs('cab_over_front_axle') + wheelSites('front') + braked(2700),
    part('cab_over_field_car_transfer_case', 'Cab-over 4×4 transfer case', [4, 3], ['transmission', 'structure']) + {
      vehicle+: lockableHalves + { lowRange: lt230LowRange },
    } + fitsAs('transfer_cab_over') + holdsShafts + vehicles.bulky,
    part('cab_over_field_car_front_prop_shaft', 'Cab-over 4×4 front prop shaft', [12, 1], ['shaft']) + fitsAs('shaft_cab_over_front') + vehicles.bulky,
    part('cab_over_field_car_rear_prop_shaft', 'Cab-over 4×4 rear prop shaft', [3, 1], ['shaft']) + fitsAs('shaft_cab_over_rear'),
    exhaustSection('cab_over_field_car_downpipe', 'Cab-over 4×4 exhaust downpipe', [4, 2]) + holdsExhaust,
    part('cab_over_field_car_wheel', 'Cab-over 4×4 wheel', [6, 6], ['wheel'], tyreVoice=voices.tyres.road) + tyred(tyres.allTerrain) + { vehicle+: { mount: cabOverHub } },
    i6PetrolCore,
    part('radiator_small', 'Small radiator', [6, 4], []) + { vehicle+: { group: 'radiator' } },
  ],
  // The release's whole finish library: a vehicle site or an item's label may name any entry. Each is the model
  // material its glTF names, because a surface such as a sheen is in the material and not in the glTF.
  finishes: [
    local extras = finishes[id].extras;
    local surface = surfaces[extras.materialId];
    surface { id: id, colour: [surface.colour[axis] * extras.colourMultiplier[axis] for axis in [0, 1, 2]] }
    for id in std.objectFields(finishes)
  ],
  vehicleBlueprints: [
    { id: 'hatchback', name: 'Hatchback', fittings: hatchback },
    { id: 'pickup', name: 'Pickup', fittings: pickup },
    { id: 'box_van', name: 'Box van', fittings: boxVan },
    { id: 'hoist', name: 'Crane truck', fittings: linked(hoist, rearDriven), emptySites: hoistPlatePlaces },
    { id: 'police_car', name: 'Police car', fittings: policeCar },
    { id: 'taxi', name: 'Taxi', fittings: taxi },
    { id: 'muscle_car', name: 'Muscle car', fittings: muscleCar },
    { id: 'light_tactical_vehicle', name: 'Light tactical vehicle', fittings: lightTacticalVehicle },
    { id: 'cv9040', name: 'Tracked fighting vehicle', fittings: fightingVehicle },
    { id: 'classic_4x4', name: '4×4', fittings: classic4x4 },
    { id: 'saloon', name: 'Saloon', fittings: saloon },
    { id: 'cab_over_field_car', name: 'Cab-over 4×4', fittings: cabOverFieldCar },
  ],
}))
