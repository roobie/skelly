// A work site drawn as a ground plan per storey and raised to a flat-roofed building with its yard: `site` turns each
// storey's plan into a shell piece and each flight into a stair piece, the top storey's roofed cells into a roof piece,
// each thing taller than its storey into a piece of its own, and gives each outside door a doorway slot and each window
// bay a window slot. Why a plan and not a piece per room: `packages/deadvox/docs/building-pathway.md`, "Worked example:
// work sites".
//
// A site lists its storeys from the bottom up, `cellars` of them below the ground storey (none when left out). Every
// storey's plan has the same width and depth; the lowest stands on a footing, and each one above stands on a slab
// course over the storey below. A storey gives its plan, its clear `height` (5 when left out), its rooms' standing
// points, optionally a legend of its own, `stair: { climb: 'n' | 's' | 'e' | 'w' }` when a flight rises from it, and
// optionally a loot `tier` of its own, the site's when left out. Each storey is an assembly that hands its tier range
// to its pieces, built by `tools/jsonnet/lib/storey-loot.libsonnet`; a storey's tier never falls with depth.
// A site names the `styles` it is built in. With one, the site is one assembly in it; with more, its pieces are built
// as `<id>_build` in the first, and the assembly `<id>` wraps that build in any of them, each as likely.
//
// Plan marks. Row 0 is the front. A mark outside this list is looked up in the storey's legend, then the site's.
//   ','  open ground left to the terrain         ':'  a reserved way across the yard
//   '#'  wall, footing to roof                   '.'  floor a fitting could stand on
//   '_'  reserved way indoors                    'o'  an open doorway through a wall
//   ';'  a reserved way on a poured slab         '+'  poured slab under the open sky
//   's'  on a storey with a stair, its flight: a rectangle `height + 1` long along the climb and at least two wide,
//        rising one block a row to the storey above. The flight's foot, the rows before it that a standing body's
//        width spans, is a reserved way, and so is the landing over its top row on the storey above. The storey is a
//        body's height higher than the tread a body stands on while its back is still over the foot, so its head clears
//        the floor over it. On the storey above, 's' over the flight is
//        its well: no slab, reserved air for a climbing head. A flight never stands over the flight below. The well and
//        the landing are a stair head: roofed, and walled round where they meet the open, so no roof hangs over a deck.
//        The well's sides are walled, glazed or railed, but where the drop to the tread below is a single step.
//   '*'  above the ground storey, the roof of the storey below, open above: its slab and felt, and air over them
//   '|'  above the ground storey, a double-height room: no slab, so the room below rises through this storey. Its
//        edge is walls, window bays or blocks, such as a rail, so no floor of this storey stops at the drop.
// A legend entry is one of:
//   { door: <furniture>, face: 'n' }             an outside door, two cells along its wall
//   { window: 'casement' | 'hinged', face: 'n' } a window bay, as wide as its window
//   { thing: <palette thing>, tall: 2 }          furniture or a spawn marker, drawn over its whole footprint
//   { block: <material>, role: <role>, tall: 4 } a column, a fence, a rail or a low wall
// A thing or a block stands in the open, under no roof, when it adds `yard: true`: in the yard on the ground storey,
// and on the roof of the storey below above it. On the ground storey it stands on a poured slab when it adds
// `pad: true`. A thing set in a wall's line, such as a roller door, adds `wall: true` so the wall closes over it on a
// steel lintel, since an opening that wide is more than blockwork spans.
// A thing taller than its storey, such as a scaffold, is a piece of its own standing from the storey's floor through
// the courses above, so it rises past the storey only where nothing is built over it: in the open or a '|'
// double-height room. Under a slab, a deck or the roof it is refused.
//
// A cell is roofed when it is not ground, a way, '*' or in the open. Storeys stack without overhangs: above the ground
// storey a storey roofs only cells the storey below roofs, and every cell the storey below roofs is roofed again, '*' or
// in the open. The ground storey stands on the terrain where no cellar is under it. Ways and slabs under the open sky
// are the ground storey's, and a cellar has no doors, no window bays and nothing in the open. A thing set in a wall's
// line is no taller than its storey, so it never reaches the slab of the storey above, whose legend may lack its mark.
local storeyLoot = import 'tools/jsonnet/lib/storey-loot.libsonnet';
local windowSlots = import 'tools/jsonnet/lib/window-slots.libsonnet';
local windowSizes = { casement: [3, 3], hinged: [4, 5] };
local doorTall = 4;
// The standing body validate walks, `packages/engine/src/core/stairFlight.ts`, `STAIR_BODY_HEIGHT`: the cells it spans
// each side of the point it stands on, the courses it fills and the rows of a flight's foot its width spans.
local standingBody = import 'packages/engine/src/core/standing-body.json';
local reach = std.ceil(standingBody.halfWidth);
local courses = std.ceil(standingBody.height);
local footRows = std.ceil(2 * standingBody.halfWidth);
assert doorTall >= courses : 'a door is lower than a standing body';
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
  s: { kind: 'stair' },
  '*': { kind: 'deck' },
  '|': { kind: 'void' },
};
local kindOf(entry) =
  if std.objectHas(entry, 'kind') then entry.kind
  else if std.objectHas(entry, 'door') then 'door'
  else if std.objectHas(entry, 'window') then 'window'
  else if std.objectHas(entry, 'thing') then 'thing'
  else 'block';
