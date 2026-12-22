local factors = { damage: 0.5, speed: 0.5, detection: 0.5, health: 0.5 };
// Every pack that ships hostile kinds, so each one is weakened by the same factors.
local packs = {
  'skelly.deadvox.actors': {
    actors: (import '../../../mods/skelly.deadvox.actors/enemies.jsonnet').actors,
    meleeClasses: (import '../../../mods/skelly.deadvox.actors/enemy-strikes.jsonnet').meleeClasses,
  },
  'skelly.bestiary': (import '../../../mods/skelly.bestiary/enemies-bestiary.jsonnet'),
};
local owned = [{ pack: pack, actor: actor } for pack in std.objectFields(packs) for actor in packs[pack].actors];
local strikes = [{ pack: pack, meleeClass: meleeClass } for pack in std.objectFields(packs) for meleeClass in packs[pack].meleeClasses];

{
  id: 'skelly.deadvox.beginner',
  version: '1',
  tier: 'product',
  product: false,
  dependencies: std.objectFields(packs),
  overrides: [{ pack: row.pack, entry: 'actors:' + row.actor.id } for row in owned]
             + [{ pack: row.pack, entry: 'meleeClasses:' + row.meleeClass.id } for row in strikes],
  // An enemy's melee blow is its class's body strike, so the factor lands there.
  meleeClasses: [
    row.meleeClass + { body+: { damage: row.meleeClass.body.damage * factors.damage } }
    for row in strikes
  ],
  actors: [
    local actor = row.actor;
    actor + {
      speed+: {
        wanderMetresPerSimSecond: actor.speed.wanderMetresPerSimSecond * factors.speed,
        chaseMetresPerSimSecond: actor.speed.chaseMetresPerSimSecond * factors.speed,
      },
      agent+: {
        sight: actor.agent.sight * factors.detection,
        nightSight: actor.agent.nightSight * factors.detection,
        hearing: actor.agent.hearing * factors.detection,
        lightSightScale: (if std.objectHas(actor.agent, 'lightSightScale') then actor.agent.lightSightScale else 1) * factors.detection,
      },
      regions: { [region]: actor.regions[region] * factors.health for region in std.objectFields(actor.regions) },
    }
    for row in owned
  ],
}
