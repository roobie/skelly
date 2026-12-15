// A hatchback with something stowed across its driver's doorway: a rack, hung beside the door with a kit on it, and
// the kit's body lies across the whole doorway. The rack is a fitting of its own, not part of the door, so it stays
// where it hangs when the door swings open; only the kit can be taken out, and then the way in is clear. Both models
// are the project's stand-in sewing kit: the rack gains a slot and a peg of collision, and the kit the one long box that
// makes a stowed kit block, since no shipped hand tool bakes collision of its own.
local groundVehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet';
local handTools = import 'packages/mods/skelly.hand-tools/hand-tools-items.json';
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local hatchback = [blueprint for blueprint in groundVehicles.vehicleBlueprints if blueprint.id == 'hatchback'][0];
local itemOf(items, id) = [item for item in items if item.id == id][0];
local standIn = {
  file: 'assets/models/sewing_kit.glb',
  drawnBounds: { min: [-0.045, 0.0005, -0.03], max: [0.045, 0.0525, 0.034] },
  itemPresentation: { materials: ['polymer', 'cloth', 'metal', 'polymer'], supply: { kind: 'none' }, wear: 'core' },
};

// The kit hangs by a seat on its own end, and its box reaches from there a metre and a fifth along the way it hangs,
// a fifth of a metre either side.
local seat = { standard: 'hung-tool', frame: { position: [0, -0.144, 0.244], normal: [0, -1, 0], up: [0, 0, 1] } };
local reach = 1.2;
local margin = 0.2;
local seatTip = [seat.frame.position[axis] - seat.frame.normal[axis] * reach for axis in [0, 1, 2]];
local kitBox = {
  min: [std.min(seat.frame.position[axis], seatTip[axis]) - margin for axis in [0, 1, 2]],
  max: [std.max(seat.frame.position[axis], seatTip[axis]) + margin for axis in [0, 1, 2]],
};
local peg = { min: [-0.025, -0.025, -0.025], max: [0.025, 0.025, 0.025] };

local hook = {
  id: 'look_hook',
  accepts: [seat.standard],
  envelope: { min: [0, -1, -1], max: [1, 1, 1] },
  frame: { position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0] },
};
local partOf(box) = { kit: { node: 'sewing_kit', massKg: 0.22, centreOfMass: [0, 0, 0], collision: [box] } };
local rackModel = standIn + { id: 'look_rack_model', parts: partOf(peg), stowage: { slots: [hook] } };
local kitModel = standIn + { id: 'look_kit_model', parts: partOf(kitBox), stowage: { seats: [seat] } };

local rack = itemOf(groundVehicles.items, 'hatchback_tail_lamp') + {
  id: 'look_rack',
  name: 'Look rack',
  model: rackModel.id,
  container: vehicles.stowageContainer(rackModel),
};
// An assembly's weight is its parts', so the item gives none.
local kit = std.objectRemoveKey(itemOf(handTools.items, 'sewing_kit'), 'weight') + { id: 'look_kit', name: 'Look kit', model: kitModel.id };

// The rack hangs so that the kit lies across the doorway of the near front door, a metre and more along the car.
local blocked = hatchback + {
  id: 'hatchback_doorway_kit',
  name: 'Hatchback, kit across its doorway',
  fittings: hatchback.fittings + [
    { id: 'look_rack', part: rack.id, at: [-0.84, 0.65, -0.4], supportedBy: ['shell'], stowed: { [hook.id]: kit.id } },
  ],
};

(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  models: [rackModel, kitModel],
  items: [rack, kit],
  vehicleBlueprints: [blocked],
})
