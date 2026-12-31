// A mass-placement pair: the hatchback carrying one ballast weight low in the engine bay, and the same car carrying it
// in the boot. Same parts, so the same total mass, and the weight moves by about a third of the car's length with
// nothing tuned to the difference. The weight is a spare truck gearbox's model: compact and heavy enough to shift the
// centre of mass noticeably between two places that fit its box. Its part has no capability, so it cannot join the
// drive however a build links its parts, and it reuses the ground-vehicles model, so this pack declares no model of its
// own.
//
// Every build the pad stands on also has a loaded twin that carries a block of the same weights in a place it leaves
// empty, so no load cuts into another fitting. The handling probes then weigh each build empty and laden by blueprint,
// and no probe invents a mass.
//
// The independent twin of the classic 4x4 has the same wheels in the same places, but no wheel rests on a beam: each
// rests on a strut of its own. The beams stay as crossmembers that carry the struts and keep the axle's anti-roll bar,
// so the twin's mass, silhouette and bars are the 4x4's, plus the four struts' own weight, and the pair differs only in
// what couples an axle's wheels.
local groundVehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet';
local militaryTruck = import 'packages/mods/skelly.ground-vehicles/military-truck.jsonnet';
local vehicleParts = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local cabOver = import 'packages/skelly-assets/models/vehicles/cab_over_field_car.spec.libsonnet';
local blueprintOf(id) = [blueprint for blueprint in groundVehicles.vehicleBlueprints + militaryTruck.vehicleBlueprints if blueprint.id == id][0];
local itemOf(id) = [item for item in groundVehicles.items if item.id == id][0];
local hatchback = blueprintOf('hatchback');
local classic4x4 = blueprintOf('classic_4x4');
local gearbox = itemOf('gearbox_truck');
local ballast = std.objectRemoveKey(gearbox, 'vehicle') + {
  id: 'ballast_weight',
  name: 'Ballast weight',
  vehicle: std.objectRemoveKey(gearbox.vehicle, 'gearbox') + { capabilities: [] },
};
// The model's origin is the centre of its base, so a fitting's place is where the box's base should stand.
local carrying(id, name, at) = hatchback + {
  id: id,
  name: name,
  fittings: hatchback.fittings + [{ id: 'ballast', part: ballast.id, at: at, supportedBy: ['shell'] }],
};

// A weight is 110 kg and stands 0.44 m across and 0.75 m along the vehicle; a load is a grid of them.
local weightAcross = 0.5;
local weightAlong = 0.8;
local loaded(blueprint, load) = blueprint + {
  id: blueprint.id + '_loaded',
  name: blueprint.name + ', loaded',
  // The weights take the floor a factory cargo space reserves.
  fittings: [fitting for fitting in blueprint.fittings if fitting.part != 'cargo_space'] + [
    {
      id: 'load_%d_%d' % [column, row],
      part: ballast.id,
      at: [
        load.at[0] + (column - (load.columns - 1) / 2) * weightAcross,
        load.at[1],
        load.at[2] - row * weightAlong,
      ],
      supportedBy: [load.on],
    }
    for column in std.range(0, load.columns - 1)
    for row in std.range(0, load.rows - 1)
  ],
};

// A 4x4 on independent supports. Each wheel gains a strut of its own, standing just inboard of it on the beam it rested
// on; a front strut carries the steering its beam had. Each strut takes its drive from the shaft its beam took, geared
// as the beam was, so the twin's drive reaches the road as the 4x4's does. Each beam's brake moves to its two struts,
// half each, so the twin stops and holds as the 4x4 does.
local fittingOf(id) = [fitting for fitting in classic4x4.fittings if fitting.id == id][0];
// A crossmember is the end's axle for work, and names the places of the struts it carries. It and the struts are
// look-alikes of the parts they copy with other outputs, so each has a mount of its own.
local crossmemberOf(axle) =
  local beam = itemOf(fittingOf(axle).part);
  local end = std.split(axle, '_')[0];
  beam + {
    id: beam.id + '_crossmember',
    name: beam.name + ' crossmember',
    vehicle+: {
      mount: 'twin_%s_crossmember' % end,
      capabilities: ['structure', 'axle'],
      sites+: { [end + '_strut']: { near: 'Near %s strut' % end, far: 'Far %s strut' % end } },
      suspension:: null,
      finalDrive:: null,
      brake:: null,
      steeringNeeds:: null,
    },
  };
local strutFor(axle, id, name) =
  local beam = itemOf(fittingOf(axle).part);
  itemOf('front_strut') + {
    id: id,
    name: name,
    vehicle+: {
      mount: 'twin_%s_strut' % std.split(axle, '_')[0],
      capabilities: [capability for capability in beam.vehicle.capabilities if capability == 'steered'] + ['structure', 'strut'],
      finalDrive: beam.vehicle.finalDrive,
      // Half the beam's torque each, held by the same brake gear.
      brake: { [key]: beam.vehicle.brake[key] / 2 for key in std.objectFields(beam.vehicle.brake) if key != 'needs' }
             + { needs: beam.vehicle.brake.needs },
      // A steered beam's gear stays on what is now its crossmember.
      [if std.objectHas(beam.vehicle, 'steeringNeeds') then 'steeringNeeds']: [
        need { provider: crossmemberOf(axle).id }
        for need in beam.vehicle.steeringNeeds
      ],
      // The beam's spring, not the road car's the strut is copied from, so the pair differs only in its coupling.
      springCyclesPerSimSecond:: null,
    },
  };
