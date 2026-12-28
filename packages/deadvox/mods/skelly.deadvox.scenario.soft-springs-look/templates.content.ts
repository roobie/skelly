// The two rough patches of each lane, stamped on the lane's surface: the bottom layer is that surface, with the holes
// cut out of it, and the top one the steps above it. All dirt, so the ramps surface eases every half-metre step. Rows run
// across the lane and characters along it, away from the parked car.
const patch = (id: string, size: readonly [number, number, number], layers: readonly (readonly string[])[]) => ({
  id,
  lootContext: { usage: [], tier: 'Tier1' },
  size,
  palette: { '.': 'air', d: 'dirt' },
  layers,
});

export default {
  templates: [
    // Shallow: a hole under the right wheels, then a step under the right and middle beside a hole on the left.
    patch(
      'soft_springs_look_shallow',
      [8, 2, 12],
      [
        [
          'dddd....',
          'dddd....',
          'dddd....',
          'dddd....',
          'dddddddd',
          'dddddddd',
          'dddddddd',
          'dddddddd',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
        ],
        [
          '........',
          '........',
          '........',
          '........',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
          '....dddd',
        ],
      ],
    ),
    // Deeper: the same kind of ground, twice as long.
    patch(
      'soft_springs_look_deep',
      [16, 2, 12],
      [
        [
          '.....ddddddddddd',
          '.....ddddddddddd',
          'dddddddddddddddd',
          'dddddddddddddddd',
          'dddddddddddddddd',
          'dddddddddddddddd',
          'dddddddddddddddd',
          'ddddd.....dddddd',
          'ddddd.....dddddd',
          'ddddd.....dddddd',
          'ddddd.....dddddd',
          'ddddd.....dddddd',
        ],
        [
          '..........ddddd.',
          '..........ddddd.',
          '.....ddddd......',
          '.....ddddd......',
          '.....ddddd......',
          '.....ddddd......',
          '.....ddddd......',
          'ddddd..........d',
          'ddddd..........d',
          'ddddd..........d',
          'ddddd..........d',
          'ddddd..........d',
        ],
      ],
    ),
  ],
};
