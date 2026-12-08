// A work site drawn as one ground plan and raised to a flat-roofed building with its yard: `site` turns the plan into
// a shell and a roof piece, a doorway slot for each outside door and a window slot for each window bay. Why a plan and not a
// piece per room: `packages/deadvox/docs/building-pathway.md`, "Worked example: work sites".
//
// Plan marks. Row 0 is the front. A mark outside this list is looked up in the site's own legend.
//   ','  open ground left to the terrain         ':'  a reserved way across the yard
//   '#'  wall, footing to roof                   '.'  floor a fitting could stand on
//   '_'  reserved way indoors                    'o'  an open doorway through a wall
//   ';'  a reserved way on a poured slab         '+'  poured slab under the open sky
// A legend entry is one of:
//   { door: <furniture>, face: 'n' }             an outside door, two cells along its wall
//   { window: 'casement' | 'hinged', face: 'n' } a window bay, as wide as its window
//   { thing: <palette thing>, tall: 2 }          furniture or a spawn marker, drawn over its whole footprint
//   { block: <material>, role: <role>, tall: 4 } a column, a fence or a low wall
// A thing or a block stands in the yard, under no roof, when it adds `yard: true`, and on a poured slab there when
// it adds `pad: true`. A thing set in a wall's line, such as a roller door, adds `wall: true` so the wall closes over it.
local windowSlots = import 'tools/jsonnet/lib/window-slots.libsonnet';
local windowSizes = { casement: [3, 3], hinged: [4, 5] };
local doorTall = 4;
local across(face) = face == 'e' || face == 'w';
local repeat(mark, count) = std.join('', std.repeat([mark], count));

local builtin = {
  ',': { kind: 'ground' },
  ':': { kind: 'way' },
  ';': { kind: 'way', pad: true },
  '+': { kind: 'ground', pad: true },
  '#': { kind: 'wall' },
  '.': { kind: 'floor' },
  '_': { kind: 'aisle' },
  o: { kind: 'gap' },
};
local kindOf(entry) =
  if std.objectHas(entry, 'kind') then entry.kind
  else if std.objectHas(entry, 'door') then 'door'
  else if std.objectHas(entry, 'window') then 'window'
  else if std.objectHas(entry, 'thing') then 'thing'
  else 'block';
local roofed(entry) = !std.member(['ground', 'way'], kindOf(entry)) && !std.get(entry, 'yard', false);

// The mark one plan cell shows on course `y`, where `h` is the room's clear height: footing at 0, the room from 1 to
// `h`, the roof slab at `h + 1` and its felt at `h + 2`.
local markAt(mark, entry, y, h) =
  local kind = kindOf(entry);
  local inRoom = y >= 1 && y <= h;
  local over = if y == h + 1 then '^' else '~';
  if !roofed(entry) then (
    if y == 0 then (if std.get(entry, 'pad', false) then '=' else ',')
    else if kind == 'way' then (if y >= 1 && y <= doorTall then '_' else ',')
    else if kind == 'ground' then ','
    else if y >= 1 && y <= entry.tall then mark else ','
  )
  else if y == 0 then '='
  else if y == h + 2 then '~'
  else if kind == 'wall' then '#'
  else if kind == 'door' then (if y <= doorTall then '-' else '#')
  else if kind == 'gap' then (if y <= doorTall then '_' else '#')
  else if kind == 'window' then (
    local sill = std.get(entry, 'sill', 2);
    if y >= sill && y < sill + windowSizes[entry.window][1] then '-' else '#'
  )
  else if std.get(entry, 'wall', false) then (if y <= entry.tall then mark else '#')
  else if !inRoom then over
  else if kind == 'aisle' then (if y <= doorTall then '_' else '.')
  else if kind == 'floor' then '.'
  else if y <= entry.tall then mark else '.';

