// Street wrecks are whole vehicles (`packages/mods/skelly.ground-vehicles/vehicles.jsonnet`): each template parks one,
// and its state draws the parts it lacks and its wear by the world seed, so like cars are not alike.
local decals = import 'decals.libsonnet';

// The cars the streets hold. `room` is the box in blocks a car parks in facing east, its length along the street,
// which its template's mark must fill; `weight` is how often the street draws it.
local cars = [
  { blueprint: 'police_car', room: [5, 4, 10], weight: 6 },
  { blueprint: 'taxi', room: [5, 4, 10], weight: 6 },
  { blueprint: 'muscle_car', room: [5, 3, 10], weight: 6 },
  { blueprint: 'hatchback', room: [5, 3, 9], weight: 6 },
  { blueprint: 'saloon', room: [5, 3, 10], weight: 3 },
  { blueprint: 'light_tactical_vehicle', room: [5, 5, 10], weight: 5, state: 'army' },
  { blueprint: 'hoist', room: [4, 5, 12], weight: 2 },
];
local templateId(car) = 'gauntlet_street_car_' + car.blueprint;
{
  templates: [{
    id: templateId(car),
    size: [car.room[0], car.room[1] + 1, car.room[2]],
    lootContext: { usage: [], tier: 'Tier1' },
    decals: [decals.scorch([3.6, 1, 3])],
    palette: {
      '=': { ground: true },
      W: { vehicle: { blueprint: car.blueprint, facing: 'e', state: std.get(car, 'state', 'roadside') } },
    },
    layers: [
      [std.repeat('=', car.room[0]) for x in std.range(1, car.room[2])],
    ] + [
      [std.repeat('W', car.room[0]) for x in std.range(1, car.room[2])]
      for y in std.range(1, car.room[1])
    ],
  } for car in cars],
  mapPools: [{
    id: 'gauntlet_street_cars',
    choices: [{ ref: { kind: 'template', id: templateId(car) }, weight: car.weight } for car in cars],
  }],
}
