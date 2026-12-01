// A mass-placement pair: the hatchback carrying one ballast weight low in the engine bay, and the same car carrying it
// in the boot. Same parts, so the same total mass, and the weight moves by about a third of the car's length with
// nothing tuned to the difference. The weight is a tractor's front weight, about an eighth of the hatchback's own mass,
// the least that moves the centre of mass by a third of a metre between two places that fit its box. Both places are
// ones the shell leaves empty, so the weight cuts into no other fitting.
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local hatchback = [blueprint for blueprint in (import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet').vehicleBlueprints if blueprint.id == 'hatchback'][0];
local weight = import 'packages/skelly-assets/built/skelly.ground-vehicles/things/tractor_front_weight.model.json';
// The model's box sits where the tractor's nose does, so a fitting's place is where the box's centre and base should
// be less that offset.
local modelCentre = [0, 0.5625, 2];
local ballastAt(x, baseY, z) = [x - modelCentre[0], baseY - modelCentre[1], z - modelCentre[2]];
local carrying(id, name, at) = hatchback + {
  id: id,
  name: name,
  fittings: hatchback.fittings + [{ id: 'ballast', part: weight.id, at: at, supportedBy: ['shell'] }],
};
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  models: [weight],
  items: [vehicles.part(weight.id, 'Ballast weight', [4, 3], [], 'A cast iron block bolted down to hold weight where it is wanted.')],
  vehicleBlueprints: [
    carrying('hatchback_ballast_front', 'Hatchback, ballast forward', ballastAt(0, 0.3, 1)),
    carrying('hatchback_ballast_aft', 'Hatchback, ballast aft', ballastAt(0, 0.5, -1.5)),
  ],
})
