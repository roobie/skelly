// A saloon with something stowed across its driver's doorway: a rack, hung beside the door with a kit on it, and
// the kit's body lies across the whole doorway. The rack is a fitting of its own, not part of the door, so it stays
// where it hangs when the door swings open; only the kit can be taken out, and then the way in is clear. Both models
// are the project's stand-in sewing kit: the rack gains a slot and a peg of collision, and the kit the one long box that
// makes a stowed kit block, since no shipped hand tool bakes collision of its own.
local groundVehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet';
local handTools = import 'packages/mods/skelly.hand-tools/hand-tools-items.json';
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local saloon = [blueprint for blueprint in groundVehicles.vehicleBlueprints if blueprint.id == 'saloon'][0];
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
// A stand-in bakes no convex pieces, and a part is solid only by its pieces, so each box is given as one too.
local pieceOf(box) = {
  local at(x, y, z) = [box[x][0], box[y][1], box[z][2]],
  vertices: [at(x, y, z) for z in ['min', 'max'] for y in ['min', 'max'] for x in ['min', 'max']],
  faces: [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]],
};
local partOf(box) = {
  kit: { node: 'sewing_kit', massKg: 0.22, centreOfMass: [0, 0, 0], collision: [box], collisionPieces: [pieceOf(box)] },
};
// The rack is a vehicle part, so its model chooses a wear recipe for each material.
local rackModel = standIn + {
  id: 'look_rack_model',
  parts: partOf(peg),
  stowage: { slots: [hook] },
  itemPresentation+: { recipes: ['plastic', 'cloth', 'bare', 'plastic'] },
};
local kitModel = standIn + { id: 'look_kit_model', parts: partOf(kitBox), stowage: { seats: [seat] } };

local rack = itemOf(groundVehicles.items, 'saloon_tail_lamp') + {
  id: 'look_rack',
  name: 'Look rack',
  model: rackModel.id,
  container: vehicles.stowageContainer(rackModel),
};
// An assembly's weight is its parts', so the item gives none.
local kit = std.objectRemoveKey(itemOf(handTools.items, 'sewing_kit'), 'weight') + { id: 'look_kit', name: 'Look kit', model: kitModel.id };

// The rack hangs so that the kit lies across the doorway of the driver's door, a metre and more along the car.
local blocked = saloon + {
  id: 'saloon_doorway_kit',
  name: 'Saloon, kit across its doorway',
  fittings: saloon.fittings + [
    { id: 'look_rack', part: rack.id, at: [0.875, 0.65, -0.4], supportedBy: ['shell'], stowed: { [hook.id]: kit.id } },
  ],
};

(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  models: [rackModel, kitModel],
  items: [rack, kit],
  vehicleBlueprints: [blocked],
})
