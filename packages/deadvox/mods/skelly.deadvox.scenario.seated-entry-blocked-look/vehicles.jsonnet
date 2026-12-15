// A hatchback with something stowed across its driver's doorway: a rack, hung beside the door with a crowbar on it, and
// the crowbar's body lies across the whole doorway. The rack is a fitting of its own, not part of the door, so it stays
// where it hangs when the door swings open; only the crowbar can be taken out, and then the way in is clear. The
// models are copies of the crowbar's: the rack drops its seat for a slot, and the kit gains the one box that makes a
// stowed crowbar block, since a shipped hand tool bakes no collision of its own.
local groundVehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet';
local handTools = import 'packages/mods/skelly.hand-tools/hand-tools-items.json';
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local crowbarModel = import 'packages/skelly-assets/built/skelly.hand-tools/things/crowbar.model.json';
local hatchback = [blueprint for blueprint in groundVehicles.vehicleBlueprints if blueprint.id == 'hatchback'][0];
local itemOf(items, id) = [item for item in items if item.id == id][0];
local seat = crowbarModel.stowage.seats[0];

// The kit's box reaches from its seat along the way it hangs, a metre and a fifth, and a fifth of a metre either side.
local reach = 1.2;
local margin = 0.2;
local seatAt = seat.frame.position;
local seatTip = [seatAt[axis] - seat.frame.normal[axis] * reach for axis in [0, 1, 2]];
local kitBox = {
  min: [std.min(seatAt[axis], seatTip[axis]) - margin for axis in [0, 1, 2]],
  max: [std.max(seatAt[axis], seatTip[axis]) + margin for axis in [0, 1, 2]],
};

local hook = {
  id: 'look_hook',
  accepts: [seat.standard],
  envelope: { min: [0, -1, -1], max: [1, 1, 1] },
  frame: { position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0] },
};
// A vehicle part has baked collision, so the rack is a peg the width of a hand where it hangs.
local peg = { min: [-0.025, -0.025, -0.025], max: [0.025, 0.025, 0.025] };
local rackModel = std.objectRemoveKey(crowbarModel, 'stowage') + {
  id: 'look_rack_model',
  parts: { [name]: crowbarModel.parts[name] + { collision: [peg] } for name in std.objectFields(crowbarModel.parts) },
  stowage: { slots: [hook] },
};
local kitModel = crowbarModel + {
  id: 'look_kit_model',
  parts: { [name]: crowbarModel.parts[name] + { collision: [kitBox] } for name in std.objectFields(crowbarModel.parts) },
};

local rack = itemOf(groundVehicles.items, 'hatchback_tail_lamp') + {
  id: 'look_rack',
  name: 'Look rack',
  model: rackModel.id,
  container: vehicles.stowageContainer(rackModel),
};
local kit = itemOf(handTools.items, 'crowbar') + { id: 'look_kit', name: 'Look crowbar', model: kitModel.id };

// The rack hangs so that the crowbar lies across the doorway of the near front door, a metre and more along the car.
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
