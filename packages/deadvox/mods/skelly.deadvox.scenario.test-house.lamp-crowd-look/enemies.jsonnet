local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
local horde = [actor for actor in actors if actor.id == 'medic_shambler'][0];
{
  // Crowd types have no controller: the same figures cast shadows without chasing or attacking the observer.
  actors: [{ [key]: actor[key] for key in std.objectFields(actor) if key != 'agent' }
           + (if actor.id == 'shambler' then { capability: ['settlementWanderer'] } else {})
           for actor in actors if std.member(['shambler', 'crawler'], actor.id)]
          // Retained layouts still need an agent-bearing horde provider.
          + [horde + { capability: ['settlementHorde'] }],
}
