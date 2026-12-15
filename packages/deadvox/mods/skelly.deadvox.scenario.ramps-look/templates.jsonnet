// The ramp features. Layer 0 is the ground's surface, except under the pit and crater, whose layer 0 is two below it;
// each layer is one block, rows run along z and characters along x. Slopes reach several blocks past a rise, so the
// open ground around each feature is where they show.
local template(id, layers) = {
  id: id,
  lootContext: { usage: [], tier: 'Tier1' },
  size: [std.length(layers[0][0]), std.length(layers), std.length(layers[0])],
  palette: { '.': 'air', g: 'grass', d: 'dirt', s: 'sand', a: 'asphalt', k: 'concrete' },
  layers: layers,
};
{
  templates: [
    // Grass treads one block apart, each six blocks deep, so neighbouring rises' slopes meet on every tread.
    template('ramps_look_terrace', [
      ['gggggggggggggggggggggggg' for _ in std.range(1, 8)],
      ['gggggggggggggggggggggggg' for _ in std.range(1, 8)],
      ['......gggggggggggggggggg' for _ in std.range(1, 8)],
      ['............gggggggggggg' for _ in std.range(1, 8)],
      ['..................gggggg' for _ in std.range(1, 8)],
    ]),
    // A sand mound two blocks high on a sand patch wide enough to carry the whole cone.
    template('ramps_look_dune', [
      ['sssssssssssss' for _ in std.range(1, 13)],
      [
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
        '.....sss.....',
        '.....sss.....',
        '.....sss.....',
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
      ],
      [
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
        '......s......',
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
        '.............',
      ],
    ]),
    // An asphalt lane with a grass verge one block above it: asphalt carries no slope, so the verge stays a kerb.
    template('ramps_look_verge', [
      ['aaaaaaaaaaaaaaaa' for _ in std.range(1, 8)] + ['gggggggggggggggg' for _ in std.range(1, 8)],
      ['................' for _ in std.range(1, 8)] + ['gggggggggggggggg' for _ in std.range(1, 8)],
    ]),
    // Concrete forms no slope, so the plinth keeps its square edges on the grass.
    template('ramps_look_plinth', [
      ['kkkk' for _ in std.range(1, 4)],
      ['kkkk' for _ in std.range(1, 4)],
    ]),
    // One bank, sand along one half and grass along the other, on grass: the slope's colour follows the bank.
    template('ramps_look_bank', [
      ['gggggggggggggggg' for _ in std.range(1, 4)],
      ['ssssssssgggggggg' for _ in std.range(1, 4)],
    ]),
    // A square pit one block deep, and a crater two deep at its centre and one deep round it.
    template('ramps_look_hollows', [
      ['dddddddddddddddddddddd' for _ in std.range(1, 9)],
      [
        'dddddddddddddddddddddd',
        'dddddddddddddddddddddd',
        'dddddddddddddddddddddd',
        'dddddddddddddd...ddddd',
        'dddddddddddddd...ddddd',
        'dddddddddddddd...ddddd',
        'dddddddddddddddddddddd',
        'dddddddddddddddddddddd',
        'dddddddddddddddddddddd',
      ],
      [
        'gggggggggggggggggggggg',
        'gggggggggggg.......ggg',
        'gggggggggggg.......ggg',
        'gg...ggggggg.......ggg',
        'gg...ggggggg.......ggg',
        'gg...ggggggg.......ggg',
        'gggggggggggg.......ggg',
        'gggggggggggg.......ggg',
        'gggggggggggggggggggggg',
      ],
    ]),
  ],
}
