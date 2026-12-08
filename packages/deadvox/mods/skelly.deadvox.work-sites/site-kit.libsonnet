// A work site drawn as a ground plan per storey and raised to a flat-roofed building with its yard: `site` turns each
// storey's plan into a shell piece, the top storey's roofed cells into a roof piece, and gives each outside door a
// doorway slot and each window bay a window slot. Why a plan and not a piece per room:
// `packages/deadvox/docs/building-pathway.md`, "Worked example: work sites".
//
// A site lists its storeys from the bottom up. Every storey's plan has the same width and depth; the lowest stands
// on a footing, and each one above stands on a slab course over the storey below. A storey gives its plan, its
// clear `height` (5 when left out), its rooms' standing points and, optionally, a legend of its own.
//
// Plan marks. Row 0 is the front. A mark outside this list is looked up in the storey's legend, then the site's.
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
//
// A cell is roofed when it is not ground, a way or in the yard. Storeys stack without overhangs: a storey roofs only
// cells its storey below roofs, and roofs every cell the storey below roofs. The yard is the ground storey's.
local windowSlots = import 'tools/jsonnet/lib/window-slots.libsonnet';
local windowSizes = { casement: [3, 3], hinged: [4, 5] };
local doorTall = 4;
local across(face) = face == 'e' || face == 'w';
local repeat(mark, count) = std.join('', std.repeat([mark], count));
local sum(values) = std.foldl(function(total, value) total + value, values, 0);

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
local inYard(entry) = std.member(['way'], kindOf(entry)) || std.get(entry, 'pad', false) || std.get(entry, 'yard', false);

