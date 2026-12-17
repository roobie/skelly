// The barriers Holdout's large sites are closed with: a chain-link fence, a concrete wall and the gate set in either,
// and the ring that lays one round a rectangle of a compound's plan. Why a large site is one plan closed by its
// perimeter: `packages/deadvox/docs/holdout.md`, "Large sites".
//
// Every run is laid in pieces of one module: a corner post takes 4 m, a panel 8 m, and a gate or a doorway one panel's
// span, so a side of 8n + 8 m closes with n spans and a corner at each end.
local kit = import 'tools/jsonnet/lib/kit-piece.libsonnet';
local roads = import 'holdout-roads.libsonnet';
// A barrier holds no loot of its own.
local context = { usage: [], tier: 'Tier1' };
// The ground course stays the land's; the barrier stands on it.
local ground = { '.': { ground: true } };
// Chain link four courses up between concrete posts: it stops a body but not the eye. The corner post carries a post's
// span along each side, so the two sides meet closed.
local chainLinkPalette = ground { f: 'chain_link', p: 'concrete' };
local chainLink = {
  panel: {
    id: 'chain_link_fence_panel', size: [16, 6, 1], lootContext: context, palette: chainLinkPalette,
    layers: [
      ['................'],
      ['pfffffffpfffffff'],
      ['pfffffffpfffffff'],
      ['pfffffffpfffffff'],
      ['pfffffffpfffffff'],
      ['p.......p.......'],
    ],
  },
  corner: {
    id: 'chain_link_fence_corner', size: [8, 6, 8], lootContext: context, palette: chainLinkPalette,
    layers: [
      ['........', '........', '........', '........', '........', '........', '........', '........'],
      ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
      ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
      ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
      ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
      ['p.......', '........', '........', '........', '........', '........', '........', '........'],
    ],
  },
};
// Concrete five courses up, over a standing head: it stops the eye as well. The doorway is a span of it with a door's
// width left open in its middle, the door long gone.
local wallPalette = ground { w: 'concrete' };
local wall = {
  panel: {
    id: 'concrete_wall_panel', size: [16, 6, 1], lootContext: context, palette: wallPalette,
    layers: [
      ['................'],
      ['wwwwwwwwwwwwwwww'],
      ['wwwwwwwwwwwwwwww'],
      ['wwwwwwwwwwwwwwww'],
      ['wwwwwwwwwwwwwwww'],
      ['wwwwwwwwwwwwwwww'],
    ],
  },
  corner: {
    id: 'concrete_wall_corner', size: [8, 6, 8], lootContext: context, palette: wallPalette,
    layers: [
      ['........', '........', '........', '........', '........', '........', '........', '........'],
      ['wwwwwwww', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......'],
      ['wwwwwwww', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......'],
      ['wwwwwwww', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......'],
      ['wwwwwwww', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......'],
      ['wwwwwwww', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......', 'w.......'],
    ],
  },
};
// A stock fence: posts every four metres, a rail at a hip's height and open boards below it, three courses up. It
// stops a body, not the eye, and a farmstead keeps its yards in it where a depot keeps chain link.
local woodPalette = ground { p: 'planks' };
local woodFence = {
  panel: {
    id: 'wood_fence_panel', size: [16, 4, 1], lootContext: context, palette: woodPalette,
    layers: [
      ['................'],
      ['p...p...p...p...'],
      ['pppppppppppppppp'],
      ['p...p...p...p...'],
    ],
  },
  corner: {
    id: 'wood_fence_corner', size: [8, 4, 8], lootContext: context, palette: woodPalette,
    layers: [
      ['........', '........', '........', '........', '........', '........', '........', '........'],
      ['p...p...', '........', '........', '........', 'p.......', '........', '........', '........'],
      ['pppppppp', 'p.......', 'p.......', 'p.......', 'p.......', 'p.......', 'p.......', 'p.......'],
      ['p...p...', '........', '........', '........', 'p.......', '........', '........', '........'],
    ],
  },
};
local doorway = {
  id: 'concrete_wall_doorway', size: [16, 6, 1], lootContext: context, palette: wallPalette,
  layers: [
    ['................'],
    ['wwwwww....wwwwww'],
    ['wwwwww....wwwwww'],
    ['wwwwww....wwwwww'],
    ['wwwwww....wwwwww'],
    ['wwwwww....wwwwww'],
  ],
};
// A way in: two tall gate posts either side of a six-metre opening, the gates long gone, over a concrete sill. It is a
// map piece, because only a piece carries a road port: the port is the gate, so the start, the review map and the
// dirt road joining the site all read one opening. Its front row, the posts' line, is the barrier's line; the sill and
// the reserved opening reach two metres in, so a body can stand in the gateway. '_' is reserved for the road and
// the body, '.' is plain air.
local gateStyle = 'perimeter_gate';
local gateLayers = [
  ['kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp............pp', '................', '................', '................'],
  ['pp............pp', '................', '................', '................'],
  ['pp............pp', '................', '................', '................'],
];
local gatePiece = {
  id: 'perimeter_gate_piece', size: [16, 8, 4], style: gateStyle, lootContext: context,
  palette: {
    k: { role: 'support', material: 'sill' },
    p: { role: 'support', material: 'posts' },
    '_': { role: 'opening', material: 'opening' },
    '.': { role: 'opening', material: 'opening' },
  },
  layers: gateLayers,
  ownership: kit.ownership(gateLayers, { _: 'R', '.': 'A' }),
  anchors: {},
  ports: [{
    id: 'gate', type: roads.profiles.dirt.id, at: [8, 1, 0], facing: 'n', traversal: 'walk', aperture: [8, 4],
    clearance: { min: [2, 1, 0], size: [12, 4, 4] }, standing: [8, 1, 2],
  }],
};
local gate = kit.assembly('perimeter_gate', gatePiece, ['gate']);
// The same opening between timber posts over a gravel sill, for a wooden fence.
local woodGateStyle = 'wood_gate';
local woodGatePiece = gatePiece + { id: 'wood_gate_piece', style: woodGateStyle };
local woodGate = kit.assembly('wood_gate', woodGatePiece, ['gate']);
local child(id, template, at, rotation, part) =
  { id: id, template: template, at: at, rotation: rotation } + (if part == 'building' then {} else { part: part });
// Metres the gate piece reaches into the plan, and a panel's thickness.
local depth = { gate: 2, panel: 0.5 };
{
  chainLink: chainLink,
  wall: wall,
  woodFence: woodFence,
  gate: gate,
  woodGate: woodGate,
  templates: [
    chainLink.panel, chainLink.corner, woodFence.panel, woodFence.corner, wall.panel, wall.corner, doorway,
  ],
  mapStyles: [
    {
      id: gateStyle,
      bindings: {
        sill: { role: 'support', block: 'concrete' },
        posts: { role: 'support', block: 'concrete' },
        opening: { role: 'opening', block: 'air' },
      },
    },
    {
      id: woodGateStyle,
      bindings: {
        sill: { role: 'support', block: 'gravel' },
        posts: { role: 'support', block: 'planks' },
        opening: { role: 'opening', block: 'air' },
      },
    },
  ],
  mapPieces: [gatePiece, woodGatePiece],
  mapAssemblies: [gate, woodGate],
  // An opening in a ring: a gate (`gate`, a way in, by default, or `woodGate` in a wooden fence) or a doorway panel
  // (`doorway`), in the `slot`th span of the north, south or east side, counted from its west or north end. `part`
  // is 'gate' for a way into the compound and 'perimeter' for an opening in an inner ring.
  gateAt(id, side, slot, part='gate', opening=gate):: {
    id: id, side: side, slot: slot, part: part, template: opening.id, depth: depth.gate,
  },
  doorwayAt(id, side, slot):: {
    id: id, side: side, slot: slot, part: 'perimeter', template: doorway.id, depth: depth.panel,
  },
  // The children that close the rectangle `size` whose minimum corner is `at` on the plan, ids prefixed by `prefix`:
  // the openings first, in the order given, so the first gate is the one a start stands at; then the four corners and
  // each side's panels, north and south from the west, west and east from the north. An opening takes its span's place
  // and faces out of the ring, so a gate's port opens through the side.
  ring(prefix, barrier, at, size, openings=[]):: (
    local x0 = at[0];
    local z0 = at[1];
    local x1 = at[0] + size[0];
    local z1 = at[1] + size[1];
    local spans(length) = std.range(1, (length - 8) / 8);
    local along(slot) = 4 + 8 * (slot - 1);
    local spanOf(opening) = opening.side + '_' + opening.slot;
    local opened = { [spanOf(opening)]: opening for opening in openings };
    local opening(o) = {
      n: child(o.id, o.template, [x0 + along(o.slot), z0], 0, o.part),
      s: child(o.id, o.template, [x0 + along(o.slot), z1 - o.depth], 180, o.part),
      e: child(o.id, o.template, [x1 - o.depth, z0 + along(o.slot)], 90, o.part),
    }[o.side];
    local panel(side, slot) = {
      n: [x0 + along(slot), z0, 0],
      s: [x0 + along(slot), z1 - depth.panel, 0],
      w: [x0, z0 + along(slot), 90],
      e: [x1 - depth.panel, z0 + along(slot), 90],
    }[side];
    local named = { n: 'north', s: 'south', w: 'west', e: 'east' };
    local fence(side, slot) = (
      local spot = panel(side, slot);
      child(prefix + named[side] + '_' + slot, barrier.panel.id, [spot[0], spot[1]], spot[2], 'perimeter')
    );
    local closes(length) = length >= 16 && (length - 8) % 8 == 0;
    local sideLength(side) = if side == 'n' || side == 's' then size[0] else size[1];
    assert closes(size[0]) && closes(size[1]) : 'a ring side of %s m is not 8n + 8 m' % [size];
    assert std.all([std.member(['n', 's', 'e'], o.side) for o in openings]) : 'an opening names a side n, s or e';
    assert std.all([
      o.slot >= 1 && o.slot <= (sideLength(o.side) - 8) / 8 for o in openings
    ]) : 'an opening names a span its side has';
    assert std.length(std.set([spanOf(o) for o in openings])) == std.length(openings) : 'two openings take one span';
    [opening(o) for o in openings] + [
      child(prefix + 'corner_nw', barrier.corner.id, [x0, z0], 0, 'perimeter'),
      child(prefix + 'corner_ne', barrier.corner.id, [x1 - 4, z0], 90, 'perimeter'),
      child(prefix + 'corner_se', barrier.corner.id, [x1 - 4, z1 - 4], 180, 'perimeter'),
      child(prefix + 'corner_sw', barrier.corner.id, [x0, z1 - 4], 270, 'perimeter'),
    ] + [
      fence(side, slot)
      for side in ['n', 's', 'w', 'e']
      for slot in spans(sideLength(side))
      if !std.objectHas(opened, side + '_' + slot)
    ]
  ),
}
