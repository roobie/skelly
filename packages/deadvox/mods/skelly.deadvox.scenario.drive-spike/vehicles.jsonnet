// A mass-placement pair: the hatchback carrying one ballast weight low in the engine bay, and the same car carrying it
// in the boot. Same parts, so the same total mass, and the weight moves by about a third of the car's length with
// nothing tuned to the difference. The weight is a spare truck gearbox: compact, about an eighth of the hatchback's own
// mass, the least that moves the centre of mass by a third of a metre between two places that fit its box. It is a part
// the ground-vehicles pack already declares and the hatchback does not use, so this pack declares no model of its own.
// Both places are ones the shell leaves empty, so the weight cuts into no other fitting.
local hatchback = [blueprint for blueprint in (import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet').vehicleBlueprints if blueprint.id == 'hatchback'][0];
// The model's origin is the centre of its base, so a fitting's place is where the box's base should stand.
local carrying(id, name, at) = hatchback + {
  id: id,
  name: name,
  fittings: hatchback.fittings + [{ id: 'ballast', part: 'gearbox_truck', at: at, supportedBy: ['shell'] }],
};
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  vehicleBlueprints: [
    carrying('hatchback_ballast_front', 'Hatchback, ballast forward', [0, 0.3, 1]),
    carrying('hatchback_ballast_aft', 'Hatchback, ballast aft', [0, 0.5, -1.5]),
  ],
})
