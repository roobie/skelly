local strip = import '../skelly.deadvox.scenario.test-house/look-strip.libsonnet';
local within = strip.within;
local template = strip.template;
local building = strip.building;
local centre = strip.centre;
local crate = { furniture: 'crate', facing: 'n' };
local pieces = {
  C: crate,
  // Canned food packed in the crate's own pocket, so its live mass is above the bare piece's.
  L: crate { items: [{ item: 'canned_beans', count: 10, placement: 'container' }] },
  S: { furniture: 'shelf', facing: 'n' },
  B: { furniture: 'camp_sandbag_barricade', facing: 'n' },
  W: { furniture: 'wardrobe', facing: 'n' },
};

// Lanes: each actor is shut in a pen behind a doorway its piece plugs, with a room between the doorway and a front
// wall it cannot pass. A slot in that wall lets the actor see the walkway, so sight alone starts its pursuit.
local laneWidth = 3;
local lanes = [
  { piece: 'C', actor: 'brute_shambler' },
  { piece: 'C', actor: 'shambler' },
  { piece: 'S', actor: 'brute_shambler' },
  { piece: 'S', actor: 'shambler' },
  { piece: 'L', actor: 'brute_shambler' },
  { piece: 'L', actor: 'shambler' },
  { piece: 'B', actor: 'brute_shambler' },
  { piece: 'B', actor: 'shambler' },
];
local laneX = 3.5;
local lanePiece(kind, y, z) =
  if kind == 'S' then (if z == 6 then kind else '.')
  else if y <= 2 then kind
  else '.';
local laneCell(x, y, z) =
  local lane = lanes[std.min(std.floor(x / laneWidth), std.length(lanes) - 1)];
  if y == 0 || x % laneWidth == 0 then 'k'
  else if z == 0 then (if within(y, 3, 4) then '.' else 'k')
  else if within(z, 5, 6) then (if y >= 5 then 'k' else lanePiece(lane.piece, y, z))
  else if z == 11 then 'k'
  else '.';
local laneSize = [laneWidth * std.length(lanes) + 1, 7, 12];

// The player's own row: the same three free pieces with open floor behind, for fists and then the sledgehammer.
local rowX = -12;
local rowCell(x, y, z) =
  if y == 0 then 'k'
  else if within(x, 1, 2) && within(z, 2, 3) && y <= 2 then 'C'
  else if within(x, 4, 5) && z == 3 then 'S'
  else if within(x, 7, 8) && within(z, 2, 3) && y <= 2 then 'L'
  else '.';

// Backed pieces: one crate against a wall, one plugging a pen whose actor stands where the crate would land.
local backedX = -6.5;
local backedCell(x, y, z) =
  if y == 0 then 'k'
  else if within(x, 1, 2) && within(z, 2, 3) && y <= 2 then 'C'
  else if within(x, 0, 3) && z == 4 && y <= 3 then 'k'
  else if within(x, 6, 7) && within(z, 2, 3) then (if y <= 2 then 'C' else 'k')
  else if (x == 5 || x == 8) && within(z, 2, 6) then 'k'
  else if within(x, 5, 8) && z == 6 then 'k'
  else '.';

// Edges: two shelves at the far edge of a raised deck, one over clear ground and one over a wardrobe.
local edgeX = -1;
local edgeCell(x, y, z) =
  if y == 0 then 'k'
  else if y == 1 && within(z, 0, 3) then 'k'
  else if y == 2 && within(z, 1, 3) then 'k'
  else if (within(x, 1, 2) || within(x, 5, 6)) && z == 3 && within(y, 3, 6) then 'S'
  else if within(x, 5, 6) && z == 4 && y <= 4 then 'W'
  else '.';

// The calm yard: a production horde walled in with free pieces it brushes past and must leave alone.
local yardX = -22;
local yardSize = [18, 6, 12];
local yardCell(x, y, z) =
  if y == 0 || x == 0 || x == yardSize[0] - 1 || z == 0 || z == yardSize[2] - 1 then 'k'
  else if within(x, 2, 3) && within(z, 2, 3) && y <= 2 then 'C'
  else if within(x, 14, 15) && within(z, 8, 9) && y <= 2 then 'C'
  else if within(x, 14, 15) && z == 2 && y <= 4 then 'S'
  else '.';

{
  templates: [
    template('test_house_furniture_shove_lanes', laneSize, pieces, laneCell),
    template('test_house_furniture_shove_row', [10, 5, 8], pieces, rowCell),
    template('test_house_furniture_shove_backed', [10, 5, 8], pieces, backedCell),
    template('test_house_furniture_shove_edges', [8, 7, 9], pieces, edgeCell),
    template('test_house_furniture_shove_yard', yardSize, pieces, yardCell),
  ],
  layouts: [strip.site('testHouseFurnitureShoveLook', {
    buildings: [
      building('test_house_furniture_shove_yard', yardX),
      building('test_house_furniture_shove_row', rowX),
      building('test_house_furniture_shove_backed', backedX),
      building('test_house_furniture_shove_edges', edgeX),
      building('test_house_furniture_shove_lanes', laneX),
    ],
    actors: [
      { type: lanes[i].actor, position: centre(laneX, laneWidth * i + 2, 9), chance: 1 }
      for i in std.range(0, std.length(lanes) - 1)
    ] + [
      { type: 'shambler', position: centre(backedX, 7, 5), chance: 1 },
    ],
    hordes: [{ id: 'calm_yard', position: centre(yardX, yardSize[0] / 2, yardSize[2] / 2) }],
    // On the walkway between the yard and the player's row, out of every slot's view, facing the yard.
    player: { position: [rowX + 1, strip.floorTop, strip.front - 1.25], bearing: 270 },
  })],
}