local open(entry) = std.get(entry, 'yard', false);
local roofed(entry) = !std.member(['ground', 'way', 'deck'], kindOf(entry)) && !open(entry);
// A way or a poured slab under the open sky: the yard's ground.
local yardGround(entry) = kindOf(entry) == 'way' || (kindOf(entry) == 'ground' && std.get(entry, 'pad', false));

// The mark one plan cell shows on course `y` of its storey, where `h` is the room's clear height: the footing at 0,
// the room from 1 to `h`, and over the top storey the roof slab at `h + 1` and its felt at `h + 2`. `kind` is the
// cell's kind on its storey, telling a flight from a well, and `covered` whether the cell is roofed.
local markAt(mark, entry, kind, covered, y, h) =
  local inRoom = y >= 1 && y <= h;
  local over = if y == h + 1 then '^' else '~';
  if !covered then (
    if y == 0 then (if std.get(entry, 'pad', false) then '=' else ',')
    else if kind == 'way' then (if y <= courses then '_' else ',')
    else if kind == 'ground' then ','
    else if kind == 'deck' then (if y == 1 then '~' else if y <= h then '.' else ',')
    else if y <= entry.tall then mark
    else ','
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
  else if std.get(entry, 'wall', false) then (if y <= entry.tall then mark else if y == entry.tall + 1 then '%' else '#')
  else if !inRoom then over
  else if kind == 'aisle' || kind == 'well' then (if y <= courses then '_' else '.')
  else if kind == 'floor' || kind == 'void' then '.'
  else if kind == 'flight' then '-'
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
      lintel: { role: 'support', block: 'steel_joist' },
      fence: { role: 'trim', block: 'chain_link' },
      sandbags: { role: 'trim', block: 'sandbag' },
    },
  },

  site(spec):: {
    local storeys = spec.storeys,
    local count = std.length(storeys),
    local ground = std.get(spec, 'cellars', 0),
    local top = count - 1,
    local levels = std.range(0, top),
    local width = std.length(storeys[0].plan[0]),
    local depth = std.length(storeys[0].plan),
    local heights = [std.get(storey, 'height', 5) for storey in storeys],
    // Each storey stands one slab course above the room of the storey below.
    local floors = [1 + sum([heights[j] + 1 for j in std.range(0, i - 1)]) for i in levels],
    local ownLegends = [std.get(spec, 'legend', {})] + [std.get(storey, 'legend', {}) for storey in storeys],
    local legends = [builtin + ownLegends[0] + ownLegends[i + 1] for i in levels],
    // `lowerTiers` makes the assembly hand its tier range to its pieces, so the site keeps its tier wherever it stands.
    local context = { usage: spec.usage, tier: spec.tier, lowerTiers: true },
    local storeyContexts = [storeyLoot.context(context, std.get(storey, 'tier', spec.tier)) for storey in storeys],
    assert std.length(spec.styles) >= 1 && std.length(std.set(spec.styles)) == std.length(spec.styles)
           : 'site "%s": its styles are one or more, each once' % spec.id,
    // The pieces are built in the first style; a wrapper builds the whole site in any of them.
    local base = { style: spec.styles[0], lootContext: context },
    local inside(x, z) = x >= 0 && z >= 0 && x < width && z < depth,
    local at(i, x, z) = if inside(x, z) then storeys[i].plan[z][x] else ',',
    local entryAt(i, x, z) = legends[i][at(i, x, z)],
    local cells = [[x, z] for z in std.range(0, depth - 1) for x in std.range(0, width - 1)],
    // A storey's name in the ids of its pieces and slots: none for the ground storey, so a one-storey site reads plain.
    local tag(i) = if i == ground then '' else '_' + storeys[i].id,
    assert ground >= 0 && ground < count : 'site "%s": its cellars leave no ground storey' % spec.id,
    assert std.length(std.set([storey.id for storey in storeys])) == count : 'site "%s": storey ids repeat' % spec.id,
    assert std.all([std.length(storey.plan) == depth && std.all([std.length(row) == width for row in storey.plan]) for storey in storeys])
           : 'site "%s": every storey plan needs the same width and depth in every row' % spec.id,
    assert std.all([std.objectHas(legends[i], mark) for i in levels for row in storeys[i].plan for mark in std.stringChars(row)])
           : 'site "%s": a plan mark has no legend entry' % spec.id,
    assert std.all([!std.member(['-', '=', '%', '^', '~'], mark) && !std.objectHas(builtin, mark) for legend in ownLegends for mark in std.objectFields(legend)])
           : 'site "%s": a legend mark is a plan mark of the kit or one it draws with' % spec.id,
    // Each cell's kind on its storey, read once: an 's' over the flight below is a well, any other 's' a flight.
    local kinds = [
      [
        [
          local kind = kindOf(entryAt(i, x, z));
          if kind != 'stair' then kind
          else if i > 0 && kinds[i - 1][z][x] == 'flight' then 'well'
          else 'flight'
          for x in std.range(0, width - 1)
        ]
        for z in std.range(0, depth - 1)
      ]
      for i in levels
    ],
    local kindAt(i, x, z) = if inside(x, z) then kinds[i][z][x] else 'ground',
    local covered = [
      [[roofed(entryAt(i, x, z)) for x in std.range(0, width - 1)] for z in std.range(0, depth - 1)]
      for i in levels
    ],
    local roofedStorey = [std.any([covered[i][cell[1]][cell[0]] for cell in cells]) for i in levels],
    local coveredAt(i, x, z) = inside(x, z) && covered[i][z][x],
    local where(test) = [storeys[i].id for i in levels if std.any([test(i, cell[0], cell[1]) for cell in cells])],
    local slabbed = where(function(i, x, z) i != ground && yardGround(entryAt(i, x, z))),
    assert slabbed == [] : 'site "%s": storey %s has a way or a slab under the open sky; those are the ground storey\'s' % [spec.id, std.join(', ', slabbed)],
    local overGround = where(function(i, x, z) i <= ground && std.member(['deck', 'void'], kindAt(i, x, z))),
    assert overGround == [] : 'site "%s": storey %s has \'*\' or \'|\', which stand above the ground storey' % [spec.id, std.join(', ', overGround)],
    local buried = where(function(i, x, z) i < ground && (open(entryAt(i, x, z)) || std.member(['door', 'window'], kindAt(i, x, z)))),
    assert buried == [] : 'site "%s": cellar %s has a door, a window bay or something in the open' % [spec.id, std.join(', ', buried)],
    local reaching = where(function(i, x, z) std.get(entryAt(i, x, z), 'wall', false) && entryAt(i, x, z).tall > heights[i]),
    assert reaching == [] : 'site "%s": storey %s has a thing in a wall\'s line taller than the storey' % [spec.id, std.join(', ', reaching)],
    // Above the ground storey nothing overhangs the storey below; the ground storey stands on the terrain beside a cellar.
    local overhung = where(function(i, x, z) i > ground && coveredAt(i, x, z) && !coveredAt(i - 1, x, z)),
    assert overhung == [] : 'site "%s": storey %s roofs a cell the storey below does not' % [spec.id, std.join(', ', overhung)],
    local unroofed = where(function(i, x, z) i > 0 && coveredAt(i - 1, x, z) && !coveredAt(i, x, z) && kindAt(i, x, z) != 'deck' && !open(entryAt(i, x, z))),
    assert unroofed == [] : 'site "%s": storey %s leaves part of the roof below as neither room, \'*\' nor open' % [spec.id, std.join(', ', unroofed)],
    local adrift = where(function(i, x, z) i > ground && (kindAt(i, x, z) == 'deck' || open(entryAt(i, x, z))) && !coveredAt(i - 1, x, z)),
    assert adrift == [] : 'site "%s": storey %s has \'*\' or an open thing over no roof' % [spec.id, std.join(', ', adrift)],
    // A double-height room's drop is walled, glazed or railed all round, so no floor of the storey stops at it.
    local unrailed = where(function(i, x, z) kindAt(i, x, z) == 'void' && std.any([
      !std.member(['void', 'wall', 'window', 'block'], kindAt(i, x + step[0], z + step[1])) || open(entryAt(i, x + step[0], z + step[1]))
      for step in [[1, 0], [-1, 0], [0, 1], [0, -1]]
    ])),
    assert unrailed == [] : 'site "%s": storey %s has a \'|\' cell beside a floor' % [spec.id, std.join(', ', unrailed)],
    // A flight: one rectangle of 's' cells on its storey, rising a row at a time along its climb.
    local flights = [
      local own = [cell for cell in cells if kinds[i][cell[1]][cell[0]] == 'flight'];
      if own == [] then null else {
        local xs = [cell[0] for cell in own],
        local zs = [cell[1] for cell in own],
        x0: std.minArray(xs),
        x1: std.maxArray(xs),
        z0: std.minArray(zs),
        z1: std.maxArray(zs),
        size: [self.x1 - self.x0 + 1, heights[i], self.z1 - self.z0 + 1],
        cells: std.length(own),
        climb: std.get(std.get(storeys[i], 'stair', {}), 'climb', ''),
        long: if across(self.climb) then self.size[0] else self.size[2],
        wide: if across(self.climb) then self.size[2] else self.size[0],
        // The row along the climb, 0 at the foot; null when the flight climbs no way.
        local flight = self,
        row(x, z):: std.get({ n: flight.z1 - z, s: z - flight.z0, e: x - flight.x0, w: flight.x1 - x }, flight.climb, null),
        foot: [
          [x, z]
          for x in std.range(self.x0 - footRows, self.x1 + footRows)
          for z in std.range(self.z0 - footRows, self.z1 + footRows)
          if std.member(std.range(-footRows, -1), self.row(x, z))
             && (if across(self.climb) then z >= self.z0 && z <= self.z1 else x >= self.x0 && x <= self.x1)
        ],
        landing: [cell for cell in own if self.row(cell[0], cell[1]) == heights[i]],
      }
      for i in levels
    ],
    local stairless = [storeys[i].id for i in levels if (flights[i] == null) != !std.objectHas(storeys[i], 'stair')],
    assert stairless == [] : 'site "%s": storey %s needs both a stair and its flight, or neither' % [spec.id, std.join(', ', stairless)],
    local flightIssues(i, flight) =
      (if std.member(['n', 's', 'e', 'w'], flight.climb) then [] else ['climbs no way']) +
      (if i < top then [] else ['has no storey to reach']) +
      (if flight.cells == flight.size[0] * flight.size[2] then [] else ['is no rectangle']) +
      (if flight.long == heights[i] + 1 then [] else ['is not one longer than its storey is high']) +
      (if flight.wide >= 2 then [] else ['is narrower than two']) +
      (if heights[i] >= footRows + courses then [] else ['rises in a storey too low for a climbing head to clear the floor over its foot']) +
      (if std.all([kindAt(i, cell[0], cell[1]) == 'aisle' for cell in flight.foot]) then [] else ['has no reserved way at its foot']) +
      (if i == top || std.all([kindAt(i + 1, cell[0], cell[1]) == 'aisle' for cell in flight.landing]) then [] else ['has no reserved way at its landing']),
    local badFlights = [
      '%s %s' % [storeys[i].id, std.join(', ', flightIssues(i, flights[i]))]
      for i in levels
      if flights[i] != null && flightIssues(i, flights[i]) != []
    ],
    assert badFlights == [] : 'site "%s": the flight on storey %s' % [spec.id, std.join('; ', badFlights)],
    local neighbours(x, z) = [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]],
    local guards(i, x, z, kinds) = inside(x, z) && std.member(kinds, kindAt(i, x, z)) && !open(entryAt(i, x, z)),
    // A well's sides are guarded as a double-height room's are, but over the flight's last tread, a step below the floor.
    local exposedWells = [
      storeys[i + 1].id
      for i in stairs
      if i < top && std.any([
        kindAt(i + 1, cell[0], cell[1]) == 'well'
        && flights[i].row(cell[0], cell[1]) != null
        && flights[i].row(cell[0], cell[1]) < heights[i] - 1
        && !std.all([guards(i + 1, n[0], n[1], ['well', 'wall', 'window', 'block']) for n in neighbours(cell[0], cell[1])])
        for cell in cells
      ])
    ],
    assert exposedWells == [] : 'site "%s": storey %s has a well beside a floor deeper than a step' % [spec.id, std.join(', ', exposedWells)],
    // The stair head: the roofed room a flight's landing opens into, found by spreading from the landing through roofed
    // cells short of walls, doors, windows, things set in a wall's line and blocks as tall as the room. Where it meets
    // an unroofed cell, its roof would hang over the open.
    local walled(i, x, z) =
      local entry = entryAt(i, x, z);
      std.member(['wall', 'door', 'window', 'gap'], kindAt(i, x, z)) || std.get(entry, 'wall', false)
      || (kindAt(i, x, z) == 'block' && !open(entry) && entry.tall >= heights[i]),
    local within(i, x, z) = coveredAt(i, x, z) && !walled(i, x, z),
    local key(x, z) = z * width + x,
    local head(i, region) =
      local grown = std.set(region + [
        key(n[0], n[1])
        for k in region
        for n in neighbours(k % width, std.floor(k / width))
        if within(i, n[0], n[1])
      ]);
      if std.length(grown) == std.length(region) then region else head(i, grown),
    local openHeads = [
      storeys[i + 1].id
      for i in stairs
      if i < top && std.any([
        !coveredAt(i + 1, n[0], n[1])
        for k in head(i + 1, std.set([key(cell[0], cell[1]) for cell in flights[i].landing]))
        for n in neighbours(k % width, std.floor(k / width))
      ])
    ],
    assert openHeads == [] : 'site "%s": storey %s has a stair head open to the sky; wall it in' % [spec.id, std.join(', ', openHeads)],
    // A thing taller than its storey, a scaffold or a raised barrier, is a piece of its own standing from the storey's
    // floor through the courses above, one per run of its mark. Each run is a rectangle, so it splits into whole pieces.
    local tallAt(i, x, z) = kindAt(i, x, z) == 'thing' && entryAt(i, x, z).tall > heights[i],
    local run(i, region) =
      local mark = at(i, region[0] % width, std.floor(region[0] / width));
      local grown = std.set(region + [
        key(n[0], n[1])
        for k in region
        for n in neighbours(k % width, std.floor(k / width))
        if inside(n[0], n[1]) && at(i, n[0], n[1]) == mark
      ]);
      if std.length(grown) == std.length(region) then region else run(i, grown),
    local talls = std.flattenArrays([
      local starts = [cell for cell in cells if tallAt(i, cell[0], cell[1])];
      local runs = [run(i, [key(cell[0], cell[1])]) for cell in starts];
      local own = [
        runs[n]
        for n in std.range(0, std.length(starts) - 1)
        if runs[n][0] == key(starts[n][0], starts[n][1])
      ];
      [
        local xs = [k % width for k in own[n]];
        local zs = [std.floor(k / width) for k in own[n]];
        local first = own[n][0];
        {
          storey: i,
          index: n,
          entry: entryAt(i, first % width, std.floor(first / width)),
          x0: std.minArray(xs),
          x1: std.maxArray(xs),
          z0: std.minArray(zs),
          z1: std.maxArray(zs),
          cells: std.length(own[n]),
          // The highest course it fills, counted as the site's are.
          top: floors[i] + self.entry.tall - 1,
          size: [self.x1 - self.x0 + 1, self.entry.tall, self.z1 - self.z0 + 1],
          covers(x, z):: x >= self.x0 && x <= self.x1 && z >= self.z0 && z <= self.z1,
        }
        for n in std.range(0, std.length(own) - 1)
      ]
      for i in levels
    ]),
    local ragged = [storeys[tall.storey].id for tall in talls if tall.cells != tall.size[0] * tall.size[2]],
    assert ragged == [] : 'site "%s": storey %s has a thing taller than its storey in a run that is no rectangle' % [spec.id, std.join(', ', ragged)],
    // It rises through the storeys above only where nothing is built over it: a double-height room or open
    // sky. A slab, a deck or the roof over it would be pierced.
    local clearAbove(j, x, z) =
      kindAt(j, x, z) == 'void' || (!coveredAt(j - 1, x, z) && !coveredAt(j, x, z) && kindAt(j, x, z) != 'deck'),
    local pierced = [
      storeys[tall.storey].id
      for tall in talls
      if std.any([
        !clearAbove(j, x, z)
        for j in levels
        if j > tall.storey && floors[j] - 1 <= tall.top
        for x in std.range(tall.x0, tall.x1)
        for z in std.range(tall.z0, tall.z1)
      ]) || std.any([
        coveredAt(top, x, z)
        for x in std.range(tall.x0, tall.x1)
        for z in std.range(tall.z0, tall.z1)
      ]) && tall.top >= floors[top] + heights[top]
      || tall.top >= floors[top] + heights[top] + (if roofedStorey[top] then 2 else 0)
    ],
    assert pierced == [] : 'site "%s": storey %s has a thing taller than its storey under a slab or a roof; stand it in a double-height room or the open' % [spec.id, std.join(', ', pierced)],
    // The courses a tall thing fills are left to its piece in every storey it rises through.
    local reached(i, x, z, y) =
      local course = floors[i] - 1 + y;
      std.any([tall.covers(x, z) && course >= floors[tall.storey] && course <= tall.top for tall in talls]),
    // A room's anchor and the entrance are where a body stands. A body is wider than a cell, so a point is the
    // north-west corner of the cell named, and the body spans the cells within its reach of that corner. All of them
    // must be a reserved way, as validate reserves a standing body's whole footprint, and one must have a floor under
    // it.
    local rooms = [
      { name: room, storey: i, at: storeys[i].rooms[room] }
      for i in levels
      for room in std.objectFields(std.get(storeys[i], 'rooms', {}))
    ],
    assert std.length(std.set([room.name for room in rooms])) == std.length(rooms) : 'site "%s": room names repeat' % spec.id,
    local points = [{ name: 'entrance', storey: ground, at: spec.entrance }] + rooms,
    local bodyAt(corner) = [
      [x, z]
      for x in std.range(corner[0] - reach, corner[0] + reach - 1)
      for z in std.range(corner[1] - reach, corner[1] + reach - 1)
    ],
    local body(point) = bodyAt(point.at),
    local reservedWay(i, x, z) = std.member(['aisle', 'way'], kindAt(i, x, z)),
    local floored(i, x, z) = inside(x, z) && (covered[i][z][x] || std.get(entryAt(i, x, z), 'pad', false)),
    local offStanding = [
      point.name
      for point in points
      if !std.all([reservedWay(point.storey, cell[0], cell[1]) for cell in body(point)])
         || !std.any([floored(point.storey, cell[0], cell[1]) for cell in body(point)])
    ],
    assert offStanding == [] : 'site "%s": %s not where a body stands: the cells its body spans must be an aisle or a way, one with a floor' % [spec.id, std.join(', ', offStanding)],
    // Each run of a door or window mark starts where the cell before it along its wall is another mark.
    local bays(i, kind) = [
      { x: x, z: z, mark: at(i, x, z), entry: entryAt(i, x, z) }
      for z in std.range(0, depth - 1)
      for x in std.range(0, width - 1)
      if kinds[i][z][x] == kind
      if (if across(entryAt(i, x, z).face) then at(i, x, z - 1) else at(i, x - 1, z)) != at(i, x, z)
    ],
    local doors = [bays(i, 'door') for i in levels],
    local windows = [bays(i, 'window') for i in levels],
    local spawns = std.set([
      mark
      for legend in legends
      for mark in std.objectFields(legend)
      if kindOf(legend[mark]) == 'thing' && std.objectHas(legend[mark].thing, 'spawn')
    ]),
    // A body stepping onto the flight stands on a tread while its back is still over the foot, so the foot is as many
    // rows as the body's width spans and reserved the room's whole height.
    local feet = [
      local foot = if flights[i] == null then [] else flights[i].foot;
      [[std.member(foot, [x, z]) for x in std.range(0, width - 1)] for z in std.range(0, depth - 1)]
      for i in levels
    ],
    // A body stands at a spawn marker's corner, so under the open sky the site owns the air over every cell the body
    // spans, which the template would otherwise leave to the terrain.
    local markerBodies = [
      std.set(std.flattenArrays([bodyAt(cell) for cell in cells if std.member(spawns, at(i, cell[0], cell[1]))]))
      for i in levels
    ],
    local strayMarkers = where(function(i, x, z) std.member(spawns, at(i, x, z)) && !std.all([inside(c[0], c[1]) for c in bodyAt([x, z])])),
    assert strayMarkers == [] : 'site "%s": storey %s has a spawn marker whose body reaches past the plan' % [spec.id, std.join(', ', strayMarkers)],
    local cellMark(i, x, z, y) =
      local mark = markAt(at(i, x, z), entryAt(i, x, z), kinds[i][z][x], covered[i][z][x], y, heights[i]);
      if y >= 1 && y <= heights[i] && feet[i][z][x] then '_'
      else if y >= 1 && y <= courses && mark == ',' && std.member(markerBodies[i], [x, z]) then '.'
      else mark,
    // A storey above the lowest stands on what the storey below shows over its room, its slab and its walls carried
    // through the slab, but where the cell opens into the storey below. The ground storey stands on a footing where
    // no cellar is under it.
    local baseMark(i, x, z) =
      if i == 0 || (i == ground && !covered[i - 1][z][x]) then cellMark(i, x, z, 0)
      else if !covered[i - 1][z][x] then ','
      else if kinds[i][z][x] == 'well' then '_'
      else if kinds[i][z][x] == 'void' then '.'
      else cellMark(i - 1, x, z, heights[i - 1] + 1),
    local layers(i, from, to) = [
      [
        std.join('', [
          if reached(i, x, z, y) then '-' else if y == 0 then baseMark(i, x, z) else cellMark(i, x, z, y)
          for x in std.range(0, width - 1)
        ])
        for z in std.range(0, depth - 1)
      ]
      for y in std.range(from, to)
    ],
    local palette(i) = {
      '_': { role: 'opening', material: 'opening' },
      ',': { role: 'opening', material: 'opening' },
      '-': { role: 'opening', material: 'opening' },
      '.': { role: 'opening', material: 'opening' },
      '#': { role: 'shell', material: 'walls' },
      '=': { role: 'support', material: 'footing' },
      '%': { role: 'support', material: 'lintel' },
      '^': { role: 'interior_floor', material: 'roof_deck' },
      '~': { role: 'roof', material: 'roofing' },
    } + {
      [mark]: if kindOf(legends[i][mark]) == 'thing' then legends[i][mark].thing else { role: legends[i][mark].role, material: legends[i][mark].block }
      for mark in std.objectFields(legends[i])
      if std.member(['thing', 'block'], kindOf(legends[i][mark]))
    },
    local claims(rows) = [[std.join('', [claim(mark, spawns) for mark in std.stringChars(row)]) for row in layer] for layer in rows],
    // The roof is a piece of its own above the walls, so the yard, its fences and the slab are no part of what covers
    // the building.
    local part(id, i, from, to) = base + {
      local rows = layers(i, from, to),
      id: '%s_%s' % [spec.id, id],
      lootContext: storeyContexts[i],
      size: [width, to - from + 1, depth],
      palette: palette(i),
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    },
    local shells = [part('shell' + tag(i), i, 0, heights[i]) for i in levels],
    local roofs = if roofedStorey[top] then [part('roof', top, heights[top] + 1, heights[top] + 2)] else [],
    local size = [width, floors[top] + heights[top] + (if roofedStorey[top] then 2 else 0), depth],
    // A flight's treads, as the village shop lays them: at course `c` a row lower than `c` is reserved air for the
    // climber and the rest is solid, so each row stands one block over the row before it.
    local stairPiece(i) = base + {
      local flight = flights[i],
      local rows = [
        [std.join('', [if flight.row(x, z) < c then '_' else 'p' for x in std.range(flight.x0, flight.x1)]) for z in std.range(flight.z0, flight.z1)]
        for c in std.range(0, heights[i] - 1)
      ],
      id: '%s_stair%s' % [spec.id, tag(i)],
      lootContext: storeyContexts[i],
      size: flight.size,
      palette: { '_': { role: 'opening', material: 'opening' }, p: { role: 'support', material: 'footing' } },
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    },
    local stairs = [i for i in levels if flights[i] != null],
    local tallPiece(tall) = base + {
      local rows = [[repeat('T', tall.size[0]) for _ in std.range(1, tall.size[2])] for _ in std.range(1, tall.size[1])],
      id: '%s_tall%s_%d' % [spec.id, tag(tall.storey), tall.index],
      lootContext: storeyContexts[tall.storey],
      size: tall.size,
      palette: { T: tall.entry.thing },
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    },
    local whole(piece, at) = { id: piece.id[std.length(spec.id) + 1:], at: at, size: piece.size, turn: 0, choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }] },
    local doorSize(face) = if across(face) then [1, doorTall, 2] else [2, doorTall, 1],
    local doorCells(face, mark) = [
      [repeat(mark, doorSize(face)[0]) for _ in std.range(1, doorSize(face)[2])]
      for _ in std.range(1, doorTall)
    ],
    local doorPiece(i, door, index, missing) = base + {
      id: '%s_door%s_%d_%s' % [spec.id, tag(i), index, if missing then 'missing' else 'leaf'],
      lootContext: storeyContexts[i],
      size: doorSize(door.entry.face),
      palette: if missing then { '.': { role: 'opening', material: 'opening' } }
      else { D: { furniture: door.entry.door, facing: door.entry.face } + std.get(door.entry, 'with', {}) },
      layers: doorCells(door.entry.face, if missing then '.' else 'D'),
      ownership: { layers: doorCells(door.entry.face, if missing then 'A' else 'S') },
      anchors: {},
      ports: [],
    } + (if missing then { aftermath: ['broken'] } else {}),
    local allWindows = std.flattenArrays(windows),
    local glassKinds = std.set([window.entry.window for window in allWindows]),
    local glazing = {
      [kind]: windowSlots('%s_%s' % [spec.id, kind], base, std.set([window.entry.face for window in allWindows if window.entry.window == kind]), kind)
      for kind in glassKinds
    },
    mapPieces: shells + roofs + [stairPiece(i) for i in stairs] + [tallPiece(tall) for tall in talls]
               + std.flattenArrays([
                 [doorPiece(i, doors[i][index], index, false), doorPiece(i, doors[i][index], index, true)]
                 for i in levels
                 for index in std.range(0, std.length(doors[i]) - 1)
               ])
               + std.flattenArrays([glazing[kind].mapPieces for kind in glassKinds]),
    // The site as its brief sees it, shared by the build and its wrapper; each has its own id and slots.
    local shared = {
      brief: spec.brief,
      eligibility: { settlementKinds: ['rural'] },
      lootContext: context,
      size: size,
      joins: [],
      ports: [],
      anchors: { [room.name]: { kind: 'standing', at: [room.at[0], floors[room.storey], room.at[1]] } for room in rooms },
      // The flights are owned geometry with reserved air over their treads, as the village shop's, so the walk climbs
      // them without a declared flight.
      access: {
        ground: storeys[ground].id,
        entrance: [spec.entrance[0], floors[ground], spec.entrance[1]],
        storeys: [{ id: storeys[i].id, floor: floors[i] } for i in levels],
        stairs: [],
      },
    },
    // Each storey's slots in an assembly of its own, so the storey's tier range reaches its pieces. The assembly spans
    // the storey's own courses, from the slab or footing under its floor to its ceiling or to the top of a thing that
    // rises out of it, whichever is higher, so the roof stays a slot of the build that reaches the site's top. `y` turns
    // a course of the site into a course of the storey's assembly.
    local storeyBase(i) = floors[i] - 1,
    local storeyTop(i) = std.foldl(std.max, [tall.top for tall in talls if tall.storey == i], floors[i] + heights[i] - 1),
    local storeySlots(i) =
      local y(course) = course - storeyBase(i);
      [whole(shells[i], [0, y(floors[i] - 1), 0])]
      + (if flights[i] == null then [] else [whole(stairPiece(i), [flights[i].x0, y(floors[i]), flights[i].z0])])
      + [whole(tallPiece(tall), [tall.x0, y(floors[tall.storey]), tall.z0]) for tall in talls if tall.storey == i] + [
        {
          local door = doors[i][index],
          id: 'door%s_%d' % [tag(i), index],
          at: [door.x, y(floors[i]), door.z],
          size: doorSize(door.entry.face),
          turn: 0,
          doorway: true,
          choices: [
            { ref: { kind: 'piece', id: doorPiece(i, door, index, false).id }, weight: std.get(door.entry, 'kept', 4) },
            { ref: { kind: 'piece', id: doorPiece(i, door, index, true).id }, weight: 1 },
          ],
        }
        for index in std.range(0, std.length(doors[i]) - 1)
      ] + [
        glazing[windows[i][index].entry.window].slot(
          'window%s_%d' % [tag(i), index],
          [windows[i][index].x, y(floors[i] + std.get(windows[i][index].entry, 'sill', 2) - 1), windows[i][index].z],
          windows[i][index].entry.face
        )
        for index in std.range(0, std.length(windows[i]) - 1)
      ],
    local storeyAssemblies = [
      {
        id: '%s_storey_%s' % [spec.id, storeys[i].id],
        size: [width, storeyTop(i) - storeyBase(i) + 1, depth],
        lootContext: storeyContexts[i],
        slots: storeySlots(i),
        joins: [],
        ports: [],
        anchors: {},
      }
      for i in levels
    ],
    local build = shared {
      id: if std.length(spec.styles) == 1 then spec.id else spec.id + '_build',
      slots: [
        {
          id: 'storey_' + storeys[i].id,
          at: [0, storeyBase(i), 0],
          size: storeyAssemblies[i].size,
          turn: 0,
          choices: [{ ref: { kind: 'assembly', id: storeyAssemblies[i].id }, weight: 1 }],
        }
        for i in levels
      ] + [whole(roof, [0, floors[top] + heights[top], 0]) for roof in roofs],
    },
    // A site of several looks wraps its build in one slot that draws the style, and the style applies to the whole
    // nested build, so its walls and its roof always match. A style per slot would draw the shell and the roof apart.
    local wrapper = shared {
      id: spec.id,
      slots: [{
        id: 'build',
        at: [0, 0, 0],
        size: size,
        turn: 0,
        choices: [{ ref: { kind: 'assembly', id: build.id, style: style }, weight: 1 } for style in spec.styles],
      }],
    },
    styles: spec.styles,
    // The assembly a layout or a pool places, and every assembly the site adds.
    assembly: if std.length(spec.styles) == 1 then build else wrapper,
    mapAssemblies: storeyAssemblies + (if std.length(spec.styles) == 1 then [build] else [build, wrapper]),
  },
}
