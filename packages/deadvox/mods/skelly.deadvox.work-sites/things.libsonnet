// The fittings work sites share, by the mark's meaning rather than by site: each is a legend entry for `site-kit.libsonnet`.
local thing(furniture, tall, facing=null, with={}) = {
  thing: { furniture: furniture } + (if facing == null then {} else { facing: facing }) + with,
  tall: tall,
};
local stocked(furniture, tall, loot, facing=null, with={}) = thing(furniture, tall, facing, { loot: loot } + with);
{
  thing: thing,
  stocked: stocked,
  door(furniture='wood_door', face='n', with={}):: { door: furniture, face: face } + (if with == {} then {} else { with: with }),
  window(face='n', kind='casement', sill=2):: { window: kind, face: face, sill: sill },
  shelf(loot, facing='n'):: stocked('shelf', 4, loot, facing),
  crate(loot):: stocked('crate', 2, loot),
  desk(loot='desk', facing='n'):: stocked('desk', 2, loot, facing),
  // Who was here when it ended: a marker a site may or may not fill.
  spawn(actor, chance=0.5):: { thing: { spawn: actor, chance: chance }, tall: 1 },
  column(tall):: { block: 'columns', role: 'support', tall: tall },
  outdoors(entry):: entry { yard: true },
  fence:: { block: 'fence', role: 'trim', tall: 4, yard: true },
  sandbags:: { block: 'sandbags', role: 'trim', tall: 2, yard: true },
  // A waist-high wall round a drop indoors, such as a stairwell.
  rail(tall=2):: { block: 'walls', role: 'shell', tall: tall },
  // A wall left at the course the bricklayers reached.
  course(tall):: { block: 'walls', role: 'shell', tall: tall, yard: true, pad: true },
}
