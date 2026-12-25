// Holdout's home compound: the shelter plot with the power plant's hall beside it, one building, so the start
// ask places them together and the plant's grid is the home's; see `packages/deadvox/docs/holdout.md`, "Home compound".
// The hall is half turned, so its door, drawn on the south, faces north beside the plot's yard path, and its steel
// beams keep running along x, the one axis their blocks bear on. A floodlight stands in the open beside the hall's
// door, facing away from the hall.
local plot = import 'holdout-house.libsonnet';
local plant = import 'holdout-plant.libsonnet';
local gap = 2;
local plantAt = [plot.size[0] + gap, 0, 18];
local floodlightAt = [plantAt[0], 0, plantAt[2] - 4];
local yardToolsAt = [plantAt[0] + 3, 0, plantAt[2] - 4];
local slot(id, at, turn, size, ref) = { id: id, at: at, size: size, turn: turn, choices: [{ ref: ref, weight: 1 }] };
{
  id: 'holdout_home',
  lootContext: plot.lootContext,
  eligibility: plot.eligibility,
  size: [plantAt[0] + plant.plant.size[0], plot.size[1], plot.size[2]],
  slots: [
    slot('plot', [0, 0, 0], 0, plot.size, { kind: 'assembly', id: plot.id }),
    slot('plant', plantAt, 2, plant.plant.size, { kind: 'assembly', id: plant.plant.id }),
    slot('yard_tools', yardToolsAt, 0, plant.yardToolsPad.size, { kind: 'piece', id: plant.yardToolsPad.id }),
    slot('floodlight', floodlightAt, 0, plant.floodlightPad.size, { kind: 'piece', id: plant.floodlightPad.id }),
  ],
  joins: [],
  anchors: {},
  ports: [],
  access: plot.access,
}
