// The barriers Holdout's large sites are closed with: a chain-link fence, a concrete wall and the gate set in either,
// and the ring that lays one round a rectangle of a compound's plan. Why a large site is one plan closed by its
// perimeter: `packages/deadvox/docs/holdout.md`, "Large sites".
//
// Every run is laid in pieces of one module: a corner post takes 4 m, a panel 8 m, and a gate or a doorway one panel's
// span, so a side of 8n + 8 m closes with n spans and a corner at each end.
local kit = import 'tools/jsonnet/lib/kit-piece.libsonnet';
// A barrier holds no loot of its own.
local context = { usage: [], tier: 'Tier1' };
// The ground course stays the land's; the barrier stands on it.
local ground = { '.': { ground: true } };
local span = 16;
local post = 8;
// A side panel and the corner that closes two sides, `rows` giving each course of the panel above the ground course.
local barrier(id, palette, rows) = {
  panel: {
    id: id + '_panel', size: [span, std.length(rows) + 1, 1], lootContext: context, palette: ground + palette,
    layers: [[std.repeat('.', span)]] + [[row] for row in rows],
  },
  // The corner post with a post's span of the panel along each side, so the two sides meet closed.
  corner: {
    id: id + '_corner', size: [post, std.length(rows) + 1, post], lootContext: context, palette: ground + palette,
    layers: [[std.repeat('.', post) for _ in std.range(1, post)]] + [
      [std.substr(row, 0, post)] + [std.substr(row, 1, 1) + std.repeat('.', post - 1) for _ in std.range(2, post)]
      for row in rows
    ],
  },
};
// Chain link four courses up between concrete posts: it stops a body but not the eye.
local chainLink = barrier('chain_link_fence', { f: 'chain_link', p: 'concrete' },
                          [std.repeat('pfffffff', 2) for _ in std.range(1, 4)] + [std.repeat('p.......', 2)]);
// Concrete five courses up, over a standing head: it stops the eye as well.
local wall = barrier('concrete_wall', { w: 'concrete' }, [std.repeat('w', span) for _ in std.range(1, 5)]);
// A span of the wall with a door's width left open in its middle, the door long gone.
local doorway = wall.panel {
  id: 'concrete_wall_doorway',
  layers: [[std.repeat('.', span)]] + [['wwwwww....wwwwww'] for _ in std.range(1, 5)],
};
// A way in: two tall gate posts either side of a six-metre opening, the gates long gone, over a concrete sill. It is a
// map piece, because only a piece carries a road port: the port is the gate, so the start, the review map and a road
// joining the site (#2351) all read one opening. Its front row, the posts' line, is the barrier's line; the sill and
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
  id: 'perimeter_gate_piece', size: [span, 8, 4], style: gateStyle, lootContext: context,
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
    id: 'gate', type: 'site_road', at: [8, 1, 0], facing: 'n', traversal: 'walk', aperture: [10, 4],
    clearance: { min: [2, 1, 0], size: [12, 4, 4] }, standing: [8, 1, 2],
  }],
};
local gate = kit.assembly('perimeter_gate', gatePiece, ['gate']);
local child(id, template, at, rotation, part) =
  { id: id, template: template, at: at, rotation: rotation } + (if part == 'building' then {} else { part: part });
// Metres the gate piece reaches into the plan, and a panel's thickness.
local depth = { gate: 2, panel: 0.5 };
{
  chainLink: chainLink,
  wall: wall,
  gate: gate,
  templates: [chainLink.panel, chainLink.corner, wall.panel, wall.corner, doorway],
  mapStyles: [{
    id: gateStyle,
    bindings: {
      sill: { role: 'support', block: 'concrete' },
      posts: { role: 'support', block: 'concrete' },
      opening: { role: 'opening', block: 'air' },
    },
  }],
  // The road a gate opens onto, a two-lane service road, on which a road joining a site docks (#2351).
  roadProfiles: [{ id: 'site_road', widthMetres: 5, surface: 'asphalt' }],
  mapPieces: [gatePiece],
  mapAssemblies: [gate],
  // An opening in a ring: a gate (`gate`, a way in, by default) or a doorway panel (`doorway`), in the `slot`th span
  // of a side counted from its north or west end. `part` is 'gate' for a way into the compound and 'perimeter' for
  // an opening in an inner ring.
  gateAt(id, side, slot, part='gate'):: { id: id, side: side, slot: slot, part: part, template: gate.id, depth: depth.gate },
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
    local opened = { [opening.side + '_' + opening.slot]: opening for opening in openings };
    local opening(o) = {
      n: child(o.id, o.template, [x0 + along(o.slot), z0], 0, o.part),
      s: child(o.id, o.template, [x0 + along(o.slot), z1 - o.depth], 180, o.part),
      w: child(o.id, o.template, [x0, z0 + along(o.slot)], 270, o.part),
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
    assert std.all([std.member(['n', 's', 'w', 'e'], o.side) for o in openings]) : 'an opening names a side n, s, w or e';
    [opening(o) for o in openings] + [
      child(prefix + 'corner_nw', barrier.corner.id, [x0, z0], 0, 'perimeter'),
      child(prefix + 'corner_ne', barrier.corner.id, [x1 - 4, z0], 90, 'perimeter'),
      child(prefix + 'corner_se', barrier.corner.id, [x1 - 4, z1 - 4], 180, 'perimeter'),
      child(prefix + 'corner_sw', barrier.corner.id, [x0, z1 - 4], 270, 'perimeter'),
    ] + [
      fence(side, slot)
      for side in ['n', 's', 'w', 'e']
      for slot in spans(if side == 'n' || side == 's' then size[0] else size[1])
      if !std.objectHas(opened, side + '_' + slot)
    ]
  ),
}
