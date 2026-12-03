local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local layouts = import 'layouts.jsonnet';
local masonry = [material for material in (import 'packages/mods/skelly.natural-world/block-materials.jsonnet').blockMaterials if material.id == 'masonry'][0];
local brute = [actor for actor in (import 'packages/deadvox/mods/skelly.deadvox.actors/enemies.jsonnet').actors if actor.id == 'brute_shambler'][0];
local strikes = (import 'packages/deadvox/mods/skelly.deadvox.actors/enemy-strikes.jsonnet').meleeClasses;
local slam = [strike for strike in strikes if strike.id == brute.bashStrike][0];
local slamKind = [kind for kind in (import 'packages/mods/skelly.melee-classes/damage-kinds.jsonnet').damageKinds if kind.id == slam.body.damageKind][0];
// The strike resolver's strength scaling, at the brute's innate strength against the average of 100.
local strength = if std.objectHas(brute, 'attributes') && std.objectHas(brute.attributes, 'strength') then brute.attributes.strength else 100;
local blow = slam.body.impulse * std.pow(strength / 100, slamKind.attributes.impulse.strength.exponent)
             * (1 - masonry.resistance[slam.body.damageKind]);
// Cells need differing numbers of blows, so breaks spread over the recording instead of coming all at once.
local blowsLeft(cell) = 1 + std.abs(5 * cell[0] + 3 * cell[1] + 7 * cell[2]) % 3;
{
  starts: [kit.fixture + {
    id: 'shadowredrawlook',
    site: 'testHouseShadowRedrawLook',
    startTimeGameTimeOfDay: '09:00',
    blockDamage: [
      { cell: cell, damage: masonry.durability - blow * (blowsLeft(cell) - 0.5) }
      for cell in layouts.wallCells
    ],
  }],
}