local struts = [
  strutFor('front_axle', 'twin_front_strut', 'Front strut, beam gearing'),
  // A strut's wheel site is the front strut's by default.
  strutFor('rear_axle', 'rear_strut', 'Rear strut') + { vehicle+: { sites: { wheel: { near: 'Near rear wheel', far: 'Far rear wheel' } } } },
];
local strutBeside(wheel) =
  local at = fittingOf(wheel).at;
  local end = std.split(wheel, '_')[0];
  {
    id: end + '_strut_' + std.split(wheel, '_')[2],
    part: struts[if end == 'front' then 0 else 1].id,
    at: [at[0] - std.sign(at[0]) * 0.05, at[1], at[2]],
    supportedBy: [end + '_axle'],
    finish: fittingOf(wheel).finish,
    drive: { from: fittingOf(end + '_axle').drive.from },
  } + (if std.objectHas(fittingOf(wheel), 'mirror') then { mirror: true } else {});
local wheels = ['front_wheel_near', 'front_wheel_far', 'rear_wheel_near', 'rear_wheel_far'];
// The places a beam named are its crossmember's.
local crossmemberIds = {
  [fittingOf(axle).part]: crossmemberOf(axle).id
  for axle in ['front_axle', 'rear_axle']
};
local onCrossmember(fitting) =
  if std.objectHas(fitting, 'site') && std.objectHas(crossmemberIds, fitting.site.provider)
  then fitting + { site+: { provider: crossmemberIds[fitting.site.provider] } }
  else fitting;
local independentWork = {
  [end + '_axle']: vehicleParts.kindWork('axle', 'twin_%s_crossmember' % end, 'classic_4x4_chassis', end + '_axle')
  for end in ['front', 'rear']
} + {
  [end + '_strut']: vehicleParts.kindWork('strut', 'twin_%s_strut' % end, crossmemberOf(end + '_axle').id, end + '_strut')
  for end in ['front', 'rear']
};
local independent = classic4x4 + {
  id: 'classic_4x4_independent',
  name: '4×4, independent suspension',
  fittings: vehicleParts.worked([
    if fitting.id == 'front_axle' || fitting.id == 'rear_axle' then std.objectRemoveKey(fitting, 'drive') + { part: crossmemberOf(fitting.id).id }
    // Each wheel now rests on its strut, which therefore names its site.
    else if std.member(wheels, fitting.id) then
      fitting + { supportedBy: [strutBeside(fitting.id).id], site+: { provider: strutBeside(fitting.id).part } }
    else onCrossmember(fitting)
    for fitting in classic4x4.fittings
  ] + [strutBeside(wheel) for wheel in wheels], independentWork),
};

local cargoTruck = blueprintOf('military_cargo_truck');
local bogieTruck = blueprintOf('military_cargo_truck_bogie');

// The weight fills the engine bay from floor to bonnet, so it cuts into the engine block and into nothing else.
local ballastFront = carrying('hatchback_ballast_front', 'Hatchback, ballast forward', [0, 0.35, 1.2]);
local ballastAft = carrying('hatchback_ballast_aft', 'Hatchback, ballast aft', [0, 0.5, -1.5]);
// Where each build carries a load, by the first weight's front-most place. Each is a place the build leaves empty: the
// cars carry theirs on the roof as a top-heavy stress case, because both twins of the ballast pair must carry the same
// load in the same place and the aft twin's boot is taken; the light tactical vehicle and the truck carry theirs on the
// bed floor, the tracked build in its hull, and the cab-over 4×4 on its rear compartment floor, in the aisle between the
// crew seats from just inside the rear door to the engine cover.
local roofLoad = { at: [0, 1.95, 0.1], columns: 2, rows: 2, on: 'shell' };
local hatchbackRoofLoad = roofLoad + { at: [0, 1.45, 0.1] };
local portalLoad = { at: [0, 0.95, -1.99], columns: 3, rows: 1, on: 'bed_floor' };
local bedLoad = { at: [0, 1.5, -0.2], columns: 4, rows: 4, on: 'bed_floor' };
local hullLoad = { at: [0, 1.05, -0.7], columns: 3, rows: 3, on: 'belly' };
local rearLoad = { at: [0, cabOver.rearFloor, cabOver.coverBack - weightAlong / 2], columns: 1, rows: 2, on: 'hull' };
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  vehicleMounts: [
    { id: 'twin_%s_crossmember' % end, name: '%s crossmember mount' % end, capability: 'axle' }
    for end in ['front', 'rear']
  ] + [
    { id: 'twin_%s_strut' % end, name: '%s strut mount' % end, capability: 'strut' }
    for end in ['front', 'rear']
  ],
  items: [ballast, crossmemberOf('front_axle'), crossmemberOf('rear_axle')] + struts,
  vehicleBlueprints: [
    ballastFront,
    ballastAft,
    independent,
    loaded(ballastFront, hatchbackRoofLoad),
    loaded(ballastAft, hatchbackRoofLoad),
    loaded(classic4x4, roofLoad),
    loaded(independent, roofLoad),
    loaded(blueprintOf('light_tactical_vehicle'), portalLoad),
    loaded(cargoTruck, bedLoad),
    loaded(bogieTruck, bedLoad),
    loaded(blueprintOf('cv9040'), hullLoad),
    loaded(blueprintOf('cab_over_field_car'), rearLoad),
  ],
})
