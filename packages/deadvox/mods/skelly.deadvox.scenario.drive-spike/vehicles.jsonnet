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
// so the twin's mass, silhouette and bars are the 4x4's, plus the two rear struts' own weight, and the pair differs only
// in what couples an axle's wheels.
//
// The bogie twin of the cargo truck hangs its two rear axles from a tandem bogie, whose walking beams share the load
// between them about a trunnion midway between the axles, where the truck's own axles each hang on their own springs.
// The bogie is a prop shaft's model laid along the truck between the axles, so the twin weighs one shaft more.
local groundVehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet';
local militaryTruck = import 'packages/mods/skelly.ground-vehicles/military-truck.jsonnet';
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
  fittings: blueprint.fittings + [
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

// A 4x4 on independent supports. The front struts carry both steering and drive as they did on the beam; the rear
// wheels gain the struts the front has, without its steering. Each strut takes its drive from the shaft its beam took,
// geared as the beam was, so the twin's drive reaches the road as the 4x4's does.
local beam = itemOf('beam_axle_light');
local crossmember = beam + {
  id: 'crossmember_light',
  name: 'Crossmember',
  vehicle+: { capabilities: ['structure'], suspension:: null, finalDrive:: null },
};
local twinFrontStrut = itemOf('front_strut') + {
  id: 'twin_front_strut',
  name: 'Front strut, beam gearing',
  vehicle+: { finalDrive: beam.vehicle.finalDrive },
};
local rearStrut = twinFrontStrut + {
  id: 'rear_strut',
  name: 'Rear strut',
  vehicle+: { capabilities: [capability for capability in twinFrontStrut.vehicle.capabilities if capability != 'steered'] },
};
local fittingOf(id) = [fitting for fitting in classic4x4.fittings if fitting.id == id][0];
local rearStrutFor(side) = fittingOf('front_strut_' + side) + {
  id: 'rear_strut_' + side,
  part: 'rear_strut',
  at: [fittingOf('front_strut_' + side).at[0], fittingOf('front_strut_' + side).at[1], fittingOf('rear_wheel_' + side).at[2]],
  supportedBy: ['rear_axle'],
  drive: { from: 'prop_shaft' },
};
local independent = classic4x4 + {
  id: 'classic_4x4_independent',
  name: '4×4, independent suspension',
  fittings: [
    if fitting.id == 'front_axle' || fitting.id == 'rear_axle' then std.objectRemoveKey(fitting, 'drive') + { part: 'crossmember_light' }
    else if std.startsWith(fitting.id, 'front_strut_') then fitting + { part: twinFrontStrut.id, drive: { from: 'front_prop_shaft' } }
    else if std.startsWith(fitting.id, 'rear_wheel_') then fitting + { supportedBy: ['rear_strut_' + std.split(fitting.id, '_')[2]] }
    else fitting
    for fitting in classic4x4.fittings
  ] + [rearStrutFor('near'), rearStrutFor('far')],
};

// A cargo truck whose rear axles rest on a tandem bogie instead of the chassis.
local bogie = itemOf('prop_shaft_short') + {
  id: 'tandem_bogie',
  name: 'Tandem bogie',
  vehicle+: {
    capabilities: ['structure'],
    suspension: { kind: 'bogie', articulationMetres: 0.5, pivot: [0, 0, 0] },
  },
};
local cargoTruck = blueprintOf('military_cargo_truck');
local truckFittingOf(id) = [fitting for fitting in cargoTruck.fittings if fitting.id == id][0];
local tandem = ['rear_axle_0', 'rear_axle_1'];
local bogieTruck = cargoTruck + {
  id: 'military_cargo_truck_bogie',
  name: 'Military cargo truck, tandem bogie',
  fittings: [
    if std.member(tandem, fitting.id) then fitting + { supportedBy: ['bogie'] } else fitting
    for fitting in cargoTruck.fittings
  ] + [{
    id: 'bogie',
    part: 'tandem_bogie',
    // The trunnion stands at the wheels' hub height, midway between the two axles.
    at: [0, truckFittingOf('middle_wheel_near').at[1], (truckFittingOf(tandem[0]).at[2] + truckFittingOf(tandem[1]).at[2]) / 2],
    supportedBy: ['chassis'],
  }],
};

local ballastFront = carrying('hatchback_ballast_front', 'Hatchback, ballast forward', [0, 0.3, 1]);
local ballastAft = carrying('hatchback_ballast_aft', 'Hatchback, ballast aft', [0, 0.5, -1.5]);
// Where each build carries a load, by the first weight's front-most place. Each is a place the build leaves empty: the
// cars carry theirs on the roof as a top-heavy stress case, because both twins of the ballast pair must carry the same
// load in the same place and the aft twin's boot is taken; the light tactical vehicle and the truck carry theirs on the
// bed floor, the tracked build in its hull, and the cab-over 4x4 on its rear compartment floor, in the aisle between the
// crew seats from just inside the rear door to the engine cover.
local roofLoad = { at: [0, 1.95, 0.1], columns: 2, rows: 2, on: 'shell' };
local hatchbackRoofLoad = roofLoad + { at: [0, 1.45, 0.1] };
local portalLoad = { at: [0, 0.95, -1.99], columns: 3, rows: 1, on: 'bed_floor' };
local bedLoad = { at: [0, 1.5, -0.2], columns: 4, rows: 4, on: 'bed_floor' };
local hullLoad = { at: [0, 1.05, -0.7], columns: 3, rows: 3, on: 'belly' };
local rearLoad = { at: [0, cabOver.rearFloor, cabOver.coverBack - weightAlong / 2], columns: 1, rows: 2, on: 'hull' };
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [ballast, crossmember, twinFrontStrut, rearStrut, bogie],
  vehicleBlueprints: [
    ballastFront,
    ballastAft,
    independent,
    bogieTruck,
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
