local factors = { damage: 0.5, speed: 0.5, detection: 0.5, health: 0.5 };
// Every pack that ships hostile kinds, so each one is weakened by the same factors.
local packs = {
  'skelly.deadvox.actors': {
    actors: (import '../../../mods/skelly.deadvox.actors/enemies.jsonnet').actors,
    meleeClasses: (import '../../../mods/skelly.deadvox.actors/enemy-strikes.jsonnet').meleeClasses,
  },
  'skelly.bestiary': (import '../../../mods/skelly.bestiary/enemies-bestiary.jsonnet'),
};
local owned = [{ pack: pack, zombie: zombie } for pack in std.objectFields(packs) for zombie in packs[pack].actors];
local strikes = [{ pack: pack, meleeClass: meleeClass } for pack in std.objectFields(packs) for meleeClass in packs[pack].meleeClasses];
local weakenedMoves(moves) = [move + { damage: move.damage * factors.damage } for move in moves];

{
  id: 'skelly.deadvox.beginner',
  version: '1',
  tier: 'product',
  product: false,
  dependencies: std.objectFields(packs),
  overrides: [{ pack: row.pack, entry: 'actors:' + row.zombie.id } for row in owned]
             + [{ pack: row.pack, entry: 'meleeClasses:' + row.meleeClass.id } for row in strikes],
  // An enemy's melee blow is its class's body strike, so the factor lands there.
  meleeClasses: [
    row.meleeClass + { body+: { damage: row.meleeClass.body.damage * factors.damage } }
    for row in strikes
  ],
  actors: [
    local zombie = row.zombie;
    zombie + {
      [if std.objectHas(zombie, 'pounce') then 'pounce']+: { moves: weakenedMoves(zombie.pounce.moves) },
      speed+: {
        wanderMetresPerSimSecond: zombie.speed.wanderMetresPerSimSecond * factors.speed,
        chaseMetresPerSimSecond: zombie.speed.chaseMetresPerSimSecond * factors.speed,
      },
      agent+: {
        sight: zombie.agent.sight * factors.detection,
        nightSight: zombie.agent.nightSight * factors.detection,
        hearing: zombie.agent.hearing * factors.detection,
        lightSightScale: (if std.objectHas(zombie.agent, 'lightSightScale') then zombie.agent.lightSightScale else 1) * factors.detection,
      },
      regions: { [region]: zombie.regions[region] * factors.health for region in std.objectFields(zombie.regions) },
    }
    for row in owned
  ],
}
