// A wall tent drawn as thin canvas on poles. A furniture piece fills every cell of its box, so one piece over the
// whole tent would leave no room for the cots inside it. The tent is therefore two side walls and two ends standing
// on the ground, with the roof resting on them above head height. A template places every piece fixed, so none can
// be carried off as a loose sheet, and turns the far end to face south. The roof's slope is stepped, because a
// piece's shape is made of upright boxes.
local canvas = '#6b6b4e';
local sod = '#45483a';
local pole = '#5a4a36';
local flap = '#5d5d43';
local width = 12;
local length = 8;
local wallHeight = 3;
// The ends stand between the side walls, one cell in from the roof's edge.
local endWidth = width - 2;
// The doorway is the two middle cells of each end, in the roof's cells; a standing body needs two cells across.
local doorway = [5, 7];
// It rises through the end wall and one cell into the gable, four cells in all, so a standing body passes under.
local doorTop = 1;
// The roof climbs one rise per half-cell strip from the eaves to the ridge, each strip lapping the next.
local rise = 0.2;
local lap = 0.04;
local strips = width;
local ridge = rise * (strips - 1);
local inDoorway(x) = x >= doorway[0] && x < doorway[1];
local gable(z) = [
  { position: [x, bottom, z], size: [0.5, rise * k - bottom, 0.05] }
  for k in std.range(1, strips - 1)
  for x in [0.5 * k, width - 0.5 - 0.5 * k]
  for bottom in [if inDoorway(x) then doorTop else 0]
  if rise * k > bottom
];
local doorPosts = [doorway[0] - 0.1, doorway[1]];
local doorFrame(z) = [
  { position: [x, 0, z], size: [0.1, doorTop, 0.1], color: pole }
  for x in doorPosts
] + [
  { position: [doorPosts[0], doorTop, z], size: [doorPosts[1] + 0.1 - doorPosts[0], 0.1, 0.1], color: pole },
  { position: [width / 2 - 0.05, doorTop + 0.1, z], size: [0.1, ridge - 0.12 - doorTop - 0.1, 0.1], color: pole },
];
[
  {
    id: 'army_tent_side',
    name: 'Army tent wall',
    size: [1, wallHeight, length],
    color: canvas,
    material: 'textile',
    massKg: 12,
    shape: [
      { position: [0, 0, 0], size: [0.05, wallHeight, length] },
      { position: [0, 0, 0], size: [0.07, 0.3, length], color: sod },
    ] + [
      { position: [0.05, 0, z], size: [0.08, wallHeight, 0.08], color: pole }
      for z in [0.04, length / 2 - 0.04, length - 0.12]
    ],
  },
  {
    id: 'army_tent_end',
    name: 'Army tent end',
    size: [endWidth, wallHeight, 1],
    color: canvas,
    material: 'textile',
    massKg: 10,
    // The door's flaps are rolled and tied back beside its posts.
    shape: [
      { position: [x, 0, 0], size: [doorway[0] - 1, wallHeight, 0.05] }
      for x in [0, doorway[1] - 1]
    ] + [
      { position: [x, 0, 0], size: [doorway[0] - 1, 0.3, 0.07], color: sod }
      for x in [0, doorway[1] - 1]
    ] + [
      { position: [x - 1, 0, 0.05], size: [0.1, wallHeight, 0.1], color: pole }
      for x in doorPosts
    ] + [
      { position: [doorPosts[0] - 1.35, 0.4, 0.05], size: [0.3, wallHeight - 0.4, 0.25], color: flap },
      { position: [doorPosts[1] - 0.85, 0.4, 0.05], size: [0.3, wallHeight - 0.4, 0.25], color: flap },
    ],
  },
  {
    id: 'army_tent_roof',
    name: 'Army tent roof',
    size: [width, 3, length],
    color: canvas,
    material: 'textile',
    massKg: 40,
    shape: [
      { position: [x, rise * k, 0], size: [0.5, rise + lap, length] }
      for k in std.range(0, strips - 1)
      for x in [0.5 * k, width - 0.5 - 0.5 * k]
    ] + [
      { position: [width / 2 - 0.06, ridge - 0.12, 0], size: [0.12, 0.12, length], color: pole },
    ] + gable(0) + gable(length - 0.05) + doorFrame(0.05) + doorFrame(length - 0.15),
  },
]