// The mark one plan cell shows on course `y` of its storey, where `h` is the room's clear height: the footing or slab
// at 0, the room from 1 to `h`, and over the top storey the roof slab at `h + 1` and its felt at `h + 2`.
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
    local storeys = spec.storeys,
    local count = std.length(storeys),
    local ground = 0,
    local top = count - 1,
    local width = std.length(storeys[0].plan[0]),
    local depth = std.length(storeys[0].plan),
    local heights = [std.get(storey, 'height', 5) for storey in storeys],
    // Each storey stands one slab course above the room of the storey below.
    local floors = [1 + sum([heights[j] + 1 for j in std.range(0, i - 1)]) for i in std.range(0, count - 1)],
    local size = [width, floors[top] + heights[top] + 2, depth],
    local legends = [builtin + std.get(spec, 'legend', {}) + std.get(storey, 'legend', {}) for storey in storeys],
    // `lowerTiers` makes the assembly hand its tier range to its pieces, so the site keeps its tier wherever it stands.
    local context = { usage: spec.usage, tier: spec.tier, lowerTiers: true },
    local base = { style: spec.style, lootContext: context },
    local at(i, x, z) = if x < 0 || z < 0 || x >= width || z >= depth then ',' else storeys[i].plan[z][x],
    local entryAt(i, x, z) = legends[i][at(i, x, z)],
    local cells = [[x, z] for z in std.range(0, depth - 1) for x in std.range(0, width - 1)],
    // A storey's name in the ids of its pieces and slots: none for the ground storey, so a one-storey site reads plain.
    local tag(i) = if i == ground then '' else '_' + storeys[i].id,
    assert std.length(std.set([storey.id for storey in storeys])) == count : 'site "%s": storey ids repeat' % spec.id,
    assert std.all([std.length(storey.plan) == depth && std.all([std.length(row) == width for row in storey.plan]) for storey in storeys])
           : 'site "%s": every storey plan needs the same width and depth in every row' % spec.id,
    assert std.all([std.objectHas(legends[i], mark) for i in std.range(0, top) for row in storeys[i].plan for mark in std.stringChars(row)])
           : 'site "%s": a plan mark has no legend entry' % spec.id,
    assert std.all([!std.member(['-', '=', '^', '~'], mark) for legend in legends for mark in std.objectFields(legend)])
           : 'site "%s": a legend mark is one the kit draws with' % spec.id,
    local yardOff = [
      storeys[i].id
      for i in std.range(0, top)
      if i != ground && std.any([inYard(entryAt(i, cell[0], cell[1])) for cell in cells])
    ],
    assert yardOff == [] : 'site "%s": storey %s has yard cells; the yard is the ground storey\'s' % [spec.id, std.join(', ', yardOff)],
    // A storey neither overhangs the storey below nor leaves part of its roof open.
    local unstacked = [
      storeys[i].id
      for i in std.range(1, top)
      if std.any([roofed(entryAt(i, cell[0], cell[1])) != roofed(entryAt(i - 1, cell[0], cell[1])) for cell in cells])
    ],
    assert unstacked == [] : 'site "%s": storey %s does not roof exactly what the storey below roofs' % [spec.id, std.join(', ', unstacked)],
    // A room's anchor and the entrance are where a body stands, so each must fall on a cell left clear to stand on.
    local rooms = [
      { name: room, storey: i, at: storeys[i].rooms[room] }
      for i in std.range(0, top)
      for room in std.objectFields(std.get(storeys[i], 'rooms', {}))
    ],
    assert std.length(std.set([room.name for room in rooms])) == std.length(rooms) : 'site "%s": room names repeat' % spec.id,
    local points = [{ name: 'entrance', storey: ground, at: spec.entrance }] + rooms,
    local offStanding = [
      point.name
      for point in points
      if !std.member(['floor', 'aisle', 'way'], kindOf(entryAt(point.storey, point.at[0], point.at[1])))
    ],
    assert offStanding == [] : 'site "%s": %s not on floor, an aisle or a way' % [spec.id, std.join(', ', offStanding)],
    // Each run of a door or window mark starts where the cell before it along its wall is another mark.
    local bays(i, kind) = [
      { x: x, z: z, mark: at(i, x, z), entry: entryAt(i, x, z) }
      for z in std.range(0, depth - 1)
      for x in std.range(0, width - 1)
      if kindOf(entryAt(i, x, z)) == kind
      if (if across(entryAt(i, x, z).face) then at(i, x, z - 1) else at(i, x - 1, z)) != at(i, x, z)
    ],
    local doors = [bays(i, 'door') for i in std.range(0, top)],
    local windows = [bays(i, 'window') for i in std.range(0, top)],
    local spawns = std.set([
      mark
      for legend in legends
      for mark in std.objectFields(legend)
      if kindOf(legend[mark]) == 'thing' && std.objectHas(legend[mark].thing, 'spawn')
    ]),
    // The mark at course `y` of storey `i`. A storey above the lowest stands on what the storey below shows over its
    // room: its slab, and its walls carried through the slab.
    local cellMark(i, x, z, y) =
      if y == 0 && i > 0 then (
        local below = entryAt(i - 1, x, z);
        if roofed(below) then markAt(at(i - 1, x, z), below, heights[i - 1] + 1, heights[i - 1]) else ','
      )
      else markAt(at(i, x, z), entryAt(i, x, z), y, heights[i]),
    local layers(i, from, to) = [
      [std.join('', [cellMark(i, x, z, y) for x in std.range(0, width - 1)]) for z in std.range(0, depth - 1)]
      for y in std.range(from, to)
    ],
    local palette(i) = {
      '_': { role: 'opening', material: 'opening' },
      ',': { role: 'opening', material: 'opening' },
      '-': { role: 'opening', material: 'opening' },
      '.': { role: 'opening', material: 'opening' },
      '#': { role: 'shell', material: 'walls' },
      '=': { role: 'support', material: 'footing' },
      '^': { role: 'interior_floor', material: 'roof_deck' },
      '~': { role: 'roof', material: 'roofing' },
    } + {
      [mark]: if kindOf(legends[i][mark]) == 'thing' then legends[i][mark].thing else { role: legends[i][mark].role, material: legends[i][mark].block }
      for mark in std.objectFields(legends[i])
      if std.member(['thing', 'block'], kindOf(legends[i][mark]))
    },
    // The roof is a piece of its own above the walls, so the yard, its fences and the slab are no part of what covers
    // the building.
    local part(id, i, from, to) = base + {
      local rows = layers(i, from, to),
      id: '%s_%s' % [spec.id, id],
      size: [width, to - from + 1, depth],
      palette: palette(i),
      layers: rows,
      ownership: { layers: [[std.join('', [claim(mark, spawns) for mark in std.stringChars(row)]) for row in layer] for layer in rows] },
      anchors: {},
      ports: [],
    },
    local shells = [part('shell' + tag(i), i, 0, heights[i]) for i in std.range(0, top)],
    local roof = part('roof', top, heights[top] + 1, heights[top] + 2),
    local whole(piece, y) = { id: piece.id[std.length(spec.id) + 1:], at: [0, y, 0], size: piece.size, turn: 0, choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }] },
    local doorSize(face) = if across(face) then [1, doorTall, 2] else [2, doorTall, 1],
    local doorCells(face, mark) = [
      [repeat(mark, doorSize(face)[0]) for _ in std.range(1, doorSize(face)[2])]
      for _ in std.range(1, doorTall)
    ],
    local doorPiece(i, door, index, missing) = base + {
      id: '%s_door%s_%d_%s' % [spec.id, tag(i), index, if missing then 'missing' else 'leaf'],
      size: doorSize(door.entry.face),
      palette: if missing then { '.': { role: 'opening', material: 'opening' } }
      else { D: { furniture: door.entry.door, facing: door.entry.face } + std.get(door.entry, 'with', {}) },
      layers: doorCells(door.entry.face, if missing then '.' else 'D'),
      ownership: { layers: doorCells(door.entry.face, if missing then 'A' else 'S') },
      anchors: {},
      ports: [],
    } + (if missing then { aftermath: ['broken'] } else {}),
    local allWindows = std.flattenArrays(windows),
    local kinds = std.set([window.entry.window for window in allWindows]),
    local glazing = {
      [kind]: windowSlots('%s_%s' % [spec.id, kind], base, std.set([window.entry.face for window in allWindows if window.entry.window == kind]), kind)
      for kind in kinds
    },
    mapPieces: shells + [roof]
               + std.flattenArrays([
                 [doorPiece(i, doors[i][index], index, false), doorPiece(i, doors[i][index], index, true)]
                 for i in std.range(0, top)
                 for index in std.range(0, std.length(doors[i]) - 1)
               ])
               + std.flattenArrays([glazing[kind].mapPieces for kind in kinds]),
    assembly: {
      id: spec.id,
      brief: spec.brief,
      eligibility: { settlementKinds: ['rural'] },
      lootContext: context,
      size: size,
      slots: [whole(shells[i], floors[i] - 1) for i in std.range(0, top)] + [whole(roof, floors[top] + heights[top])] + [
        {
          local door = doors[i][index],
          id: 'door%s_%d' % [tag(i), index],
          at: [door.x, floors[i], door.z],
          size: doorSize(door.entry.face),
          turn: 0,
          doorway: true,
          choices: [
            { ref: { kind: 'piece', id: doorPiece(i, door, index, false).id }, weight: std.get(door.entry, 'kept', 4) },
            { ref: { kind: 'piece', id: doorPiece(i, door, index, true).id }, weight: 1 },
          ],
        }
        for i in std.range(0, top)
        for index in std.range(0, std.length(doors[i]) - 1)
      ] + [
        glazing[windows[i][index].entry.window].slot(
          'window%s_%d' % [tag(i), index],
          [windows[i][index].x, floors[i] + std.get(windows[i][index].entry, 'sill', 2) - 1, windows[i][index].z],
          windows[i][index].entry.face
        )
        for i in std.range(0, top)
        for index in std.range(0, std.length(windows[i]) - 1)
      ],
      joins: [],
      ports: [],
      anchors: { [room.name]: { kind: 'standing', at: [room.at[0], floors[room.storey], room.at[1]] } for room in rooms },
      access: {
        ground: storeys[ground].id,
        entrance: [spec.entrance[0], floors[ground], spec.entrance[1]],
        storeys: [{ id: storeys[i].id, floor: floors[i] } for i in std.range(0, top)],
        stairs: [],
      },
    },
  },
}