local claim(mark, spawns) =
  if mark == '_' then 'R'
  else if mark == ',' || mark == '-' then '.'
  else if mark == '.' || std.member(spawns, mark) then 'A'
  else 'S';

{
  // One look: the blocks a site's walls, footing, roof slab and roofing are built of.
  style(id, walls, roofing='bitumen_felt'):: {
    id: id,
    bindings: {
      opening: { role: 'opening', block: 'air' },
      walls: { role: 'shell', block: walls },
      footing: { role: 'support', block: 'concrete' },
      roof_deck: { role: 'interior_floor', block: 'slab_deck' },
      roofing: { role: 'roof', block: roofing },
      columns: { role: 'support', block: 'concrete' },
      fence: { role: 'trim', block: 'chain_link' },
      sandbags: { role: 'trim', block: 'sandbag' },
    },
  },

  site(spec):: {
    local plan = spec.plan,
    local width = std.length(plan[0]),
    local depth = std.length(plan),
    local h = std.get(spec, 'height', 5),
    local size = [width, h + 3, depth],
    local legend = builtin + std.get(spec, 'legend', {}),
    // `lowerTiers` makes the assembly hand its tier range to its pieces, so the site keeps its tier wherever it stands.
    local context = { usage: spec.usage, tier: spec.tier, lowerTiers: true },
    local base = { style: spec.style, lootContext: context },
    local at(x, z) = if x < 0 || z < 0 || x >= width || z >= depth then ',' else plan[z][x],
    assert std.all([std.length(row) == width for row in plan]) : 'site "%s": every plan row needs the same width' % spec.id,
    assert std.all([std.objectHas(legend, mark) for row in plan for mark in std.stringChars(row)])
           : 'site "%s": a plan mark has no legend entry' % spec.id,
    assert std.all([!std.member(['-', '=', '^', '~'], mark) for mark in std.objectFields(legend)])
           : 'site "%s": a legend mark is one the kit draws with' % spec.id,
    // A room's anchor and the entrance are where a body stands, so each must fall on a cell left clear to stand on.
    local points = { entrance: spec.entrance } + spec.rooms,
    local offStanding = [
      name
      for name in std.objectFields(points)
      if !std.member(['floor', 'aisle', 'way'], kindOf(legend[at(points[name][0], points[name][1])]))
    ],
    assert offStanding == [] : 'site "%s": %s not on floor, an aisle or a way' % [spec.id, std.join(', ', offStanding)],
    // Each run of a door or window mark starts where the cell before it along its wall is another mark.
    local bays(kind) = [
      { x: x, z: z, mark: at(x, z), entry: legend[at(x, z)] }
      for z in std.range(0, depth - 1)
      for x in std.range(0, width - 1)
      if kindOf(legend[at(x, z)]) == kind
      if (if across(legend[at(x, z)].face) then at(x, z - 1) else at(x - 1, z)) != at(x, z)
    ],
    local doors = bays('door'),
    local windows = bays('window'),
    local spawns = [mark for mark in std.objectFields(legend) if kindOf(legend[mark]) == 'thing' && std.objectHas(legend[mark].thing, 'spawn')],
    local layers = [
      [std.join('', [markAt(at(x, z), legend[at(x, z)], y, h) for x in std.range(0, width - 1)]) for z in std.range(0, depth - 1)]
      for y in std.range(0, h + 2)
    ],
    local palette = {
      '_': { role: 'opening', material: 'opening' },
      ',': { role: 'opening', material: 'opening' },
      '-': { role: 'opening', material: 'opening' },
      '.': { role: 'opening', material: 'opening' },
      '#': { role: 'shell', material: 'walls' },
      '=': { role: 'support', material: 'footing' },
      '^': { role: 'interior_floor', material: 'roof_deck' },
      '~': { role: 'roof', material: 'roofing' },
    } + {
      [mark]: if kindOf(legend[mark]) == 'thing' then legend[mark].thing else { role: legend[mark].role, material: legend[mark].block }
      for mark in std.objectFields(legend)
      if std.member(['thing', 'block'], kindOf(legend[mark]))
    },
    // The roof is a piece of its own above the walls, so the yard, its fences and the slab are no part of what covers
    // the building.
    local part(id, from, to) = base + {
      local rows = layers[from:to + 1],
      id: '%s_%s' % [spec.id, id],
      size: [width, to - from + 1, depth],
      palette: palette,
      layers: rows,
      ownership: { layers: [[std.join('', [claim(mark, spawns) for mark in std.stringChars(row)]) for row in layer] for layer in rows] },
      anchors: {},
      ports: [],
    },
    local shell = part('shell', 0, h),
    local roof = part('roof', h + 1, h + 2),
    local whole(piece, y) = { id: piece.id[std.length(spec.id) + 1:], at: [0, y, 0], size: piece.size, turn: 0, choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }] },
    local doorSize(face) = if across(face) then [1, doorTall, 2] else [2, doorTall, 1],
    local doorCells(face, mark) = [
      [repeat(mark, doorSize(face)[0]) for _ in std.range(1, doorSize(face)[2])]
      for _ in std.range(1, doorTall)
    ],
    local doorPiece(door, index, missing) = base + {
      id: '%s_door_%d_%s' % [spec.id, index, if missing then 'missing' else 'leaf'],
      size: doorSize(door.entry.face),
      palette: if missing then { '.': { role: 'opening', material: 'opening' } }
      else { D: { furniture: door.entry.door, facing: door.entry.face } + std.get(door.entry, 'with', {}) },
      layers: doorCells(door.entry.face, if missing then '.' else 'D'),
      ownership: { layers: doorCells(door.entry.face, if missing then 'A' else 'S') },
      anchors: {},
      ports: [],
    } + (if missing then { aftermath: ['broken'] } else {}),
    local kinds = std.set([window.entry.window for window in windows]),
    local glazing = {
      [kind]: windowSlots('%s_%s' % [spec.id, kind], base, std.set([window.entry.face for window in windows if window.entry.window == kind]), kind)
      for kind in kinds
    },
    mapPieces: [shell, roof]
               + std.flattenArrays([[doorPiece(doors[index], index, false), doorPiece(doors[index], index, true)] for index in std.range(0, std.length(doors) - 1)])
               + std.flattenArrays([glazing[kind].mapPieces for kind in kinds]),
    assembly: {
      id: spec.id,
      brief: spec.brief,
      eligibility: { settlementKinds: ['rural'] },
      lootContext: context,
      size: size,
      slots: [whole(shell, 0), whole(roof, h + 1)] + [
        {
          id: 'door_%d' % index,
          at: [doors[index].x, 1, doors[index].z],
          size: doorSize(doors[index].entry.face),
          turn: 0,
          doorway: true,
          choices: [
            { ref: { kind: 'piece', id: doorPiece(doors[index], index, false).id }, weight: std.get(doors[index].entry, 'kept', 4) },
            { ref: { kind: 'piece', id: doorPiece(doors[index], index, true).id }, weight: 1 },
          ],
        }
        for index in std.range(0, std.length(doors) - 1)
      ] + [
        glazing[windows[index].entry.window].slot(
          'window_%d' % index,
          [windows[index].x, std.get(windows[index].entry, 'sill', 2), windows[index].z],
          windows[index].entry.face
        )
        for index in std.range(0, std.length(windows) - 1)
      ],
      joins: [],
      ports: [],
      anchors: { [room]: { kind: 'standing', at: [spec.rooms[room][0], 1, spec.rooms[room][1]] } for room in std.objectFields(spec.rooms) },
      access: {
        ground: 'ground',
        entrance: [spec.entrance[0], 1, spec.entrance[1]],
        storeys: [{ id: 'ground', floor: 1 }],
        stairs: [],
      },
    },
  },
}
