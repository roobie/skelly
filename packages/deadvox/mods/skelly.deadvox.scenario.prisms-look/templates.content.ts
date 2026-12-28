// What the drive is steered by: the walls of the narrow opening, a low kerb, a wall to stop close to and a marker of its
// own colour at each arm of the junction. Each is one material above its bottom layer, which takes the place of the top
// ground block it stands on: a layout levels the ground under a building to that building's own floor.
const block = (id: string, floor: string, material: string, [x, y, z]: readonly [number, number, number]) => ({
  id: `prisms_look_${id}`,
  lootContext: { usage: [], tier: 'Tier1' },
  size: [x, y + 1, z],
  palette: { f: floor, c: material },
  layers: Array.from({ length: y + 1 }, (_, layer) =>
    Array.from({ length: z }, () => (layer === 0 ? 'f' : 'c').repeat(x)),
  ),
});

export default {
  templates: [
    // A painted strip across the lane: a bottom layer alone. Paving would lie under the lane's own surface.
    {
      id: 'prisms_look_mark',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [1, 1, 16],
      palette: { f: 'hazard_yellow' },
      layers: [Array.from({ length: 16 }, () => 'f')],
    },
    block('gatepost', 'asphalt', 'concrete', [2, 3, 4]),
    block('kerb', 'asphalt', 'concrete', [6, 1, 2]),
    block('wall', 'grass', 'brick', [16, 4, 2]),
    block('near_arm', 'grass', 'siding_red', [2, 5, 2]),
    block('far_arm', 'grass', 'hazard_yellow', [2, 5, 2]),
    block('left_arm', 'grass', 'sandbag', [4, 2, 4]),
    block('right_arm', 'grass', 'siding_blue', [2, 5, 2]),
  ],
};
